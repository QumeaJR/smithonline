/** Radio-side observations and conditional component changes for a populated board. */
import { throughAbcd, transmissionS21 } from './abcd.js';
import { cabs, cadd, csub, cmul, cdiv, complex, type Complex } from './complex.js';
import { zToGamma, vswr } from './conversions.js';
import { ladderAbcd, type Element } from './elements.js';
import {
  MAX_ANTENNAS,
  antennaGammaAt,
  antennaGrid,
  antennaZAt,
  assessAntennas,
  type AntennaBand,
  type BenchTolerance,
  type AntennaCondition,
  type AntennaGoal,
  type AntennaFrame,
  type AntennaStudy,
  type AntennaTrace,
} from './antenna.js';
import type { AntennaStock } from './antennaStock.js';
import { inPartRange, partKey } from './parts.js';

function sourceGamma(z: Complex, r: number, x: number) {
  return zToGamma(complex(z.re, z.im + x), r);
}

function observed(
  build: AntennaCondition,
  bands: readonly AntennaBand[],
  sourceX: number,
  goal: AntennaGoal = 'vswr',
): AntennaStudy {
  if (!build.built) throw new Error('Select a populated board measurement.');
  return { conditions: [{ ...build, enabled: true, built: false }], bands, goal, sourceX };
}

/** Both wave residuals and the VSWR difference use the same frequency and
 * source. Include the native points of BOTH traces on an irregular sweep.
 * Never compare a difference of independent VSWR maxima as a point error. */
export function compareAntennaBuild(
  load: AntennaCondition,
  build: AntennaCondition,
  network: readonly Element[],
  band: AntennaBand,
  r: number,
  x = 0,
) {
  if (load.built) throw new Error('Prediction requires a bare antenna.');
  const grid = antennaGrid(
    { goal: 'vswr', conditions: [{ ...load, enabled: true }], bands: [band] },
    true,
  );
  const radio = antennaGrid(observed(build, [band], x), true);
  const frequencies = new Set([...grid, ...radio].map((p) => p.frequency));
  let measured = 0,
    predicted = 0,
    frequency = 0,
    atMeasuredPeak = 0,
    maxError = -1,
    errorFrequency = 0;
  for (const f of frequencies) {
    const actual = sourceGamma(antennaZAt(build, f), r, x);
    const expected = sourceGamma(throughAbcd(ladderAbcd(network, f), antennaZAt(load, f)), r, x);
    const gm = cabs(actual),
      gp = cabs(expected);
    if (!(gm < 1 && gp <= 1 + 1e-9 && r > 0 && Number.isFinite(r)))
      throw new Error('Check source, calibration and part coverage.');
    const m = vswr(gm),
      p = vswr(Math.min(1, gp));
    if (m > measured || (m === measured && f < frequency)) {
      measured = m;
      frequency = f;
      atMeasuredPeak = p;
    }
    predicted = Math.max(predicted, p);
    const error = cabs(csub(actual, expected));
    if (error > maxError) {
      maxError = error;
      errorFrequency = f;
    }
  }
  return { measured, predicted, frequency, atMeasuredPeak, maxError, errorFrequency };
}

/** Solve Zin=(A Zant+B)/(C Zant+D). The file reference belongs to the
 * instrument. The radio source reactance is never removed as a physical part.
 * Sensitivity is |dΓant/dΓin| in the same real file reference at both ports. */
