import { antennaCost, antennaGrid, type AntennaStudy } from './antenna.js';
import type { Element } from './elements.js';
import type { Ladder } from './ladder.js';
import { OPTIMIZE_FAIL, type OptimizeProgress, type OptimizeResult } from './optimize.js';
import { inPartRange, type LibraryPart } from './parts.js';

export type AntennaStock =
  | { readonly kind: 'values'; readonly L: readonly number[]; readonly C: readonly number[] }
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
): OptimizeResult {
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
  if (total > 25000 || total * loads > 12e6)
    throw new Error('Too many combinations. Narrow the list or fix more parts.');
  const before = cost(ladder.elements);
  let after = OPTIMIZE_FAIL;
  const trial = ladder.elements.slice();
  let elements: readonly Element[] = ladder.elements;
  const stride = Math.max(1, Math.ceil(total / 50));
  for (let k = 0; k < total; k++) {
    let n = k;
    for (const [j, list] of choices.entries()) {
      trial[indices[j]!] = list[n % list.length]!;
      n = Math.floor(n / list.length);
    }
    const score = cost(trial);
    if (score < after) {
      after = score;
      elements = trial.slice();
    }
    if ((k + 1) % stride === 0 || k === total - 1)
      onProgress?.({ done: k + 1, total, best: after });
  }
  if (after === OPTIMIZE_FAIL)
    throw new Error('No valid component combination across the entire band.');
  return {
    before,
    after,
    indices,
    elements,
    evaluations: total,
    frequencies: grid.map((p) => p.frequency),
  };
}
