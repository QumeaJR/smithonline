/** Minimax matching for several passive one-port measurements at the same reference plane. */
import { cascade, seriesAbcd, throughAbcd, transmissionS21 } from './abcd.js';
import { cabs, complex, type Complex } from './complex.js';
import { gammaToZ, returnLossDb, vswr, zToGamma } from './conversions.js';
import { ladderAbcd, type Element } from './elements.js';
import { readTouchstone } from './io/touchstone.js';
import { sweepPoints } from './ladder.js';
import { OPTIMIZE_FAIL } from './optimize.js';

export interface AntennaSample {
  readonly frequency: number;
  readonly gamma: Complex;
}

export interface AntennaCondition {
  readonly name: string;
  readonly enabled: boolean;
  /** Completed boards are display-only observations at the radio port. */
  readonly built?: boolean;
  /** Real reference of this S1P. Interpolate complex S11 in this reference before converting to Z. */
  readonly z0: number;
  readonly points: readonly AntennaSample[];
}

export interface AntennaBand {
  readonly start: number;
  readonly stop: number;
}

export type AntennaGoal = 'vswr' | 'power';

export interface AntennaStudy {
  readonly conditions: readonly AntennaCondition[];
  readonly band?: AntennaBand;
  readonly goal: AntennaGoal;
  /** Imaginary part of the source impedance. Its real part is the design Z0. */
  readonly sourceX?: number;
}

/** Bound file storage and scoring work. Never silently discard or decimate measurements. */
export const MAX_ANTENNA_POINTS = 2001;
export const MAX_ANTENNAS = 8;

export function validateAntenna(c: AntennaCondition): void {
  if (!c.name.trim() || c.name.length > 255)
    throw new Error('Use a condition name of 1 to 255 characters.');
  if (!(c.z0 > 0 && Number.isFinite(c.z0)))
    throw new Error('Expected a positive reference impedance.');
  if (c.points.length < 2 || c.points.length > MAX_ANTENNA_POINTS)
    throw new Error(`Use 2 to ${MAX_ANTENNA_POINTS} samples per S1P file.`);
  let last = 0;
  for (const { frequency, gamma } of c.points) {
    if (!(frequency > last && Number.isFinite(frequency)))
      throw new Error('Frequencies must be positive and strictly increasing.');
    if (!(cabs(gamma) < 1))
      throw new Error(
        `Expected a passive antenna with |S11| below 1 at ${frequency} Hz. Check calibration.`,
      );
    last = frequency;
  }
}

export const WIFI_24: AntennaBand = { start: 2400e6, stop: 2483.5e6 };

/** Select a band explicitly, before testing passivity. Preserve every native
 * point in the interval. At a fractional edge both bracketing samples must
 * also be valid. Never repair or skip an invalid point in the selected span. */
export function readAntenna(name: string, text: string, band?: AntennaBand): AntennaCondition {
  if (!/\.s1p$/i.test(name)) throw new Error('Choose a one-port Touchstone (.s1p) file.');
  // The general reader accepts legacy files with a broken R option. Guessing
  // the reference here can silently bias an entire multi-file optimization.
  for (const line of text.split(/\r\n?|\n/)) {
    const options = line.split('!', 1)[0]!.trim();
    if (!options.startsWith('#')) continue;
    const tokens = options.slice(1).trim().toUpperCase().split(/\s+/);
    const r = tokens.indexOf('R');
    if (r >= 0 && !(Number(tokens[r + 1]) > 0))
      throw new Error('Expected a positive reference impedance after R.');
  }
  const data = readTouchstone(text, 1);
  if (data.parameter !== 'S' || data.ports !== 1)
    throw new Error('Expected one-port S parameters.');
  const c: AntennaCondition = {
    name,
    enabled: true,
    z0: data.z0,
    points: data.points.map((p) => ({ frequency: p.frequency, gamma: p.s[0]! })),
  };
  if (!band) {
    validateAntenna(c);
    return c;
  }
  const { start, stop } = band;
  const rows = c.points;
  if (
    !rows.length ||
    !(stop > start && start >= rows[0]!.frequency && stop <= rows.at(-1)!.frequency)
  )
    throw new Error('Measurement does not cover the requested import band.');
  if (
    rows.some(
      ({ frequency: f }, i) =>
        !(f > 0 && Number.isFinite(f)) || (i > 0 && f <= rows[i - 1]!.frequency),
    )
  )
    throw new Error('Frequencies must be positive and strictly increasing.');
  const edge = (frequency: number): AntennaSample => {
    const i = rows.findIndex((p) => p.frequency >= frequency);
    const b = rows[i]!;
    if (b.frequency === frequency) return b;
    const a = rows[i - 1]!;
    validateAntenna({ ...c, points: [a, b] });
    return { frequency, gamma: interpolateGamma(a, b, frequency) };
  };
  const selected = {
    ...c,
    points: [
      edge(start),
      ...rows.filter((p) => p.frequency > start && p.frequency < stop),
      edge(stop),
    ],
  };
  validateAntenna(selected);
  return selected;
}