export function recoverAntennaAt(
  network: readonly Element[],
  input: Complex,
  f: number,
  reference: number,
) {
  const m = ladderAbcd(network, f);
  const a = m.a,
    b = m.b,
    c = m.c,
    d = m.d;
  const den = csub(a, cmul(c, input)),
    num = csub(cmul(d, input), b);
  const ad = cmul(a, d),
    bc = cmul(b, c),
    det = cabs(csub(ad, bc));
  const ref = complex(reference);
  const scale = cabs(cadd(num, cmul(ref, den)));
  const sensitivity = det * (cabs(cadd(input, ref)) / scale) ** 2;
  const fail = (why: string) =>
    new Error(
      why +
        ' at ' +
        Number((f / 1e6).toPrecision(8)) +
        ' MHz. Check fitted parts and the VNA plane, or measure the bare antenna.',
    );
  if (!(
    reference > 0 &&
    Number.isFinite(reference) &&
    input.re > 0 &&
    Number.isFinite(cabs(input))
  ))
    throw fail('Invalid measured input');
  // Do not infer a load from an isolated, near-singular or highly attenuating fixture.
  // A 0.01 error in S11 with 100x amplification can span the entire unit radius.
  if (
    m.isolated ||
    !(
      det > 128 * Number.EPSILON * (cabs(ad) + cabs(bc)) &&
      cabs(den) > 0 &&
      sensitivity > 0 &&
      sensitivity < 100
    )
  )
    throw fail('Unstable network removal');
  const z = cdiv(num, den);
  if (!(z.re > 0 && Number.isFinite(cabs(z)) && cabs(zToGamma(z, reference)) < 1))
    throw fail('Recovered load is non-passive');
  const gamma = zToGamma(input, reference);
  const roundTrip = zToGamma(throughAbcd(m, z), reference);
  if (!(cabs(csub(gamma, roundTrip)) < 1e-8)) throw fail('Network reconstruction failed');
  if (!(transmissionS21(m, z, reference).mag ** 2 <= 1 - cabs(gamma) ** 2 + 1e-8))
    throw fail('Fitted model implies gain');
  return { z, sensitivity };
}

export interface BenchRequest {
  readonly build: AntennaCondition;
  readonly bands: readonly AntennaBand[];
  /** Resolved as fitted, including package, Q and board effects. */
  readonly network: readonly Element[];
  readonly z0: number;
  readonly sourceX: number;
  readonly goal: AntennaGoal;
  readonly stock: AntennaStock;
  readonly indices: readonly number[];
  readonly marker: number;
}
export interface BenchChange {
  index: number;
  replacement: Element;
}
export interface BenchScore {
  vswr: number;
  frequency: number;
  power: number;
}
export interface BenchSpread {
  cases: number;
  improved: number;
  tied: number;
  /** Range of the selected objective. Power is a fraction of available source power. */
  low: number;
  high: number;
  /** Smallest improvement against the corresponding fitted case. */
  margin: number;
  limiting: { index: number; fitted: number; replacement?: number }[];
}
export interface BenchChoice extends BenchScore {
  spread?: BenchSpread;
  changes: BenchChange[];
  traces: AntennaTrace[];
}
export interface BenchResult {
  before: BenchScore;
  one?: BenchChoice;
  two?: BenchChoice;
  /** Present when tolerances were checked. Empty when no change improved every case. */
  checked?: { one?: BenchChoice; two?: BenchChoice };
  marker: number;
  load: Complex;
  sensitivity: number;
  tested: number;
  rejected: number;
  pairsSkipped: boolean;
}

function alternatives(el: Element, stock: AntennaStock, lo: number, hi: number): Element[] {
  if (el.kind !== 'L' && el.kind !== 'C' && el.kind !== 'part') return [];
  if (stock.kind === 'values') {
    if (el.kind === 'part') return [];
    return [...new Set(stock[el.kind])]
      .filter(
        (v) =>
          v > 0 && Number.isFinite(v) && Math.abs(v - el.value) > 1e-12 * Math.max(v, el.value),
      )
      .map((value) => ({ ...el, value }));
  }
  const type = el.kind === 'part' ? el.part.type : el.kind;
  return stock.parts
    .filter(
      (p) =>
        p.type === type &&
        p.data &&
        inPartRange(p.range, lo) &&
        inPartRange(p.range, hi) &&
        !(el.kind === 'part' && partKey(p) === partKey(el.part)),
    )
    .map((part) => ({
      kind: 'part',
      part,
      orientation: el.orientation,
      ...(el.board ? { board: el.board } : {}),
    }));
}

function score(traces: readonly AntennaTrace[]): BenchScore {
  const worst = traces.map((t) => t.worstMatch).reduce((a, b) => (a.vswr >= b.vswr ? a : b));
  return {
    vswr: worst.vswr,
    frequency: worst.frequency,
    power: Math.min(...traces.map((t) => t.leastPower.power)),
  };
}

function spreadSI(value: number, unit: BenchTolerance['unit'], limit: number) {
  return limit * (unit === '%' ? value / 100 : unit === 'pF' ? 1e-12 : 1e-9);
}

