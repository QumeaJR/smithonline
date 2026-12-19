/** Minimax matching for several passive one-port measurements at the same reference plane. */
import { cascade, seriesAbcd, throughAbcd, transmissionS21 } from './abcd.js';
import { cabs, complex, type Complex } from './complex.js';
import { gammaToZ, returnLossDb, vswr, zToGamma } from './conversions.js';
import { ladderAbcd, type Element } from './elements.js';
import { readTouchstone, type TouchstoneData } from './io/touchstone.js';
import { sweepPoints } from './ladder.js';
import { OPTIMIZE_FAIL } from './optimize.js';

export interface AntennaSample {
  readonly frequency: number;
  readonly gamma: Complex;
}

/** Symmetric limits per fitted slot. Percentage limits scale with each nominal value. */
export interface BenchTolerance {
  readonly index: number;
  readonly unit: 'pF' | 'nH' | '%';
  readonly fitted: number;
  readonly replacement: number;
}

export interface AntennaCondition {
  readonly name: string;
  readonly enabled: boolean;
  /** A full measurement retained for inspection. Only passive bands may be scored. */
  readonly raw?: boolean;
  /** Completed boards are radio-port observations, excluded from bare-load optimization. */
  readonly built?: boolean;
  /** Nominal parts explicitly confirmed for a measured board. */
  readonly fitted?: readonly Element[];
  readonly tolerances?: readonly BenchTolerance[];
  /** Real reference of this S1P. Interpolate complex S11 in this reference before converting to Z. */
  readonly z0: number;
  readonly points: readonly AntennaSample[];
}

export interface AntennaBand {
  readonly start: number;
  readonly stop: number;
}

export type AntennaGoal = 'vswr' | 'power';

/** A directional comparison of two named scans. Scores are always recomputed. */
export interface SavedAntennaCheck {
  readonly reference: string;
  readonly build: string;
  readonly sharedIndices: readonly number[];
  readonly limit?: number;
}

export interface AntennaStudy {
  readonly checks?: readonly SavedAntennaCheck[];
  readonly conditions: readonly AntennaCondition[];
  /** Legacy single-band selection. Explicit bands take precedence. */
  readonly band?: AntennaBand;
  readonly bands?: readonly AntennaBand[];
  readonly goal: AntennaGoal;
  /** Imaginary part of the source impedance. Its real part is the design Z0. */
  readonly sourceX?: number;
}

/** Bound file storage and scoring work. Never silently discard or decimate measurements. */
export const MAX_ANTENNA_POINTS = 2001;
export const MAX_ANTENNAS = 8;
export const MAX_ANTENNA_BANDS = 6;

export const WIFI_24: AntennaBand = { start: 2400e6, stop: 2483.5e6 };

function requirePassive(p: AntennaSample): void {
  if (!(cabs(p.gamma) < 1))
    throw new Error(
      `Expected a passive antenna with |S11| below 1 at ${p.frequency} Hz. Check calibration.`,
    );
}

export function validateAntenna(c: AntennaCondition): void {
  if (!c.name.trim() || c.name.length > 255)
    throw new Error('Use a condition name of 1 to 255 characters.');
  if (!(c.z0 > 0 && Number.isFinite(c.z0)))
    throw new Error('Expected a positive reference impedance.');
  if (c.points.length < 2 || c.points.length > MAX_ANTENNA_POINTS)
    throw new Error(`Use 2 to ${MAX_ANTENNA_POINTS} samples per S1P file.`);
  let last = 0;
  for (const p of c.points) {
    if (!(p.frequency > last && Number.isFinite(p.frequency)))
      throw new Error('Frequencies must be positive and strictly increasing.');
    if (!Number.isFinite(cabs(p.gamma))) throw new Error('S11 samples must be finite.');
    if (!c.raw) requirePassive(p);
    last = p.frequency;
  }
}

function fromTouchstone(name: string, data: TouchstoneData): AntennaCondition {
  if (!/\.s1p$/i.test(name)) throw new Error('Choose a one-port Touchstone (.s1p) file.');
  if (data.parameter !== 'S' || data.ports !== 1)
    throw new Error('Expected one-port S parameters.');
  if (data.invalidReference) throw new Error('Expected a positive reference impedance after R.');
  return {
    name,
    enabled: true,
    z0: data.z0,
    points: data.points.map((p) => ({ frequency: p.frequency, gamma: p.s[0]! })),
  };
}

