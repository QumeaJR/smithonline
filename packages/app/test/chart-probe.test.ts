import { complex, evaluateLadder, gammaToZ, sweepFrequency } from '@smithonline/core';
import { expect, it } from 'vitest';
import { probeAt, probeLines } from '../src/chart/traceProbe';

const ladder = { load: complex(50), z0: 50, frequency: 1e9, elements: [] };
const base = {
  z0: 50,
  result: evaluateLadder(ladder),
  sweep: null,
  sweepKind: 'frequency' as const,
  realized: null,
  realizedSweep: null,
};
const z = (x: number, y = 0) => gammaToZ(complex(x, y), 50);
const measured = {
  name: 'Board',
  color: '#123',
  inputs: [z(-0.5, 0.1), z(0.5, 0.1)],
  frequencies: [900e6, 1.3e9],
  worst: z(0.5, 0.1),
  measured: true,
};

it('projects in chart coordinates and interpolates the local frequency, including descending sweeps', () => {
  const lines = probeLines({ ...base, antennaTraces: [measured] });
  const at = probeAt(lines, complex(-0.25, 0.102), 0.01)!;
  expect(at.interpolated).toBe(true);
  expect(at.frequency).toBeCloseTo(1e9, 3);
  expect(at.gamma.re).toBeCloseTo(-0.25, 12);
  expect(at.gamma.im).toBeCloseTo(0.1, 12);
  expect(probeAt(lines, complex(-0.25, 0.102), 0.001)).toBeNull();
  expect(probeAt(lines, complex(0.501, 0.1), 0.01)).toMatchObject({
    frequency: 1.3e9,
    interpolated: false,
  });
  const rev = probeLines({
    ...base,
    antennaTraces: [{ ...measured, frequencies: [1.3e9, 900e6] }],
  });
  expect(probeAt(rev, complex(-0.25, 0.101), 0.01)?.frequency).toBeCloseTo(1.2e9, 3);
});
it('never connects separate bands, missing data, or isolated point markers', () => {
  const left = { ...measured, inputs: [z(-0.8), z(-0.3)] };
  const right = { ...measured, inputs: [z(0.3), z(0.8)] };
  const gap = { ...measured, inputs: [z(-0.3), complex(NaN, NaN), z(0.3)], frequencies: [1, 2, 3] };
  for (const traces of [[left, right], [gap]])
    expect(probeAt(probeLines({ ...base, antennaTraces: traces }), complex(0), 0.01)).toBeNull();
  const sweep = sweepFrequency(ladder, [1e9, 1.2e9]).map((p, i) => ({ ...p, zin: z(i - 0.5) }));
  const points = probeLines({ ...base, sweep, sweepKind: 'datapoints' });
  expect(probeAt(points, complex(0), 0.01)).toBeNull();
  expect(probeAt(points, complex(0.5), 0.01)).toMatchObject({
    frequency: 1.2e9,
    interpolated: false,
  });
  expect(probeAt(probeLines({ ...base, sweep }), complex(0), 0.01)?.frequency).toBeCloseTo(
    1.1e9,
    4,
  );
});
it('keeps single-frequency component arcs distinct from sweep traces', () => {
  const result = { ...base.result, arcs: [[z(-0.5), z(0.5)]] };
  const lines = probeLines({ ...base, result, antennaTraces: [measured] });
  expect(probeAt(lines, complex(0), 0.01)).toMatchObject({
    name: 'Part 1',
    frequency: 1e9,
    interpolated: false,
  });
  expect(probeAt(lines, complex(0.1, 0.1), 0.01)?.name).toBe('Board');
});