function variation(
  el: Element,
  row: BenchTolerance | undefined,
  which: 'fitted' | 'replacement',
): Element[] {
  if (!row?.[which] || (el.kind !== 'L' && el.kind !== 'C')) return [el];
  const delta = spreadSI(el.value, row.unit, row[which]);
  if (!(delta > 0 && el.value > delta && Number.isFinite(el.value + delta)))
    throw new Error('Tolerance must leave a positive value at #' + (row.index + 1) + '.');
  return [el, { ...el, value: el.value - delta }, { ...el, value: el.value + delta }];
}

/** Validate both project imports and worker requests. Keep only known fields. */
export function benchTolerances(raw: unknown, network: readonly Element[]): BenchTolerance[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > network.length)
    throw new Error('Invalid part tolerances.');
  const rows: BenchTolerance[] = [];
  const used = new Set<number>();
  for (const row of raw) {
    const { index, unit, fitted, replacement } = row ?? {};
    const el = network[index];
    if (
      !Number.isInteger(index) ||
      used.has(index) ||
      !el ||
      (el.kind !== 'L' && el.kind !== 'C') ||
      (unit !== '%' && unit !== (el.kind === 'L' ? 'nH' : 'pF')) ||
      ![fitted, replacement].every((v) => Number.isFinite(v) && v >= 0 && (unit !== '%' || v < 100))
    )
      throw new Error('Check part tolerances. Use non-negative values and percentages below 100.');
    used.add(index);
    variation(el, row, 'fitted');
    if (fitted || replacement) rows.push({ index, unit, fitted, replacement });
  }
  return rows;
}

function fittedCount(rows: readonly BenchTolerance[]) {
  return 3 ** rows.filter((r) => r.fitted).length;
}

function fittedBoards(network: readonly Element[], rows: readonly BenchTolerance[]) {
  let boards = [network.slice()];
  for (const row of rows) {
    if (!row.fitted) continue;
    const values = variation(network[row.index]!, row, 'fitted');
    boards = boards.flatMap((board) =>
      values.map((el) => {
        const copy = board.slice();
        copy[row.index] = el;
        return copy;
      }),
    );
  }
  return boards;
}

/** Evaluate the board's own measurement grid. Invert AFTER interpolating
 * complex input S11, not by interpolating a second, guessed load sweep.
 * Results are conditional on the unchanged antenna and the fitted model. */
