import { expect, it } from 'vitest';
import {
  checkAntennaMeasurements,
  measuredBuildBand,
  measuredBuildPeaks,
  sharedPartOptions,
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

// The reactance after changing a series L depends only on the increment.
// At the upper band edge the measured excess is +jω·2 nH.
const series: BenchRequest = {
  ...req,
  build: scan('series', 50, (f) => complex(50, 2 * Math.PI * f * 2e-9)),
  network: [{ kind: 'L', orientation: 'series', value: 4e-9 }],
  stock: { kind: 'values', L: [2e-9], C: [] },
  indices: [0],
};
const tol = { index: 0, unit: 'nH' as const, fitted: 1, replacement: 1 };

it('counts ties at equal reactance magnitude and screens them out of the checked ranking', () => {
  const out = suggestAntennaSwaps({ ...series, build: { ...series.build, tolerances: [tol] } });
  expect(out.one!.vswr).toBeCloseTo(1, 6);
  expect(out.one!.spread).toMatchObject({ cases: 9, improved: 7, tied: 2 });
  expect(out.one!.spread!.high).toBeCloseTo(out.before.vswr, 10);
  expect(out.checked).toEqual({});
});

it.each(['power', 'vswr'] as const)(
  'bounds %s with independent old and new values and the same held part',
  (goal) => {
    const extra = {
      kind: 'L',
      orientation: 'series',
      value: 5e-9,
      fixedForOptimization: true,
    } as const;
    const out = suggestAntennaSwaps({
      ...series,
      goal,
      indices: [0, 1],
      network: [...series.network, extra],
      build: {
        ...series.build,
        tolerances: [
          { ...tol, fitted: 1.5, replacement: 1.5 },
          { ...tol, index: 1, unit: '%', fitted: 10, replacement: 20 },
        ],
      },
    });
    const spread = out.one!.spread!;
    expect(out.tested).toBe(1);
    expect(spread).toMatchObject({ cases: 27, improved: 21, tied: 0 });
    const x = 2 * Math.PI * band.stop * 3e-9;
    const reflection = x / Math.hypot(100, x);
    const worst = goal === 'vswr' ? (1 + reflection) / (1 - reflection) : 1 - reflection ** 2;
    expect(goal === 'vswr' ? spread.high : spread.low).toBeCloseTo(worst, 10);
    expect(spread.margin).toBeCloseTo(
      goal === 'vswr' ? out.before.vswr - worst : worst - out.before.power,
      10,
    );
    expect(out.checked).toEqual({});
  },
);

it('can prefer a smaller nominal improvement while preserving both plotted choices', () => {
  const out = suggestAntennaSwaps({
    ...series,
    network: [...series.network, { kind: 'L', orientation: 'series', value: 3e-9 }],
    indices: [0, 1],
    build: { ...series.build, tolerances: [tol] },
  });
  expect(out.one!.changes[0]!.index).toBe(0);
  expect(out.checked!.one!.changes[0]!.index).toBe(1);
  expect(out.checked!.one!.spread).toMatchObject({ cases: 3, improved: 3 });
  expect(out.checked!.one!.traces).toHaveLength(1);
  expect(out.one!.traces).toHaveLength(1);
});

it('checks every combination of two independent percentage changes on both bands', () => {
  const out = suggestAntennaSwaps({
    ...req,
    bands: [
      { start: band.start, stop: 970e6 },
      { start: 1020e6, stop: band.stop },
    ],
    build: { ...req.build, tolerances: [0, 1].map((index) => ({ ...tol, index, unit: '%' })) },
  });
  expect(out.checked!.two!.spread).toMatchObject({ cases: 81, improved: 81 });
  expect(out.checked!.two!.traces).toHaveLength(2);
});

it('rejects invalid limits, invalid replacement corners and excessive expansion', () => {
  for (const rows of [
    [tol, tol],
    [{ ...tol, unit: 'pF' as const }],
    [{ ...tol, index: 2 }],
    [{ ...tol, replacement: NaN }],
    [{ ...tol, fitted: 4 }],
    [{ ...tol, fitted: -1 }],
  ]) {
    expect(() =>
      suggestAntennaSwaps({ ...series, build: { ...series.build, tolerances: rows } }),
    ).toThrow(/tolerance/i);
  }
  expect(() =>
    suggestAntennaSwaps({
      ...series,
      build: { ...series.build, tolerances: [{ ...tol, replacement: 2 }] },
    }),
  ).toThrow(/physically valid/);
  const network = Array.from({ length: 12 }, () => series.network[0]!);
  expect(() =>
    suggestAntennaSwaps({
      ...series,
      network,
      build: { ...series.build, tolerances: network.map((_, index) => ({ ...tol, index })) },
    }),
  ).toThrow(/Too many cases/);
});

it('pairs each lossy case with its own delivered power and refuses a non-passive corner', () => {
  const network: Element[] = [{ kind: 'L', orientation: 'series', value: 4e-9, q: 10 }];
  const args = {
    ...series,
    network,
    build: { ...series.build, tolerances: [{ ...tol, replacement: 0 }] },
  };
  const out = suggestAntennaSwaps({ ...args, goal: 'power' });
  // At the band edge the old ESR is ωL/Q. Current flows through the
  // recovered resistance and the new ESR in series.
  const w = 2 * Math.PI * band.stop * 1e-9;
  const gains = [3, 4, 5].map((l) => {
    const r = 50 - (w * l) / 10;
    const oldPower = (200 * r) / (100 ** 2 + (w * 2) ** 2);
    const newPower = (200 * r) / ((50 + r + (w * 2) / 10) ** 2 + (w * (4 - l)) ** 2);
    return newPower - oldPower;
  });
  expect(out.one!.spread!.margin).toBeCloseTo(Math.min(...gains), 10);
  // The nominal 4 nH and low 3 nH cases still leave a positive resistance.
  const build = { ...args.build, ...scan('low resistance', 50, () => complex(3, 0)) };
  expect(() => suggestAntennaSwaps({ ...args, build })).toThrow(/non-passive/);
});

const bareCheck = {
  reference: scan('bare', 75, () => complex(50), false),
  referenceNetwork: [],
  build: scan('current', 50, () => complex(50)),
  network: [],
  bands: [band],
};

it('keeps a matched 50 ohm load at zero error across different file references', () => {
  const a = checkAntennaMeasurements(bareCheck);
  expect(a.cases).toBe(1);
  expect(a.nominal.peak).toBeLessThan(1e-14);
  expect(a.magnitudeFloor).toBeLessThan(1e-14);
  expect(a.frequencies).toHaveLength(401);
});

it('separates phase disagreement from the residual that a matched port delay cannot fix', () => {
  const args = { ...bareCheck, build: scan('current', 50, () => complex(25)) };
  const phase = checkAntennaMeasurements({
    ...args,
    reference: scan('bare', 75, () => complex(100), false),
  });
  expect(phase.best.peak).toBeCloseTo(2 / 3, 13);
  expect(phase.magnitudeFloor).toBeCloseTo(0, 13);
  const both = checkAntennaMeasurements({
    ...args,
    reference: scan('bare', 75, () => complex(150), false),
  });
  expect(both.nominal.peak).toBeCloseTo(5 / 6, 13);
  expect(both.magnitudeFloor).toBeCloseTo(1 / 6, 13);
});

it('includes off-grid reference and measured peaks in the same complex comparison', () => {
  const f = 992345678;
  const spike = (name: string, built: boolean) => {
    const a = scan(name, 50, () => complex(50), built);
    return {
      ...a,
      points: [a.points[0]!, { frequency: f, gamma: complex(0.1, -0.3) }, a.points.at(-1)!],
    };
  };
  for (const args of [{ build: spike('current', true) }, { reference: spike('bare', false) }]) {
    const out = checkAntennaMeasurements({ ...bareCheck, ...args });
    expect(out.nominal.frequency).toBe(f);
    expect(out.best.peak).toBeCloseTo(Math.sqrt(0.1), 13);
  }
});

it('recovers an earlier fitted board and varies each installed part independently of replacement stock', () => {
  const board = (name: string, n: number, z0: number) => ({
    ...scan(name, z0, (f) => complex(50, 2 * Math.PI * f * n * 1e-9)),
    tolerances: [{ ...tol, replacement: 25 }],
  });
  const out = checkAntennaMeasurements({
    ...bareCheck,
    reference: board('prior', 2, 75),
    referenceNetwork: [{ kind: 'L', orientation: 'series', value: 3e-9 }],
    build: board('current', 5, 50),
    network: series.network,
  });
  expect(out.cases).toBe(9);
  expect(out.nominal.peak).toBeGreaterThan(0.1);
  expect(out.best.peak).toBeLessThan(1e-6);
  expect(out.best.referenceValues[0]!.value * 1e9).toBeCloseTo(2, 10);
  expect(out.best.buildValues[0]!.value * 1e9).toBeCloseTo(5, 10);
});

it('uses one fixed part across bands even when the separate bands each have a perfect fit', () => {
  const bands = [
    { start: band.start, stop: 970e6 },
    { start: 1020e6, stop: band.stop },
  ];
  const input = {
    ...bareCheck,
    network: series.network,
    bands,
    build: {
      ...scan('current', 50, (f) => complex(50, 2 * Math.PI * f * (f < 1e9 ? 3 : 5) * 1e-9)),
      tolerances: [tol],
    },
  };
  const out = checkAntennaMeasurements(input);
  expect(out.best.peak).toBeGreaterThan(0.05);
  expect(out.best.buildValues[0]!.value).toBe(4e-9);
  for (const b of bands)
    expect(checkAntennaMeasurements({ ...input, bands: [b] }).best.peak).toBeLessThan(1e-6);
});

it('refuses the same scan, double application, unsafe inversion and excessive combinations', () => {
  expect(() => checkAntennaMeasurements({ ...bareCheck, reference: bareCheck.build })).toThrow(
    /different/,
  );
  expect(() =>
    checkAntennaMeasurements({ ...bareCheck, referenceNetwork: series.network }),
  ).toThrow(/bare/);
  expect(() =>
    checkAntennaMeasurements({
      ...bareCheck,
      reference: { ...bareCheck.reference, built: true },
      referenceNetwork: [{ kind: 'R', orientation: 'series', value: 60 }],
    }),
  ).toThrow(/non-passive/);
  const network = Array.from({ length: 10 }, () => series.network[0]!);
  expect(() =>
    checkAntennaMeasurements({
      ...bareCheck,
      network,
      build: { ...bareCheck.build, tolerances: network.map((_, index) => ({ ...tol, index })) },
    }),
  ).toThrow(/Too many/);
});

it('compares two measured peaks at their own frequencies in one real VNA reference', () => {
  const a = scan('reference', 75, () => complex(50));
  const b = scan('selected', 50, () => complex(50));
  const f = 957123456;
  const reference = {
    ...a,
    points: [a.points[0]!, { frequency: f, gamma: zToGamma(complex(150), 75) }, a.points.at(-1)!],
  };
  const current = {
    ...b,
    points: [
      b.points[0]!,
      { frequency: 1001234567, gamma: zToGamma(complex(25), 50) },
      b.points.at(-1)!,
    ],
  };
  const [pair] = measuredBuildPeaks(reference, current, [band]);
  expect(pair!.reference.frequency).toBe(f);
  expect(pair!.reference.vswr).toBeCloseTo(3, 11);
  expect(pair!.build.frequency).toBe(1001234567);
  expect(pair!.build.vswr).toBeCloseTo(2, 11);
  expect(measuredBuildPeaks(a, b, [band])[0]!.reference.vswr).toBeCloseTo(1, 11);
  expect(() => measuredBuildPeaks({ ...a, built: false }, b, [band])).toThrow(/populated/);
  expect(() => measuredBuildPeaks(a, b, [{ ...band, stop: 2e9 }])).toThrow();
});

const seriesScan = (name: string, n: number) => ({
  ...scan(name, 50, (f) => complex(50, 2 * Math.PI * f * n * 1e-9)),
  tolerances: [tol],
});
const sameInductor = {
  build: seriesScan('selected', 6),
  reference: seriesScan('prior', 4),
  network: series.network,
  referenceNetwork: series.network,
  bands: [band],
};

it('cannot explain a changed load by changing a part that stayed soldered in', () => {
  // An independent fit can explain the extra +jω·2 nH with 3 nH and 5 nH.
  // Reusing the same inductor cancels the de-embedding exactly at each f.
  const free = checkAntennaMeasurements(sameInductor);
  expect(free.cases).toBe(9);
  expect(free.best.peak).toBeLessThan(1e-6);
  const linked = checkAntennaMeasurements({ ...sameInductor, sharedIndices: [0] });
  expect(linked.cases).toBe(3);
  expect(linked.best.referenceValues).toEqual(linked.best.buildValues);
  const w = 2 * Math.PI * band.stop * 1e-9;
  const expected = (100 * 2 * w) / (Math.hypot(100, 6 * w) * Math.hypot(100, 4 * w));
  expect(linked.best.peak).toBeCloseTo(expected, 11);
  expect(linked.best.peak).toBeCloseTo(free.nominal.peak, 11);
  expect(linked.magnitudeFloor).toBeGreaterThan(0.1);
});

it('shares a single known fitted limit in either direction and recognizes equivalent units', () => {
  const alt = {
    ...sameInductor.reference,
    tolerances: [{ ...tol, unit: '%' as const, fitted: 25 }],
  };
  for (const args of [
    { reference: alt },
    { reference: { ...alt, tolerances: [] } },
    { build: { ...sameInductor.build, tolerances: [] } },
  ]) {
    const a = { ...sameInductor, ...args, sharedIndices: [0] };
    expect(sharedPartOptions(a)).toMatchObject([{ index: 0, conflict: false }]);
    const out = checkAntennaMeasurements(a);
    expect(out.cases).toBe(3);
    expect(out.best.peak).toBeGreaterThan(0.1);
    expect(out.best.referenceValues).toHaveLength(1);
    expect(out.best.referenceValues).toEqual(out.best.buildValues);
  }
});

it('links one shunt C across scans while the changed series L remains independent', () => {
  const limits = [
    { ...tol, unit: 'pF' as const, fitted: 0.1 },
    { ...tol, index: 1, fitted: 0.3 },
  ];
  const a = {
    build: { ...req.build, tolerances: limits },
    reference: { ...scan('earlier', 50, (f) => input(f, 1e-12, 3e-9)), tolerances: limits },
    network: req.network,
    referenceNetwork: lc(1e-12, 3e-9),
    bands: req.bands,
  };
  expect(sharedPartOptions(a).map((o) => o.index)).toEqual([0]);
  const out = checkAntennaMeasurements({ ...a, sharedIndices: [0] });
  expect(out.cases).toBe(27);
  expect(out.best.peak).toBeLessThan(1e-6);
  expect(out.best.buildValues[0]).toEqual(out.best.referenceValues[0]);
});

it('rejects invalid links and conflicting tolerances instead of silently dropping constraints', () => {
  const bad = { ...sameInductor.reference, tolerances: [{ ...tol, fitted: 0.5 }] };
  const linked = { ...sameInductor, sharedIndices: [0] };
  expect(sharedPartOptions({ ...linked, reference: bad })[0]!.conflict).toBe(true);
  const el = { kind: 'L', orientation: 'series', value: 4e-9 } as const;
  for (const args of [
    { ...linked, reference: bad },
    { ...linked, sharedIndices: [0, 0] },
    { ...linked, sharedIndices: [1] },
    { ...linked, network: [{ ...el, orientation: 'shunt' as const }] },
    { ...linked, network: [{ ...el, value: 5e-9 }] },
    { ...linked, network: [{ ...el, q: 40 }] },
    { ...linked, network: [{ ...el, parasitics: { esr: 0.3 } }] },
    { ...linked, network: [{ ...el, package: '0402' as const }] },
  ])
    expect(() => checkAntennaMeasurements(args)).toThrow(/shared part/);
});

it('overlays only enabled radio ports on a common grid and preserves deep and perfect nulls', () => {
  const matched = scan('matched', 50, () => complex(50));
  const offGrid = 987654321;
  const irregular = {
    ...matched,
    name: 'irregular',
    points: [
      matched.points[0]!,
      { frequency: offGrid, gamma: complex(-0.5) },
      matched.points.at(-1)!,
    ],
  };
  const deep = {
    ...matched,
    name: 'deep',
    points: matched.points.map((p) => ({ ...p, gamma: complex(1e-19) })),
  };
  const { frequencies, traces } = measuredBuildBand(
    [{ ...matched, built: false }, matched, { ...irregular, enabled: false }, irregular, deep],
    band,
    50,
  );
  expect(traces).toHaveLength(3);
  expect(frequencies[0]).toBe(band.start);
  expect(frequencies.at(-1)).toBe(band.stop);
  const i = frequencies.indexOf(offGrid);
  expect(i).toBeGreaterThan(0);
  expect(traces[0]!.magnitudes.every((x) => x === 0)).toBe(true);
  expect(traces[0]!.vswr).toBe(1);
  expect(traces[0]!.frequency).toBe(band.start);
  expect(traces[1]!.magnitudes[i]).toBe(0.5);
  expect(traces[1]!.vswr).toBe(3);
  expect(traces[1]!.frequency).toBe(offGrid);
  expect(traces[2]!.magnitudes[i]).toBe(1e-19);
  expect(() => measuredBuildBand([matched], band, 0)).toThrow(/reference/);
});

it('interpolates complex waves at 75 ohms before comparing them in a 50 ohm history', () => {
  const matched = scan('radio', 50, () => complex(50));
  const rotated = {
    ...matched,
    name: 'rotated',
    z0: 75,
    points: [
      { frequency: band.start, gamma: complex(0, -0.5) },
      { frequency: band.stop, gamma: complex(0, 0.5) },
    ],
  };
  const { frequencies, traces } = measuredBuildBand([matched, rotated], band, 50);
  // The two waves cancel in the 75 ohm file. At band centre Zin = 75 ohms.
  expect(traces[1]!.magnitudes[frequencies.indexOf(1e9)]).toBeCloseTo(0.2, 14);
  // Endpoints are 45 ± j60 ohms.
  expect(traces[1]!.magnitudes[0]).toBeCloseTo(Math.hypot(5, 60) / Math.hypot(95, 60), 14);
  const direct = measuredBuildPeaks(rotated, matched, [band])[0]!;
  expect(traces[1]!.vswr).toBeCloseTo(direct.reference.vswr, 13);
  expect(traces[1]!.frequency).toBe(direct.reference.frequency);
});

it('never extrapolates, bridges an invalid row, or drops a valid second band from the history', () => {
  const full = scan('full', 50, () => complex(25));
  const suspect = {
    ...full,
    name: 'suspect',
    raw: true,
    points: full.points.map((p, i) => (i === 100 ? { ...p, gamma: complex(1.01) } : p)),
  };
  const lower = { ...full, name: 'lower', points: full.points.slice(0, 90) };
  const scans = [full, suspect, lower];
  const all = measuredBuildBand(scans, band, 50);
  expect(all.traces[0]!.vswr).toBeCloseTo(2, 12);
  expect(all.traces.slice(1)).toEqual([null, null]);
  expect(measuredBuildBand(scans, { ...band, stop: 980e6 }, 50).traces.every(Boolean)).toBe(true);
  expect(measuredBuildBand(scans, { ...band, start: 1000.1e6 }, 50).traces[1]).toBeNull();
  const high = measuredBuildBand(scans, { ...band, start: 1000.5e6 }, 50);
  expect(high.traces[1]!.vswr).toBeCloseTo(2, 12);
  expect(high.traces[2]).toBeNull();
});