/** Retain the entire sweep, even if the operator will need to select a smaller
 * valid interval. Keep the original real reference and complex samples. */
export function rawAntenna(name: string, data: TouchstoneData): AntennaCondition {
  const c = { ...fromTouchstone(name, data), raw: true };
  validateAntenna(c);
  return c;
}

export function readRawAntenna(name: string, text: string): AntennaCondition {
  return rawAntenna(name, readTouchstone(text, 1));
}

/** Index of the first sample at or above f. Never extrapolate or hold an endpoint. */
function ceiling(rows: readonly AntennaSample[], f: number): number {
  let lo = 0,
    hi = rows.length - 1;
  if (!rows.length || !(f >= rows[0]!.frequency && f <= rows[hi]!.frequency))
    throw new Error(
      'Measurement does not cover the requested frequency. Extrapolation is disabled.',
    );
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid]!.frequency < f) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Interpolate complex S11 in the sweep's own real reference, without extrapolation. */
export function antennaGammaAt(c: AntennaCondition, frequency: number): Complex {
  const i = ceiling(c.points, frequency);
  const b = c.points[i]!;
  if (frequency === b.frequency) return b.gamma;
  const a = c.points[i - 1]!;
  const t = (frequency - a.frequency) / (b.frequency - a.frequency);
  return complex(
    a.gamma.re + t * (b.gamma.re - a.gamma.re),
    a.gamma.im + t * (b.gamma.im - a.gamma.im),
  );
}

/** Inspection at any measured frequency, including suspect rows. The optimizer
 * separately checks passivity of all the points on which its result depends. */
export function antennaZAt(c: AntennaCondition, frequency: number): Complex {
  return gammaToZ(antennaGammaAt(c, frequency), c.z0);
}

/** Inclusive bounds of native samples used, including the two brackets of
 * each interpolated band edge. An exact endpoint needs no outside sample. */
function span(c: AntennaCondition, band: AntennaBand): [number, number] {
  let lo = ceiling(c.points, band.start);
  const hi = ceiling(c.points, band.stop);
  if (c.points[lo]!.frequency > band.start) lo--;
  return [lo, hi];
}

function checkBand(c: AntennaCondition, band: AntennaBand): void {
  const [lo, hi] = span(c, band);
  for (let i = lo; i <= hi; i++) requirePassive(c.points[i]!);
}