export function suggestAntennaSwaps(req: BenchRequest): BenchResult {
  const { build, bands, sourceX, network, z0, stock, goal } = req;
  const study = observed(build, bands, sourceX, goal);
  const grid = antennaGrid(study, true);
  const lo = grid[0]!.frequency,
    hi = grid.at(-1)!.frequency;
  const rows = benchTolerances(build.tolerances, network);
  const limits = new Map(rows.map((row) => [row.index, row]));
  const marker = bands.some((b) => req.marker >= b.start && req.marker <= b.stop) ? req.marker : lo;
  const load = recoverAntennaAt(network, antennaZAt(build, marker), marker, build.z0).z;
  const options = [...new Set(req.indices)].flatMap((index) => {
    const el = network[index];
    if (!el || ('fixedForOptimization' in el && el.fixedForOptimization)) return [];
    const variants = alternatives(el, stock, lo, hi);
    const count =
      variants.length * (stock.kind === 'values' && limits.get(index)?.replacement ? 3 : 1);
    return count ? [{ index, variants, count }] : [];
  });
  if (!options.length)
    throw new Error(
      'No alternatives for the free positions. Check stock, part coverage and fixed values.',
    );
  const fits = fittedCount(rows);
  const singles = options.reduce((n, o) => n + o.count, 0);
  const pairs = options.reduce((n, o) => n + o.count * (singles - o.count), 0) / 2;
  const budget = Math.min(25000, Math.floor(12e6 / grid.length)) / fits;
  if (fits * grid.length > 250000 || singles > budget)
    throw new Error(
      'Too many cases. Narrow the stock lists, select fewer positions or reduce the number of tolerances.',
    );
  const pairsSkipped = singles + pairs > budget;
  const checking = fits > 1 || options.some((o) => o.count > o.variants.length);
  function evaluate(trial: readonly Element[], recovered: AntennaFrame[]) {
    const t = assessAntennas(trial, z0, study, recovered).worst;
    for (const p of t.points) {
      if (!(p.power <= 1 - cabs(sourceGamma(p.input, z0, sourceX)) ** 2 + 1e-8))
        throw new Error('The model implies gain. Check part data.');
    }
    return score([t]);
  }

  // Each possible fitted board must explain the same measured input. Recover
  // once per board. A part that stays soldered in keeps its actual value.
  const boards = fittedBoards(network, rows);
  const measured = assessAntennas([], z0, study, grid).worst.worstMatch;
  let sensitivity = 0;
  const cases = boards.map((board) => {
    const recovered = grid.map(({ frequency, loads }) => {
      const p = recoverAntennaAt(board, loads[0]!.z, frequency, build.z0);
      sensitivity = Math.max(sensitivity, p.sensitivity);
      return { frequency, loads: [{ condition: 0, z: p.z }] };
    });
    const before = evaluate(board, recovered);
    before.vswr = measured.vswr;
    before.frequency = measured.frequency;
    return { board, recovered, before };
  });
  const { before, recovered } = cases[0]!;
  const result: BenchResult = {
    before,
    marker,
    load,
    sensitivity,
    pairsSkipped,
    tested: 0,
    rejected: 0,
    ...(checking ? { checked: {} } : {}),
  };
  const metric = (s: BenchScore) => (goal === 'power' ? s.power : s.vswr);
  const gain = (base: BenchScore, test: BenchScore) =>
    goal === 'power' ? test.power - base.power : base.vswr - test.vswr;
  const epsilon = 1e-10;
  function inspect(changes: BenchChange[], nominal: BenchScore): BenchSpread {
    const spread: BenchSpread = {
      cases: 0,
      improved: 0,
      tied: 0,
      low: Infinity,
      high: -Infinity,
      margin: Infinity,
      limiting: [],
    };
    const replacements = changes.reduce<BenchChange[][]>(
      (sets, { index, replacement }) => {
        const parts = variation(replacement, limits.get(index), 'replacement');
        return sets.flatMap((set) => parts.map((part) => [...set, { index, replacement: part }]));
      },
      [[]],
    );
    for (const fit of cases) {
      for (const set of replacements) {
        const trial = fit.board.slice();
        for (const c of set) trial[c.index] = c.replacement;
        const test = spread.cases === 0 ? nominal : evaluate(trial, fit.recovered);
        const improvement = gain(fit.before, test);
        spread.cases++;
        if (improvement > epsilon) spread.improved++;
        else if (improvement >= -epsilon) spread.tied++;
        spread.low = Math.min(spread.low, metric(test));
        spread.high = Math.max(spread.high, metric(test));
        if (improvement < spread.margin) {
          spread.margin = improvement;
          spread.limiting = rows.flatMap(({ index, fitted, replacement }) => {
            const old = fit.board[index]!;
            const part = set.find((c) => c.index === index)?.replacement;
            const next = part?.kind === 'L' || part?.kind === 'C' ? part.value : undefined;
            if ((old.kind !== 'L' && old.kind !== 'C') || (!fitted && !(replacement && next)))
              return [];
            return [
              { index, fitted: old.value, ...(next !== undefined ? { replacement: next } : {}) },
            ];
          });
        }
      }
    }
    return spread;
  }
  function check(changes: BenchChange[], key: 'one' | 'two') {
    const trial = network.slice();
    for (const c of changes) trial[c.index] = c.replacement;
    result.tested++;
    try {
      const s = evaluate(trial, recovered);
      // Nominal is one of the required cases. A failure here rules out both rankings.
      if (!(gain(before, s) > epsilon)) return;
      const choice: BenchChoice = { ...s, changes, traces: [] };
      const checked = result.checked;
      if (checked) {
        const spread = inspect(changes, s);
        choice.spread = spread;
        const best = checked[key] ?? checked.one;
        if (spread.margin > (best?.spread?.margin ?? 0) + epsilon) checked[key] = choice;
      }
      if (gain(result[key] ?? result.one ?? before, s) > epsilon) result[key] = choice;
    } catch {
      result.rejected++;
    }
  }
  for (const { index, variants } of options) {
    for (const replacement of variants) check([{ index, replacement }], 'one');
  }
  if (!pairsSkipped) {
    for (const [i, a] of options.entries())
      for (const b of options.slice(i + 1)) {
        for (const first of a.variants)
          for (const second of b.variants)
            check(
              [
                { index: a.index, replacement: first },
                { index: b.index, replacement: second },
              ],
              'two',
            );
      }
  }
  if (result.tested === result.rejected)
    throw new Error('No physically valid replacements cover all selected bands.');
  for (const choice of new Set([
    result.one,
    result.two,
    result.checked?.one,
    result.checked?.two,
  ])) {
    if (!choice) continue;
    const changed = network.slice();
    for (const c of choice.changes) changed[c.index] = c.replacement;
    choice.traces = bands.map(
      (b) =>
        assessAntennas(
          changed,
          z0,
          study,
          recovered.filter((p) => p.frequency >= b.start && p.frequency <= b.stop),
        ).worst,
    );
  }
  return result;
}

