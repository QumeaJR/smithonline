import { expect, it } from 'vitest';
import {
  checkAntennaSwap,
  compareAntennaBuild,
  complex,
  recoverAntennaAt,
  suggestAntennaSwaps,
  SYNTHETIC_PARTS,
  syntheticPart,
  withoutData,
  zToGamma,
  type AntennaCondition,
  type BenchRequest,
  type Element,
} from '../src/index.js';

const band = { start: 950e6, stop: 1050e6 };
function scan(
  name: string,
  z0: number,
  signal: (frequency: number) => ReturnType<typeof complex>,
  built = true,
): AntennaCondition {
  const points = Array.from({ length: 201 }, (_, i) => {
    const frequency = band.start + 5e5 * i;
    return { frequency, gamma: zToGamma(signal(frequency), z0) };
  });
  return { name, z0, points, enabled: true, built };
}

it('compares matched boards in the source reference even for a different file reference', () => {
  for (const [r, x] of [
    [50, 0],
    [43, 12],
  ] as const) {
    const signal = () => complex(r, -x);
    const a = compareAntennaBuild(
      scan('antenna', 50, signal, false),
      scan('radio', 75, signal),
      [],
      band,
      r,
      x,
    );
    expect(a.measured).toBeCloseTo(1, 12);
    expect(a.predicted).toBeCloseTo(1, 12);
    expect(a.maxError).toBeLessThan(1e-14);
  }
});

it('retains off-grid peaks and detects phase error at identical VSWR', () => {
  const f = 987654321;
  const board = scan('board', 50, () => complex(50));
  const test = {
    ...board,
    points: [board.points[0]!, { frequency: f, gamma: complex(-0.3) }, board.points.at(-1)!],
  };
  const load = scan('load', 50, () => complex((50 * 1.3) / 0.7), false);
  const a = compareAntennaBuild(load, test, [], band, 50);
  expect(a.measured).toBeCloseTo(1.3 / 0.7, 12);
  expect(a.atMeasuredPeak).toBeCloseTo(a.measured, 12);
  expect(a.frequency).toBe(f);
  expect(a.errorFrequency).toBe(f);
  expect(a.maxError).toBeCloseTo(0.6, 12);
});

// Independent nodal equations for a load that matches exactly with 2 pF and 2 nH.
function reciprocal(z: ReturnType<typeof complex>) {
  const den = z.re ** 2 + z.im ** 2;
  return complex(z.re / den, -z.im / den);
}
function loadAt(f: number) {
  const w = 2 * Math.PI * f;
  const y = reciprocal(complex(50, -w * 2e-9));
  return reciprocal(complex(y.re, y.im - w * 2e-12));
}
function input(f: number, c: number, l: number) {
  const w = 2 * Math.PI * f;
  const y = reciprocal(loadAt(f));
  const z = reciprocal(complex(y.re, y.im + w * c));
  return complex(z.re, z.im + w * l);
}
const lc = (c: number, l: number): Element[] => [
  { kind: 'C', orientation: 'shunt', value: c },
  { kind: 'L', orientation: 'series', value: l },
];
const req: BenchRequest = {
  build: scan('test', 75, (f) => input(f, 1e-12, 4e-9)),
  network: lc(1e-12, 4e-9),
  bands: [band],
  z0: 50,
  sourceX: 0,
  goal: 'vswr',
  marker: 1e9,
  indices: [0, 1],
  stock: { kind: 'values', C: [1e-12, 2e-12], L: [2e-9, 4e-9] },
};

it('inverts the populated LC in its physical order, without the source reactance', () => {
  for (const f of [950e6, 1e9, 1050e6]) {
    const { z } = recoverAntennaAt(req.network, input(f, 1e-12, 4e-9), f, 75);
    expect(z.re).toBeCloseTo(loadAt(f).re, 11);
    expect(z.im).toBeCloseTo(loadAt(f).im, 11);
  }
  const result = suggestAntennaSwaps({ ...req, sourceX: 11 });
  expect(result.load.im).toBeCloseTo(loadAt(1e9).im, 11);
});