function interpolateGamma(a: AntennaSample, b: AntennaSample, frequency: number): Complex {
  if (frequency === b.frequency) return b.gamma;
  const t = (frequency - a.frequency) / (b.frequency - a.frequency);
  return complex(
    a.gamma.re + t * (b.gamma.re - a.gamma.re),
    a.gamma.im + t * (b.gamma.im - a.gamma.im),
  );
}

export function activeLoads(conditions: readonly AntennaCondition[]) {
  return conditions.filter((c) => c.enabled && !c.built);
}

/** Only the intersection of measured bands is usable. No extrapolation or held endpoints. */
export function antennaOverlap(conditions: readonly AntennaCondition[]): AntennaBand | null {
  const active = activeLoads(conditions);
  if (!active.length) return null;
  const start = Math.max(...active.map((c) => c.points[0]!.frequency));
  const stop = Math.min(...active.map((c) => c.points[c.points.length - 1]!.frequency));
  return stop > start ? { start, stop } : null;
}

interface Termination {
  readonly condition: number;
  readonly z: Complex;
}

export interface AntennaFrame {
  readonly frequency: number;
  readonly loads: readonly Termination[];
}

/**
 * Each trace contributes all of its own in-band samples plus a common grid.
 * Verification also checks the midpoint of every adjacent pair on that trace.
 * Compute Z once and share an ABCD calculation across coincident frequencies.
 */
export function antennaGrid(study: AntennaStudy, verify = false): AntennaFrame[] {
  const active = activeLoads(study.conditions);
  if (!active.length)
    throw new Error('Select at least one bare antenna load. Measured builds are comparisons only.');
  if (active.length > MAX_ANTENNAS) throw new Error(`Use up to ${MAX_ANTENNAS} conditions.`);
  for (const c of active) validateAntenna(c);
  const overlap = antennaOverlap(active);
  if (!overlap)
    throw new Error(
      'No common frequency band. Deselect a condition or use overlapping measurements.',
    );
  const { start, stop } = study.band ?? overlap;
  if (!(start >= overlap.start && stop <= overlap.stop && stop > start))
    throw new Error('Choose a band inside the shared range. Extrapolation is disabled.');
  const uniform = sweepPoints(start, stop, 201);
  const frames = new Map<number, Termination[]>();
  for (const [condition, c] of active.entries()) {
    const grid = new Set([start, stop, ...uniform.filter((f) => f > start && f < stop)]);
    for (const p of c.points) if (p.frequency > start && p.frequency < stop) grid.add(p.frequency);
    if (verify) {
      const ordered = [...grid].sort((a, b) => a - b);
      for (let i = 1; i < ordered.length; i++) {
        const prev = ordered[i - 1]!;
        grid.add(prev + (ordered[i]! - prev) / 2);
      }
    }
    let hi = 1;
    for (const frequency of [...grid].sort((a, b) => a - b)) {
      while (hi < c.points.length - 1 && c.points[hi]!.frequency < frequency) hi++;
      const a = c.points[hi - 1]!,
        b = c.points[hi]!;
      const g = interpolateGamma(a, b, frequency);
      const z = gammaToZ(g, c.z0);
      if (!(z.re > 0 && Number.isFinite(z.re) && Number.isFinite(z.im)))
        throw new Error(`Invalid termination at ${frequency} Hz.`);
      const loads = frames.get(frequency) ?? [];
      loads.push({ condition, z });
      frames.set(frequency, loads);
    }
  }
  return [...frames].sort(([a], [b]) => a - b).map(([frequency, loads]) => ({ frequency, loads }));
}