/** Strict legacy reader, optionally cropping to an explicitly selected band. */
export function readAntenna(name: string, text: string, band?: AntennaBand): AntennaCondition {
  if (!/\.s1p$/i.test(name)) throw new Error('Choose a one-port Touchstone (.s1p) file.');
  const c = fromTouchstone(name, readTouchstone(text, 1));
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
  checkBand(c, band);
  const edge = (frequency: number) => ({ frequency, gamma: antennaGammaAt(c, frequency) });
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

/**
 * Find measured windows, never extrapolated band edges. Propose the familiar
 * Wi-Fi range only if the whole band is usable and the observed dip or the
 * span of passive samples near 2.4 GHz supports it. Elsewhere propose runs of
 * at least three samples with 6 dB return loss. These are editable hints,
 * not evidence of an antenna standard, radiated power or occupied bandwidth.
 */
export function suggestAntennaBands(c: AntennaCondition): AntennaBand[] {
  validateAntenna({ ...c, raw: true });
  const mag = c.points.map((p) => cabs(p.gamma));
  function runs(limit: number) {
    const intervals: AntennaBand[] = [];
    let first = 0;
    for (let i = 0; i <= mag.length; i++) {
      if (i < mag.length && mag[i]! < limit) continue;
      if (i - first >= 3)
        intervals.push({ start: c.points[first]!.frequency, stop: c.points[i - 1]!.frequency });
      first = i + 1;
    }
    return intervals;
  }
  const passive = runs(1);
  const wifi = passive.find((b) => b.start <= WIFI_24.start && b.stop >= WIFI_24.stop);
  const dipLimit = 10 ** (-6 / 20);
  const suggestions: AntennaBand[] = [];
  let covered: AntennaBand | undefined;
  if (wifi) {
    const inBand = mag.filter(
      (_, i) => c.points[i]!.frequency >= WIFI_24.start && c.points[i]!.frequency <= WIFI_24.stop,
    );
    // A flat, broadband match spanning GHz says nothing about Wi-Fi.
    const focused = wifi.start >= 2.2e9 && wifi.stop <= 2.7e9;
    const dip = Math.min(...inBand) < dipLimit && Math.max(...inBand) - Math.min(...inBand) >= 0.1;
    if (inBand.length >= 3 && (focused || dip)) {
      suggestions.push(WIFI_24);
      // Do not turn adjacent ripple in the same narrow passband into a
      // second target. Keep independent dips on a wide multiband sweep.
      covered = focused ? wifi : WIFI_24;
    }
  }
  if (Math.max(...mag) - Math.min(...mag) >= 0.1) {
    const dips = runs(dipLimit).filter(
      (b) => !covered || b.stop < covered.start || b.start > covered.stop,
    );
    suggestions.push(...dips.sort((a, b) => b.stop - b.start - (a.stop - a.start)));
  }
  // If no dips stand out, offer the widest contiguous passive span rather
  // than guessing an application. Two samples suffice for a manual band.
  if (!suggestions.length && passive.length)
    suggestions.push(passive.reduce((a, b) => (b.stop - b.start > a.stop - a.start ? b : a)));
  return suggestions.slice(0, MAX_ANTENNA_BANDS).sort((a, b) => a.start - b.start);
}

/** Sorted, disjoint optimization intervals common to every active bare load.
 * Absent selection preserves the legacy overlap. An explicitly empty selection
 * must not silently score the entire measurement. */
export function antennaBands(study: AntennaStudy): AntennaBand[] {
  const active = activeLoads(study.conditions);
  if (!active.length)
    throw new Error('Select at least one bare antenna load. Measured builds are comparisons only.');
  if (study.conditions.length > MAX_ANTENNAS)
    throw new Error(`Use up to ${MAX_ANTENNAS} conditions.`);
  for (const c of active) validateAntenna({ ...c, raw: true });
  const overlap = antennaOverlap(active);
  if (!overlap)
    throw new Error(
      'No common frequency band. Deselect a condition or use overlapping measurements.',
    );
  const selection = study.bands ?? [study.band ?? overlap];
  if (!selection.length || selection.length > MAX_ANTENNA_BANDS)
    throw new Error(`Select 1 to ${MAX_ANTENNA_BANDS} bands.`);
  const bands = [...selection].sort((a, b) => a.start - b.start);
  for (const [i, band] of bands.entries()) {
    if (!(band.start >= overlap.start && band.stop <= overlap.stop && band.stop > band.start))
      throw new Error('Choose a band inside the shared range. Extrapolation is disabled.');
    if (i > 0 && bands[i - 1]!.stop >= band.start)
      throw new Error('Use separate bands or combine overlapping bands.');
    for (const c of active) checkBand(c, band);
  }
  return bands;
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
 * Each band gets 201 common evaluation frequencies including both edges.
 * Each trace also contributes every native row within that band. Midpoints
 * are computed within each band separately so even a non-passive stopband
 * cannot affect the objective. With six bands, 2001 rows and eight traces
 * there are at most 51,264 distinct verification loads.
 */
export function antennaGrid(study: AntennaStudy, verify = false): AntennaFrame[] {
  const bands = antennaBands(study);
  const active = activeLoads(study.conditions);
  const frames = new Map<number, Termination[]>();
  for (const { start, stop } of bands) {
    const uniform = sweepPoints(start, stop, 201);
    for (const [condition, c] of active.entries()) {
      const grid = new Set([start, stop, ...uniform.filter((f) => f > start && f < stop)]);
      for (const p of c.points)
        if (p.frequency > start && p.frequency < stop) grid.add(p.frequency);
      if (verify) {
        const ordered = [...grid].sort((a, b) => a - b);
        for (let i = 1; i < ordered.length; i++) {
          const prev = ordered[i - 1]!;
          grid.add(prev + (ordered[i]! - prev) / 2);
        }
      }
      for (const frequency of grid) {
        const z = antennaZAt(c, frequency);
        if (!(z.re > 0 && Number.isFinite(z.re) && Number.isFinite(z.im)))
          throw new Error(`Invalid termination at ${frequency} Hz.`);
        const loads = frames.get(frequency) ?? [];
        loads.push({ condition, z });
        frames.set(frequency, loads);
      }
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