/** Independent check only when both boards represent the same radiator and
 * setup. Use the second scan to predict both the selected board and its swap.
 * The difference between the observations is evidence, not an uncertainty bound. */
export function checkAntennaSwap(
  req: BenchRequest,
  alternative: AntennaCondition,
  otherNetwork: readonly Element[],
  choice: BenchChoice,
) {
  const { bands, network, build, z0, sourceX } = req;
  const a = observed(build, bands, sourceX),
    b = observed(alternative, bands, sourceX);
  const fs = new Set([...antennaGrid(a, true), ...antennaGrid(b, true)].map((p) => p.frequency));
  const test = network.slice();
  for (const change of choice.changes) test[change.index] = change.replacement;
  let discrepancy = 0;
  const recovered = Array.from(fs)
    .sort((f, g) => f - g)
    .map((f) => {
      const { z } = recoverAntennaAt(otherNetwork, antennaZAt(alternative, f), f, alternative.z0);
      const actual = sourceGamma(antennaZAt(build, f), z0, sourceX);
      const fitted = sourceGamma(throughAbcd(ladderAbcd(network, f), z), z0, sourceX);
      discrepancy = Math.max(discrepancy, cabs(csub(actual, fitted)));
      return { frequency: f, loads: [{ condition: 0, z }] };
    });
  const predict = (els: readonly Element[]) => {
    const t = assessAntennas(els, z0, b, recovered).worst;
    for (const p of t.points)
      if (!(p.power <= 1 - cabs(sourceGamma(p.input, z0, sourceX)) ** 2 + 1e-8))
        throw new Error('Check part models for gain.');
    return score([t]);
  };
  return { discrepancy, baseline: predict(network), swap: predict(test) };
}

// Keep very deep nulls in the original reference. When references differ,
// interpolate complex S11 before converting through impedance.
function buildMagnitude(scan: AntennaCondition, frequency: number, z0: number) {
  const g = cabs(
    scan.z0 === z0 ? antennaGammaAt(scan, frequency) : zToGamma(antennaZAt(scan, frequency), z0),
  );
  if (!(g < 1)) throw new Error('Check passivity in the selected reference.');
  return g;
}

/** Direct radio-port observations, in import order. Validate each build on
 * this band alone. One incomplete scan must neither truncate the band nor
 * prevent comparison of the other boards. Include every usable scan's
 * native rows, endpoints and verification grid for a common cursor. */
export function measuredBuildBand(
  conditions: readonly AntennaCondition[],
  band: AntennaBand,
  z0: number,
) {
  if (!(z0 > 0 && Number.isFinite(z0))) throw new Error('Use a positive real reference.');
  if (conditions.length > MAX_ANTENNAS) throw new Error('Too many measurements.');
  const builds = conditions.filter((c) => c.built && c.enabled);
  const grid = new Set<number>();
  const available = builds.map((scan) => {
    try {
      for (const frame of antennaGrid(observed(scan, [band], 0), true)) grid.add(frame.frequency);
      return true;
    } catch {
      return false;
    }
  });
  const frequencies = [...grid].sort((a, b) => a - b);
  const traces = builds.map((scan, index) => {
    if (!available[index]) return null;
    try {
      const magnitudes = frequencies.map((f) => buildMagnitude(scan, f, z0));
      const peak = magnitudes.reduce((a, m, i) => (m > magnitudes[a]! ? i : a), 0);
      return { magnitudes, vswr: vswr(magnitudes[peak]!), frequency: frequencies[peak]! };
    } catch {
      return null;
    }
  });
  return { band, frequencies, traces };
}

/** Both scans describe the radio port. Normalize at the selected VNA reference
 * before comparing. The two peaks can occur at different frequencies. */
