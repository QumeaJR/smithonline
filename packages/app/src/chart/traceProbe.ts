import { zToGamma, type Complex } from '@smithonline/core';
import type { ChartProps } from './SmithChart';

export interface TraceHit {
  gamma: Complex;
  name: string;
  frequency: number;
  interpolated: boolean;
}

type Edge = {
  name: string;
  x: number;
  y: number;
  dx: number;
  dy: number;
  length2: number;
  start: number;
  end: number;
};
type Traces = Pick<
  ChartProps,
  | 'z0'
  | 'result'
  | 'sweep'
  | 'sweepKind'
  | 'antennaTraces'
  | 'measuredBoard'
  | 'measuredLoad'
  | 'realizedSweep'
  | 'packagedSweep'
  | 'realized'
  | 'packaged'
>;

/** Index the polylines actually drawn. A path break, a different operating band
 * or an unconnected marker never creates a segment the pointer can pick. */
export function probeLines(p: Traces) {
  const lines: Edge[] = [];
  function add(
    name: string,
    z: readonly Complex[],
    fs: readonly number[] | number | undefined,
    connected = true,
  ) {
    if (fs === undefined) return;
    let prev: Complex | undefined;
    let start = 0;
    for (const [i, point] of z.entries()) {
      const g = zToGamma(point, p.z0);
      const end = typeof fs === 'number' ? fs : fs[i];
      // pathOf limits extreme active impedances for rendering. Do not offer
      // a fictitious impedance on a segment shortened by that limit.
      if (end === undefined || !Number.isFinite(end) || !(Math.hypot(g.re, g.im) <= 3)) {
        prev = undefined;
        continue;
      }
      if (!prev || !connected) {
        prev = g;
        start = end;
      }
      const dx = g.re - prev.re,
        dy = g.im - prev.im;
      lines.push({ name, x: prev.re, y: prev.im, dx, dy, length2: dx * dx + dy * dy, start, end });
      prev = g;
      start = end;
    }
  }
  const board = p.measuredBoard;
  if (board) {
    add('Measured board', board.measured, board.frequencies);
    if (board.after) add('Retuned', board.after, board.frequencies);
    if (board.fitted) add('Fitted', board.fitted, board.frequencies);
    add('Designed', board.designed, board.frequencies);
  }
  for (const t of p.antennaTraces ?? []) if (t.measured) add(t.name, t.inputs, t.frequencies);
  for (const t of p.antennaTraces ?? []) if (!t.measured) add(t.name, t.inputs, t.frequencies);
  function sweep(name: string, rows: ChartProps['sweep'] | undefined, connected = true) {
    if (rows)
      add(
        name,
        rows.map((row) => row.zin),
        rows.map((row) => row.frequency),
        connected,
      );
  }
  sweep('Network', p.sweep, p.sweepKind === 'frequency');
  if (p.realized) sweep('Realized', p.realizedSweep);
  if (p.packaged) sweep('Packaged', p.packagedSweep);
  if (p.measuredLoad) {
    add('Load sample', p.measuredLoad.points, p.measuredLoad.frequencies, false);
    add('Load model', p.measuredLoad.curve, p.measuredLoad.curveFrequencies);
  }
  // Tuning arcs are at one frequency. Give frequency traces priority at crossings.
  for (const [i, arc] of p.result.arcs.entries()) add('Part ' + (i + 1), arc, p.result.frequency);
  for (const [i, arc] of (p.realized?.arcs ?? []).entries())
    add('Realized ' + (i + 1), arc, p.result.frequency);
  for (const [i, arc] of (p.packaged?.arcs ?? []).entries())
    add('Packaged ' + (i + 1), arc, p.result.frequency);
  return lines;
}

/** Project in the Smith chart's Γ plane. Frequency follows distance along
 * the displayed segment. An interior value is an estimate, never a new sample. */
export function probeAt(lines: readonly Edge[], at: Complex, radius: number): TraceHit | null {
  let best = radius * radius;
  let hit: TraceHit | null = null;
  for (const edge of lines) {
    const { x, y, dx, dy, length2, start, end } = edge;
    const u = at.re - x,
      v = at.im - y;
    const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, (u * dx + v * dy) / length2));
    const d2 = (u - t * dx) ** 2 + (v - t * dy) ** 2;
    if (d2 > best || (hit && d2 >= best - 1e-18)) continue;
    best = d2;
    hit = {
      name: edge.name,
      gamma: { re: x + t * dx, im: y + t * dy },
      frequency: t === 1 ? end : start + t * (end - start),
      interpolated: start !== end && t > 0 && t < 1,
    };
  }
  return hit;
}