it.each(['vswr', 'power'] as const)('compares singles and pairs over all bands for %s', (goal) => {
  const bands = [
    { start: band.start, stop: 970e6 },
    { start: 1020e6, stop: band.stop },
  ];
  const result = suggestAntennaSwaps({ ...req, goal, bands });
  expect(result.tested).toBe(3);
  expect(result.marker).toBe(band.start);
  expect(result.one!.vswr).toBeLessThan(result.before.vswr);
  expect(result.two!.vswr).toBeLessThan(result.one!.vswr);
  expect(result.two!.vswr).toBeCloseTo(1, 5);
  expect(result.two!.power).toBeCloseTo(1, 10);
  expect(result.two!.traces).toHaveLength(2);
  expect(result.two!.traces[1]!.points.at(-1)?.frequency).toBe(band.stop);
  const expected = Math.max(
    ...bands
      .flatMap((b) => [b.start, b.stop])
      .map((f) => {
        const z = input(f, 1e-12, 4e-9);
        const g = Math.hypot(z.re - 50, z.im) / Math.hypot(z.re + 50, z.im);
        return (1 + g) / (1 - g);
      }),
  );
  expect(result.before.vswr).toBeCloseTo(expected, 8);
});

it('honours fixed slots, never suggests a neutral or inferior swap and bounds pair search', () => {
  const held = suggestAntennaSwaps({
    ...req,
    network: req.network.map((el, i) => ({ ...el, fixedForOptimization: i === 0 })),
  });
  expect(held.tested).toBe(1);
  expect(held.one?.changes[0]?.index).toBe(1);
  expect(held.two).toBeUndefined();
  const done = suggestAntennaSwaps({
    ...req,
    network: lc(2e-12, 2e-9),
    build: scan('matched', 50, () => complex(50)),
  });
  expect(done.one).toBeUndefined();
  expect(done.two).toBeUndefined();
  const values = Array.from({ length: 160 }, (_, i) => (i + 1) * 0.1);
  const bounded = suggestAntennaSwaps({
    ...req,
    stock: { kind: 'values', C: values.map((n) => n * 1e-12), L: values.map((n) => n * 1e-9) },
  });
  expect(bounded.pairsSkipped).toBe(true);
  expect(bounded.tested).toBe(318);
});

it('checks another board independently, including contradictory data', () => {
  const choice = suggestAntennaSwaps(req).two!;
  const matched = scan('another', 50, () => complex(50));
  const check = checkAntennaSwap(req, matched, lc(2e-12, 2e-9), choice);
  expect(check.discrepancy).toBeLessThan(1e-6);
  expect(check.swap.vswr).toBeCloseTo(1, 10);
  const wrong = checkAntennaSwap(
    req,
    scan('different', 50, () => complex(10)),
    lc(2e-12, 2e-9),
    choice,
  );
  expect(wrong.discrepancy).toBeGreaterThan(0.4);
  expect(wrong.swap.vswr).toBeCloseTo(5, 10);
});

it('refuses missing coverage, invalid or bare scans and unsafe removal', () => {
  expect(() => suggestAntennaSwaps({ ...req, bands: [{ ...band, stop: 1.2e9 }] })).toThrow();
  expect(() => suggestAntennaSwaps({ ...req, build: { ...req.build, built: false } })).toThrow(
    /populated/,
  );
  expect(() =>
    suggestAntennaSwaps({ ...req, build: scan('bad', 50, () => complex(-1)) }),
  ).toThrow();
  expect(() =>
    recoverAntennaAt([{ kind: 'R', orientation: 'series', value: 60 }], complex(50), 1e9, 50),
  ).toThrow(/non-passive/);
  const pad: Element[] = [
    { kind: 'R', orientation: 'series', value: 49 },
    { kind: 'R', orientation: 'shunt', value: 1 },
    { kind: 'R', orientation: 'series', value: 49 },
  ];
  expect(() => recoverAntennaAt(pad, complex(50), 1e9, 50)).toThrow(/Unstable/);
});

it('uses measured library alternatives and excludes duplicates, approximations and short sweeps', () => {
  const [small, large] = SYNTHETIC_PARTS.map(syntheticPart).filter((p) => p.type === 'L');
  const board: Element[] = [{ kind: 'part', orientation: 'series', part: large! }];
  const result = suggestAntennaSwaps({
    ...req,
    network: board,
    indices: [0],
    build: scan('series', 50, (f) => complex(50, 2 * Math.PI * f * 2.5e-9)),
    stock: {
      kind: 'library',
      parts: [
        small!,
        withoutData(small!),
        { ...small!, range: [1e9, 3e9] },
        large!,
        { ...large!, partNumber: large!.partNumber.toLowerCase() },
      ],
    },
  });
  expect(result.tested).toBe(1);
  expect(result.one?.changes[0]?.replacement).toMatchObject({
    kind: 'part',
    part: { partNumber: small!.partNumber },
  });
});
