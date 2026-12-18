import {
  complex,
  sweepPoints,
  zToGamma,
  type AntennaPoint,
  type AntennaCondition,
  type AntennaGoal,
  type AntennaStudy,
  type AntennaTrace,
} from '@smithonline/core';
import { fmtNum } from './format';
import { identify, type Design } from './design';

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

export function addAntennaPair(d: Design, frequency: number): Design {
  const w = 2 * Math.PI * frequency;
  return {
    ...d,
    elements: identify([
      { kind: 'L', orientation: 'series', value: d.z0 / w },
      { kind: 'C', orientation: 'shunt', value: 1 / (d.z0 * w) },
    ]),
  };
}
