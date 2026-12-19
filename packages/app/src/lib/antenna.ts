import {
  complex,
  withBoard,
  type PackageId,
  type Element,
  type OptimizeResult,
  type StockBandLimit,
  sweepPoints,
  zToGamma,
  type AntennaPoint,
  type AntennaCondition,
  type AntennaGoal,
  type AntennaStudy,
  type AntennaTrace,
} from '@smithonline/core';
import { fmtNum } from './format';
import { designBuild } from './designBuild';
import { effectiveElements } from './realize';
import { identify, tunedElements, type Design } from './design';

export const ANTENNA_COLORS = [
  '#008aae',
  '#d65b27',
  '#9963d9',
  '#1b9d70',
  '#e24d87',
  '#4078d9',
  '#ae8a18',
  '#897365',
];

export const percent = (v: number) => fmtNum(100 * v, 2) + '%';
export const metric = (p: AntennaPoint, goal: AntennaGoal) =>
  goal === 'vswr' ? fmtNum(p.vswr, 3) : percent(p.power);

export const EMPTY_STUDY: AntennaStudy = { goal: 'vswr', conditions: [] };

export function limitingPoint(trace: AntennaTrace, goal: AntennaGoal) {
  return goal === 'vswr' ? trace.worstMatch : trace.leastPower;
}

/** Synthetic series RLC loads with shifted resonances. No measured performance is implied. */
export function antennaDemo(d: Design): Design {
  const conditions: AntennaCondition[] = (
    [
      ['Bare board', 25, -10],
      ['Enclosure', 29, -6],
      ['Hand loaded', 21, -14],
    ] as const
  ).map(([name, r, x]) => {
    const w0 = 2 * Math.PI * 1e9;
    const l = 6e-9;
    const c = 1 / (w0 * (w0 * l - x));
    return {
      name,
      enabled: true,
      z0: 50,
      points: sweepPoints(950e6, 1050e6, 41).map((frequency) => {
        const w = 2 * Math.PI * frequency;
        return { frequency, gamma: zToGamma(complex(r, w * l - 1 / (w * c)), 50) };
      }),
    };
  });
  const antennas: AntennaStudy = { goal: 'vswr', conditions };
  if (d.elements.length) return { ...d, antennas };
  const elements = identify([
    { kind: 'L', orientation: 'series', value: 22e-9 },
    { kind: 'C', orientation: 'shunt', value: 2.24987654321e-12 },
    { kind: 'L', orientation: 'series', value: 2e-9 },
  ]).map((el, i) => (i === 1 ? { ...el, fixedForOptimization: true } : el));
  return { ...d, antennas, elements };
}

/** All topology names read from radio to antenna. The ladder array runs the other way. */
export const PCB_TOPOLOGIES = {
  LC: 'Series L, shunt C at antenna',
  CL: 'Shunt C at radio, series L',
  highLC: 'Series C, shunt L at antenna',
  highCL: 'Shunt L at radio, series C',
  pi: 'Pi · shunt C, series L, shunt C',
  tee: 'T · series L, shunt C, series L',
};
export type PcbTopology = keyof typeof PCB_TOPOLOGIES;
export function pcbLadder(
  d: Design,
  f: number,
  topology: PcbTopology,
  pkg: PackageId | 'ideal',
): Design {
  if (d.elements.length) return d;
  const w = 2 * Math.PI * f;
  const code = { LC: 'cL', CL: 'Lc', highLC: 'lC', highCL: 'Cl', pi: 'cLc', tee: 'LcL' }[topology];
  const elements = identify(
    [...code].map((ch): Element => {
      const orientation = ch === ch.toUpperCase() ? 'series' : 'shunt';
      const pack = pkg === 'ideal' ? {} : { package: pkg };
      return ch.toUpperCase() === 'L'
        ? { kind: 'L', orientation, value: d.z0 / (2 * w), ...pack }
        : { kind: 'C', orientation, value: 1 / (2 * d.z0 * w), ...pack };
    }),
  );
  return { ...d, elements };
}

export function antennaNetwork(d: Design) {
  const { table, board } = designBuild(d);
  return withBoard(effectiveElements(d), table, board, { frequency: d.frequency, z0: d.z0 });
}

/** A single board for all charts, even when the limiting case differs by band. */
export function stockCase(elements: Design['elements'], limit: StockBandLimit) {
  const parts = elements.slice();
  for (const { index, value } of limit.values) {
    const el = parts[index];
    if (!el || (el.kind !== 'C' && el.kind !== 'L') || !(value > 0 && Number.isFinite(value)))
      throw new Error('Invalid tolerance case.');
    parts[index] = { ...el, value };
  }
  return parts;
}

export function applyStock(d: Design, raw: OptimizeResult) {
  const elements = tunedElements(d, raw);
  return elements.map((el, i) => {
    const candidate = raw.elements[i];
    if (!raw.indices.includes(i) || el.fixedForOptimization) return d.elements[i]!;
    if (candidate?.kind !== 'part') return el;
    return {
      kind: 'part' as const,
      orientation: candidate.orientation,
      part: candidate.part,
      id: el.id,
      color: el.color,
      ...(el.note ? { note: el.note } : {}),
    };
  });
}

export const EXAMPLE_L = '1 1.2 1.5 1.8 2 2.2 2.4 2.7 3.3 3.9 4.7 5.6 6.8 8.2 10';
export const EXAMPLE_C = '0.3 0.4 0.5 0.6 0.7 0.8 0.9 1 1.2 1.5 1.8 2.2 2.7 3.3';