export function measuredBuildPeaks(
  reference: AntennaCondition,
  build: AntennaCondition,
  bands: readonly AntennaBand[],
) {
  const grid = antennaGrid(
    {
      conditions: [
        ...observed(reference, bands, 0).conditions,
        ...observed(build, bands, 0).conditions,
      ],
      bands,
      goal: 'vswr',
    },
    true,
  );
  return bands.map((band) => {
    const peak = (scan: AntennaCondition) => {
      let worst = 0,
        frequency = 0;
      for (const { frequency: f } of grid) {
        if (f < band.start || f > band.stop) continue;
        const value = vswr(buildMagnitude(scan, f, build.z0));
        if (value > worst) {
          worst = value;
          frequency = f;
        }
      }
      return { vswr: worst, frequency };
    };
    return { band, reference: peak(reference), build: peak(build) };
  });
}

export interface MeasurementCheckRequest {
  /** Zero-based slots confirmed to be the same physical parts on both scans. */
  sharedIndices?: readonly number[];
  /** Radio-side scan to predict. Both networks include package and board effects. */
  build: AntennaCondition;
  network: readonly Element[];
  /** Either a bare antenna at the load plane or another measured board. */
  reference: AntennaCondition;
  referenceNetwork: readonly Element[];
  bands: readonly AntennaBand[];
}

/** Only offer the same physical L/C for matching slots, values, orientation,
 * package and loss model. The user must still confirm it stayed on the board. */
export function sharedPartOptions({
  build,
  reference,
  network,
  referenceNetwork,
}: MeasurementCheckRequest) {
  if (!reference.built || !build.built || network.length !== referenceNetwork.length) return [];
  const rows = benchTolerances(build.tolerances, network);
  const prior = benchTolerances(reference.tolerances, referenceNetwork);
  return network.flatMap((el, index) => {
    const other = referenceNetwork[index]!;
    if (
      (el.kind !== 'L' && el.kind !== 'C') ||
      el.kind !== other.kind ||
      el.orientation !== other.orientation ||
      el.package !== other.package ||
      (el.q || Infinity) !== (other.q || Infinity) ||
      (el.parasitics?.esr ?? 0) !== (other.parasitics?.esr ?? 0) ||
      (el.parasitics?.esl ?? 0) !== (other.parasitics?.esl ?? 0) ||
      (el.parasitics?.cp ?? 0) !== (other.parasitics?.cp ?? 0) ||
      Math.abs(el.value - other.value) > 1e-12 * el.value
    )
      return [];
    const a = rows.find((r) => r.index === index && r.fitted);
    const b = prior.find((r) => r.index === index && r.fitted);
    if (!a && !b) return [];
    const delta = (r: BenchTolerance) => spreadSI(el.value, r.unit, r.fitted);
    const limit = a ?? b!;
    const conflict = !!(a && b && Math.abs(delta(a) - delta(b)) > 1e-12 * delta(a));
    return [{ index, limit, conflict }];
  });
}

function linkedRows(req: MeasurementCheckRequest) {
  const { build, reference, network, referenceNetwork, sharedIndices = [] } = req;
  const rows = benchTolerances(build.tolerances, network);
  const otherRows = benchTolerances(reference.tolerances, referenceNetwork);
  if (!sharedIndices.length) return { rows, otherRows, freeRows: rows };
  const options = sharedPartOptions(req);
  const linked = new Set<number>();
  for (const index of sharedIndices) {
    const option = options.find((o) => o.index === index);
    if (!option || option.conflict || linked.has(index))
      throw new Error('Check the position, nominal value and fitted limits of each shared part.');
    linked.add(index);
    // A single known tolerance applies to both measurements of this part.
    for (const list of [rows, otherRows]) {
      const i = list.findIndex((r) => r.index === index);
      if (i < 0) list.push(option.limit);
      else list[i] = option.limit;
    }
  }
  return { rows, otherRows, freeRows: rows.filter((r) => !linked.has(r.index)) };
}

interface SampledValue {
  index: number;
  value: number;
  kind: 'L' | 'C';
}

interface MeasurementFit {
  peak: number;
  frequency: number;
  errors: number[];
  referenceValues: SampledValue[];
  buildValues: SampledValue[];
}

export interface MeasurementCheck {
  frequencies: number[];
  cases: number;
  nominal: MeasurementFit;
  best: MeasurementFit;
  /** Minimum over cases of the largest absolute magnitude difference.
   * The case attaining this need not minimize the complex residual. */
  magnitudeFloor: number;
}

