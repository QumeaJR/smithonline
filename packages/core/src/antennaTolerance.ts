import type { BenchTolerance } from './antenna.js';
import type { Element } from './elements.js';

export function spreadSI(value: number, unit: BenchTolerance['unit'], limit: number) {
  return limit * (unit === '%' ? value / 100 : unit === 'pF' ? 1e-12 : 1e-9);
}

export function variation(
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

export function fittedCount(rows: readonly BenchTolerance[]) {
  return 3 ** rows.filter((r) => r.fitted).length;
}

export function fittedBoards(network: readonly Element[], rows: readonly BenchTolerance[]) {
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