export interface AntennaPoint {
  readonly frequency: number;
  readonly input: Complex;
  readonly vswr: number;
  readonly returnLossDb: number;
  /** Power delivered to the antenna terminals divided by available source power. */
  readonly power: number;
}

export interface AntennaTrace {
  readonly name: string;
  readonly points: readonly AntennaPoint[];
  readonly worstMatch: AntennaPoint;
  readonly leastPower: AntennaPoint;
}

/** Minimize peak |Γ| (monotone in VSWR) or lost power fraction. Neither measures radiation efficiency. */
function evaluateGrid(
  elements: readonly Element[],
  z0: number,
  grid: readonly AntennaFrame[],
  goal: AntennaGoal,
  sourceX: number,
  traces?: AntennaPoint[][],
): number {
  if (!grid.length || !(Number.isFinite(z0) && z0 > 0)) return OPTIMIZE_FAIL;
  // For Zs = R+jX the source power-wave reflection is
  // (Zin - conj(Zs))/(Zin + Zs). A virtual lossless +jX on the source
  // side gives that reflection and delivered power with real reference R.
  const reactance = sourceX ? seriesAbcd(complex(0, sourceX)) : null;
  if (!Number.isFinite(sourceX)) return OPTIMIZE_FAIL;
  let worst = 0;
  for (const { frequency, loads } of grid) {
    const network = ladderAbcd(elements, frequency);
    const m = reactance ? cascade(reactance, network) : network;
    for (const { condition, z } of loads) {
      const input = throughAbcd(m, z);
      const reflection = cabs(zToGamma(input, z0));
      if (!(reflection <= 1 + 1e-9)) return OPTIMIZE_FAIL;
      const g = Math.min(1, reflection);
      const delivered = goal === 'power' || traces ? transmissionS21(m, z, z0).mag ** 2 : 0;
      if (!(delivered <= 1 + 1e-9)) return OPTIMIZE_FAIL;
      const power = Math.min(1, delivered);
      worst = Math.max(worst, goal === 'vswr' ? g : 1 - power);
      if (traces)
        traces[condition]!.push({
          frequency,
          input: reactance ? throughAbcd(network, z) : input,
          vswr: vswr(g),
          returnLossDb: returnLossDb(g),
          power,
        });
    }
  }
  return worst;
}

export function antennaCost(
  grid: readonly AntennaFrame[],
  z0: number,
  goal: AntennaGoal,
  sourceX = 0,
) {
  return (elements: readonly Element[]): number => evaluateGrid(elements, z0, grid, goal, sourceX);
}

export function assessAntennas(
  elements: readonly Element[],
  z0: number,
  study: AntennaStudy,
  grid = antennaGrid(study, true),
) {
  const active = activeLoads(study.conditions);
  const samples = active.map((): AntennaPoint[] => []);
  const cost = evaluateGrid(elements, z0, grid, study.goal, study.sourceX ?? 0, samples);
  if (cost === OPTIMIZE_FAIL)
    throw new Error('Cannot evaluate the whole band. Check component data coverage and passivity.');
  const traces: AntennaTrace[] = active.map((c, i) => {
    const points = samples[i]!;
    return {
      name: c.name,
      points,
      worstMatch: points.reduce((a, b) => (b.vswr > a.vswr ? b : a)),
      leastPower: points.reduce((a, b) => (b.power < a.power ? b : a)),
    };
  });
  const worst = traces.reduce((a, b) =>
    study.goal === 'vswr'
      ? b.worstMatch.vswr > a.worstMatch.vswr
        ? b
        : a
      : b.leastPower.power < a.leastPower.power
        ? b
        : a,
  );
  return { cost, traces, worst };
}
