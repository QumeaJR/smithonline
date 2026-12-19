import {
  antennaBands,
  antennaCost,
  antennaGrid,
  assessAntennas,
  type AntennaBand,
  type AntennaStudy,
  type BenchTolerance,
} from './antenna.js';
import { benchTolerances, fittedBoards, fittedCount, variation } from './antennaTolerance.js';
import type { Element } from './elements.js';
import type { Ladder } from './ladder.js';
import { OPTIMIZE_FAIL, type OptimizeProgress, type OptimizeResult } from './optimize.js';
import { inPartRange, type LibraryPart } from './parts.js';

export interface StockTolerance {
  readonly index: number;
  readonly unit: BenchTolerance['unit'];
  readonly limit: number;
}

export interface StockBandLimit {
  readonly band: AntennaBand;
  readonly cost: number;
  readonly condition: string;
  readonly frequency: number;
  /** Physical values at the limiting sample. Never apply these as the BOM. */
  readonly values: readonly { index: number; value: number }[];
}

export interface StockToleranceReport {
  readonly cases: number;
  readonly nominal: number;
  readonly worst: number;
  readonly bands: readonly StockBandLimit[];
  readonly nominalWinner: {
    readonly cost: number;
    readonly worst: number;
    readonly elements: readonly Element[];
  };
}

export interface AntennaStockResult extends OptimizeResult {
  /** Before and after remain nominal scores for schematic verification. */
  readonly tolerance?: StockToleranceReport;
}

export type AntennaStock =
  | {
      readonly kind: 'values';
      readonly L: readonly number[];
      readonly C: readonly number[];
      readonly tolerances?: readonly StockTolerance[];
    }
  | { readonly kind: 'library'; readonly parts: readonly LibraryPart[] };

/** Parse an explicit stock list in the units printed on the field. */
export function antennaValues(input: string, unit: number): number[] {
  if (!input.trim()) return [];
  const values = input
    .trim()
    .split(/[\s,;]+/)
    .map((v) => Number(v) * unit);
  if (!values.every((v) => v > 0 && Number.isFinite(v)))
    throw new Error('Enter positive numbers in the displayed units.');
  return [...new Set(values)];
}

/** Exact finite search on the verification grid. Never optimize a continuous
 * surrogate or snap its solution. The worker receives the resolved package,
 * Q and board models. A measured part supersedes the package model, keeping
 * the same board trace and via. Unselected elements stay in place. */