function sampledValues(board: readonly Element[], rows: readonly BenchTolerance[]): SampledValue[] {
  return rows.flatMap(({ index, fitted }) => {
    const el = board[index]!;
    return fitted && (el.kind === 'C' || el.kind === 'L')
      ? [{ index, value: el.value, kind: el.kind }]
      : [];
  });
}

/** Predict a measured radio port from another scan. Compare in the selected
 * file's real reference impedance, independent of the source matching goal.
 * Keep a single component assignment over the entire sweep and all bands. */
export function checkAntennaMeasurements(req: MeasurementCheckRequest): MeasurementCheck {
  const { build, network, reference, referenceNetwork, bands } = req;
  if (!build.built || build.name === reference.name)
    throw new Error('Choose a measured build and a different reference scan.');
  if (!reference.built && (referenceNetwork.length || reference.tolerances?.length))
    throw new Error('A bare reference must have no fitted network.');
  const study = observed(build, bands, 0);
  const input: AntennaStudy = {
    conditions: [{ ...reference, built: false, enabled: true }],
    bands,
    goal: 'vswr',
  };
  const frequencies = [
    ...new Set([...antennaGrid(study, true), ...antennaGrid(input, true)].map((p) => p.frequency)),
  ].sort((a, b) => a - b);
  const { rows, otherRows, freeRows } = linkedRows(req);
  const shared = req.sharedIndices ?? [];
  const cases = fittedCount(freeRows) * fittedCount(otherRows);
  if (cases * frequencies.length > 6e6)
    throw new Error(
      'Too many combinations for these scans. Reduce the number of fitted tolerances.',
    );
  const observedZ = frequencies.map((f) => antennaZAt(build, f));
  const actual = observedZ.map((z) => zToGamma(z, build.z0));
  const prior = frequencies.map((f) => antennaZAt(reference, f));
  const boards = fittedBoards(network, freeRows);
  // Reject an unsafe model explicitly. Dropping inconvenient corners would
  // make the set of tested component assignments ambiguous.
  for (const board of shared.length ? fittedBoards(network, rows) : boards) {
    for (const [i, f] of frequencies.entries()) recoverAntennaAt(board, observedZ[i]!, f, build.z0);
  }
  let nominal: MeasurementFit | undefined;
  let best: MeasurementFit | undefined;
  let magnitudeFloor = Infinity;
  for (const other of fittedBoards(referenceNetwork, otherRows)) {
    const loads = reference.built
      ? frequencies.map((f, i) => recoverAntennaAt(other, prior[i]!, f, reference.z0).z)
      : prior;
    for (const base of boards) {
      const board = shared.length ? base.slice() : base;
      for (const index of shared) {
        const el = board[index]!,
          prior = other[index]!;
        if ((el.kind === 'L' || el.kind === 'C') && el.kind === prior.kind)
          board[index] = { ...el, value: prior.value };
      }
      let peak = -1,
        frequency = 0,
        magnitude = 0;
      const errors = frequencies.map((f, i) => {
        const m = ladderAbcd(board, f);
        const z = loads[i]!;
        const predicted = zToGamma(throughAbcd(m, z), build.z0);
        const mag = cabs(predicted);
        if (!(mag <= 1 + 1e-9 && transmissionS21(m, z, build.z0).mag ** 2 <= 1 - mag ** 2 + 1e-8))
          throw new Error(
            'Check model passivity and coverage at ' + Number((f / 1e6).toPrecision(8)) + ' MHz.',
          );
        const error = cabs(csub(actual[i]!, predicted));
        if (error > peak) {
          peak = error;
          frequency = f;
        }
        // A matched, lossless line at the radio port can rotate Γ only.
        magnitude = Math.max(magnitude, Math.abs(cabs(actual[i]!) - mag));
        return error;
      });
      if (!best || peak < best.peak - 1e-12) {
        best = {
          peak,
          frequency,
          errors,
          referenceValues: sampledValues(other, otherRows),
          buildValues: sampledValues(board, rows),
        };
        nominal ??= best;
      }
      magnitudeFloor = Math.min(magnitudeFloor, magnitude);
    }
  }
  return { frequencies, cases, nominal: nominal!, best: best!, magnitudeFloor };
}