export function searchAntennaStock(
  ladder: Ladder,
  study: AntennaStudy,
  stock: AntennaStock,
  indices: readonly number[],
  onProgress?: (p: OptimizeProgress) => void,
): AntennaStockResult {
  const grid = antennaGrid(study, true);
  const start = grid[0]!.frequency,
    stop = grid.at(-1)!.frequency;
  const cost = antennaCost(grid, ladder.z0, study.goal, study.sourceX);
  if (!indices.length || new Set(indices).size !== indices.length)
    throw new Error('Select an adjustable L or C.');
  const choices = indices.map((i) => {
    const el = ladder.elements[i];
    if (!el || (el.kind !== 'L' && el.kind !== 'C'))
      throw new Error('Stock search varies inductors and capacitors only.');
    const variants: Element[] =
      stock.kind === 'values'
        ? [...new Set(stock[el.kind])]
            .filter((v) => Number.isFinite(v) && v > 0)
            .map((value) => ({ ...el, value }))
        : stock.parts
            .filter(
              (p) =>
                p.type === el.kind &&
                p.data &&
                inPartRange(p.range, start) &&
                inPartRange(p.range, stop),
            )
            .map((part) => ({
              kind: 'part',
              orientation: el.orientation,
              part,
              ...(el.board ? { board: el.board } : {}),
            }));
    if (!variants.length)
      throw new Error(
        'No ' + el.kind + ' candidates cover the band. Check the stock or S2P files.',
      );
    return variants;
  });
  const total = choices.reduce((n, set) => n * set.length, 1);
  const loads = grid.reduce((n, p) => n + p.loads.length, 0);
  const limits = stock.kind === 'values' ? (stock.tolerances ?? []) : [];
  // Validate absolute spreads against actual stock, not the wizard seed.
  const sample = ladder.elements.slice();
  for (const [j, list] of choices.entries()) sample[indices[j]!] = list[0]!;
  const rows = benchTolerances(
    limits.map(({ index, unit, limit }) => ({
      index,
      unit,
      fitted: limit,
      replacement: 0,
    })),
    sample,
  );
  const cases = fittedCount(rows);
  if (total > 25000 || total * cases * loads > 12e6) {
    if (cases > 1)
      throw new Error(
        'Too many combinations. ' +
          total +
          ' networks × ' +
          cases +
          ' tolerance cases × ' +
          loads +
          ' load samples exceed the search budget. Narrow the stock lists or fix more parts.',
      );
    throw new Error('Too many combinations. Narrow the list or fix more parts.');
  }
  // Reject an invalid range anywhere in the list before starting the RF sweep.
  for (const row of rows) {
    const list = choices[indices.indexOf(row.index)];
    if (list) for (const el of list) variation(el, row, 'fitted');
  }
  const before = cost(ladder.elements);
  let after = OPTIMIZE_FAIL;
  let worst = OPTIMIZE_FAIL;
  let nominalWinner: StockToleranceReport['nominalWinner'] | undefined;
  let elements: readonly Element[] = ladder.elements;
  const trial = ladder.elements.slice();
  const stride = Math.max(1, Math.ceil(total / 50));
  for (let k = 0; k < total; k++) {
    let n = k;
    for (const [j, list] of choices.entries()) {
      trial[indices[j]!] = list[n % list.length]!;
      n = Math.floor(n / list.length);
    }
    // Each case has one physical value per position across every band and load.
    // Nominal is always the first case, including for fixed positions.
    const boards = cases === 1 ? [trial] : fittedBoards(trial, rows);
    const nominal = cost(trial);
    let score = nominal;
    for (let n = 1; n < boards.length; n++) score = Math.max(score, cost(boards[n]!));
    if (score < OPTIMIZE_FAIL) {
      if (cases > 1 && (!nominalWinner || nominal < nominalWinner.cost))
        nominalWinner = { cost: nominal, worst: score, elements: trial.slice() };
      if (score < worst || (score === worst && nominal < after)) {
        worst = score;
        after = nominal;
        elements = trial.slice();
      }
    }
    if ((k + 1) % stride === 0 || k === total - 1)
      onProgress?.({ done: k + 1, total, best: worst });
  }
  if (after === OPTIMIZE_FAIL)
    throw new Error('No valid component combination across the entire band.');
  let tolerance: StockToleranceReport | undefined;
  if (nominalWinner) {
    // Re-evaluate only the winning BOM to report the limiting condition,
    // frequency and physical component values in each disjoint band.
    const boards = fittedBoards(elements, rows);
    const bands = antennaBands(study).map((band) => {
      const frames = grid.filter(({ frequency: f }) => f >= band.start && f <= band.stop);
      let limit: StockBandLimit | undefined;
      for (const board of boards) {
        const result = assessAntennas(board, ladder.z0, study, frames);
        if (limit && result.cost <= limit.cost) continue;
        const trace = result.worst;
        const point = study.goal === 'power' ? trace.leastPower : trace.worstMatch;
        const values = rows.map(({ index }) => {
          const el = board[index]!;
          if (el.kind !== 'L' && el.kind !== 'C') throw new Error('Check tolerance position.');
          return { index, value: el.value };
        });
        limit = {
          band,
          cost: result.cost,
          condition: trace.name,
          frequency: point.frequency,
          values,
        };
      }
      return limit!;
    });
    tolerance = { cases, nominal: after, worst, bands, nominalWinner };
  }
  return {
    ...(tolerance ? { tolerance } : {}),
    before,
    after,
    indices,
    elements,
    evaluations: total,
    frequencies: grid.map((p) => p.frequency),
  };
}
