import { describe, expect, it } from 'vitest';
import {
  antennaValues,
  searchAntennaStock,
  SYNTHETIC_PARTS,
  syntheticPart,
  withoutData,
  WIFI_24,
  antennaBands,
  antennaCost,
  antennaGrid,
  antennaOverlap,
  antennaZAt,
  assessAntennas,
  complex,
  MAX_ANTENNAS,
  MAX_ANTENNA_POINTS,
  optimizeBand,
  OPTIMIZE_FAIL,
  rawAntenna,
  readAntenna,
  readRawAntenna,
  readTouchstone,
  suggestAntennaBands,
  validateAntenna,
  type AntennaCondition,
  type AntennaStudy,
  type Element,
  type StockTolerance,
} from '../src/index';

function flat(name: string, g: number, z0 = 50) {
  return readAntenna(name + '.s1p', `# MHz S RI R ${z0}\n900 ${g} 0\n1100 ${g} 0`);
}
const vswr = (...conditions: AntennaCondition[]): AntennaStudy => ({ conditions, goal: 'vswr' });
const low = flat('25 ohm', -1 / 3);
const high = flat('100 ohm', 1 / 3);

describe('antenna measurements', () => {
  it('converts each reference independently and recovers a 50 ohm match in RI, MA and DB', () => {
    const study = vswr(
      flat('matched', 0),
      flat('75 ohm reference', -0.2, 75),
      readAntenna('MA.S1P', '# GHz S MA R 150\n0.9 0.5 180\n1.1 0.5 180'),
      readAntenna(
        'DB.s1p',
        '# MHz S DB R 150\n900 -6.020599913279624 180\n1100 -6.020599913279624 180',
      ),
    );
    const { traces, cost } = assessAntennas([], 50, study);
    expect(cost).toBeLessThan(1e-14);
    expect(traces[0]!.worstMatch.returnLossDb).toBe(Infinity);
    for (const t of traces) {
      expect(t.worstMatch.input.re).toBeCloseTo(50, 11);
      expect(t.worstMatch.vswr).toBeCloseTo(1, 12);
      expect(t.leastPower.power).toBeCloseTo(1, 12);
    }
  });
  it('interpolates complex S11 before conversion to impedance and respects the system reference', () => {
    const c = readAntenna('shift.s1p', '# MHz S RI R 75\n900 -.3 .4\n1100 .3 -.4');
    const { traces } = assessAntennas([], 75, vswr(c));
    const p = traces[0]!.points.find((p) => p.frequency === 1e9)!;
    expect(p.input.re).toBeCloseTo(75, 12);
    expect(p.vswr).toBeCloseTo(1, 12);
    expect(traces[0]!.worstMatch.vswr).toBeCloseTo(3, 12);
    expect(traces[0]!.leastPower.power).toBeCloseTo(0.75, 12);
  });
  it('retains off-grid spikes, includes overlap edges and rechecks each local midpoint', () => {
    const c = readAntenna(
      'narrow.s1p',
      '# Hz S RI R 50\n960000000 0 0\n1000000002 0 0\n1000000004 .9 0\n1000000006 0 0\n1200000000 0 0',
    );
    const study = vswr(low, c);
    expect(antennaOverlap(study.conditions)).toEqual({ start: 960e6, stop: 1100e6 });
    const grid = antennaGrid(study);
    expect(grid[0]!.loads).toHaveLength(2);
    expect(grid.at(-1)!.frequency).toBe(1100e6);
    expect(grid.some((p) => p.frequency === 1000000003)).toBe(false);
    const { worst } = assessAntennas([], 50, study);
    expect(worst.worstMatch.frequency).toBe(1000000004);
    expect(worst.worstMatch.vswr).toBeCloseTo(19, 10);
    expect(worst.points.some((p) => p.frequency === 1000000003)).toBe(true);
    const cropped = { ...study, band: { start: 970e6, stop: 990e6 } };
    expect(assessAntennas([], 50, cropped).worst.name).toBe(low.name);
  });
  it('never holds endpoints outside the measured band or includes a disabled trace', () => {
    const outside = readAntenna('other.s1p', '# MHz S RI R 50\n1100 .95 0\n1200 .95 0');
    expect(() => antennaGrid(vswr(low, outside))).toThrow(/No common/);
    expect(() => antennaGrid(vswr())).toThrow(/at least one/);
    expect(() => antennaGrid({ ...vswr(low), band: { start: 899e6, stop: 1e9 } })).toThrow(
      /Extrapolation/,
    );
    const study = vswr({ ...outside, enabled: false }, low);
    expect(assessAntennas([], 50, study).traces.map((t) => t.name)).toEqual([low.name]);
  });
  it.each(['# MHz S RI R 0', '# MHz S RI R -50', '# MHz S RI R ! invalid', '# MHz Z RI R 50'])(
    'rejects invalid option %s',
    (line) => {
      const text = line + '\n900 .1 .2\n1100 .2 .3';
      expect(() => readAntenna('invalid.s1p', text)).toThrow();
      expect(() => rawAntenna('invalid.s1p', readTouchstone(text, 1))).toThrow();
    },
  );
  it.each(['0 0 0', '900 0 0', '901 0 0', '800 1 0', '800 .8 .8', '800 NaN 0'])(
    'refuses invalid samples at %s',
    (row) => {
      expect(() => readAntenna('invalid.s1p', '# MHz S RI\n' + row + '\n900 0 0')).toThrow();
    },
  );
  it('enforces size and format bounds without silently thinning data', () => {
    expect(() => readAntenna('other.s2p', '# MHz S RI')).toThrow(/one-port/);
    expect(() => antennaGrid(vswr(...Array.from({ length: MAX_ANTENNAS + 1 }, () => low)))).toThrow(
      /up to/,
    );
    const points = Array.from({ length: MAX_ANTENNA_POINTS + 1 }, (_, i) => ({
      frequency: i + 1,
      gamma: complex(0),
    }));
    expect(() => antennaGrid(vswr({ ...low, points }))).toThrow(/samples/);
  });
});

describe('raw measurements and suggested frequency bands', () => {
  const text = `# MHz S RI R 75
2000 1.1 0
2391 .4 0
2392 .3 0
2393 .4 0
2400 -.3 .4
2450 .3 -.4
2483 .7 -.4
2484 .3 -.4
3000 1 0`;
  const raw = readRawAntenna('wide.S1P', text);
  it('keeps the original reference and full trace available for inspection without clipping', () => {
    expect(raw).toEqual(rawAntenna('wide.S1P', readTouchstone(text, 1)));
    expect(raw.raw).toBe(true);
    expect(raw.points).toHaveLength(9);
    expect(raw.points[0]!.gamma.re).toBe(1.1);
    expect(antennaZAt(raw, 2000e6).re).toBeCloseTo(-1575, 10);
    expect(antennaZAt(raw, 2425e6)).toEqual(complex(75));
    expect(() => antennaZAt(raw, 3000e6 + 1)).toThrow(/Extrapolation/);
    expect(() => validateAntenna({ ...raw, raw: false })).toThrow(/passive/);
    expect(() => validateAntenna({ ...raw, points: [...raw.points].reverse() })).toThrow(
      /increasing/,
    );
    expect(() => antennaGrid(vswr(raw))).toThrow(/passive/);
  });
  it('suggests Wi-Fi without adding nearby ripple and validates interpolated edges', () => {
    expect(suggestAntennaBands(raw)).toEqual([WIFI_24]);
    const band = { ...vswr(raw), bands: [WIFI_24] };
    const cropped = vswr(readAntenna('wide.S1P', text, WIFI_24));
    expect(assessAntennas([], 50, band).cost).toBeCloseTo(assessAntennas([], 50, cropped).cost, 12);
    for (const point of ['2450 .3', '2484 .3']) {
      const c = readRawAntenna('bad.s1p', text.replace(point, point.slice(0, 5) + '1.01'));
      expect(suggestAntennaBands(c)).not.toContainEqual(WIFI_24);
      expect(() => antennaBands({ ...vswr(c), bands: [WIFI_24] })).toThrow(/passive/);
    }
  });
  it('distinguishes separate return-loss dips and avoids assigning a standard to a flat broadband trace', () => {
    const c = readRawAntenna(
      'multi.s1p',
      `# MHz S RI R 50
800 .95 0
900 .3 0
910 .2 0
920 .3 0
2400 .9 0
2450 .9 0
2484 .9 0
5200 .4 0
5300 .2 0
5400 .4 0
6000 .95 0`,
    );
    expect(suggestAntennaBands(c)).toEqual([
      { start: 900e6, stop: 920e6 },
      { start: 5200e6, stop: 5400e6 },
    ]);
    const flat = { ...c, points: c.points.map((p) => ({ ...p, gamma: complex(0.1) })) };
    expect(suggestAntennaBands(flat)).toEqual([{ start: 800e6, stop: 6000e6 }]);
    expect(
      suggestAntennaBands({ ...c, points: c.points.map((p) => ({ ...p, gamma: complex(1) })) }),
    ).toEqual([]);
  });
});

describe('disjoint operating bands', () => {
  const lower = { start: 900e6, stop: 901e6 };
  const upper = { start: 1900e6, stop: 1901e6 };
  const dual = readRawAntenna(
    'two.s1p',
    `# MHz S RI R 50
800 1 0
900 .2 0
900.1234 .6 0
901 .2 0
1400 1.2 0
1900 .3 0
1901 .3 0
2000 1 0`,
  );
  const study = { ...vswr(dual), band: { start: 1, stop: 2 }, bands: [upper, lower] };
  it('honors explicit bands over legacy settings, retaining native points and verifying each subgrid separately', () => {
    expect(antennaBands(study)).toEqual([lower, upper]);
    const grid = antennaGrid(study);
    const verified = antennaGrid(study, true);
    expect(grid).toHaveLength(2 * 201 + 1);
    expect(verified).toHaveLength(2 * 401 + 2);
    expect(verified.every((p) => p.frequency <= lower.stop || p.frequency >= upper.start)).toBe(
      true,
    );
    expect(antennaCost(grid, 50, 'vswr')([])).toBeCloseTo(0.6, 12);
    expect(antennaCost(grid, 50, 'power')([])).toBeCloseTo(0.36, 12);
    const report = assessAntennas([], 50, study);
    expect(report.worst.worstMatch.frequency).toBe(900.1234e6);
    expect(report.worst.worstMatch.vswr).toBeCloseTo(4, 12);
    expect(assessAntennas([], 50, { ...study, bands: [upper] }).cost).toBeCloseTo(0.3, 12);
  });
  it('rejects empty, excessive, touching, overlapping and invalid intervals', () => {
    for (const bands of [[], Array.from({ length: 7 }, () => lower)]) {
      expect(() => antennaBands({ ...study, bands })).toThrow(/1 to 6/);
    }
    for (const start of [900.4e6, 900.5e6]) {
      expect(() =>
        antennaBands({
          ...study,
          bands: [
            { ...lower, stop: 900.5e6 },
            { ...lower, start },
          ],
        }),
      ).toThrow(/overlapping/);
    }
    expect(() =>
      antennaGrid({ ...study, bands: [lower, { ...upper, start: upper.start - 1 }] }),
    ).toThrow(/passive/);
    expect(() => antennaGrid({ ...study, bands: [lower, { ...upper, stop: 2001e6 }] })).toThrow(
      /Extrapolation/,
    );
  });
  it.each(['vswr', 'power'] as const)(
    'searches discrete parts across both bands without scoring the gap for %s',
    (goal) => {
      // Lower band needs ~8.84 nH to cancel -j50 ohm. The same part would
      // badly detune the matched upper band, so both bands favor 2.7 nH.
      const c = readRawAntenna(
        'two.s1p',
        `# MHz S RI R 50
900 .2 -.4
901 .2 -.4
1400 1.2 0
1900 0 0
1901 0 0`,
      );
      const both = { conditions: [c], bands: [lower, upper], goal };
      const ladder = {
        frequency: 900e6,
        z0: 50,
        load: complex(50),
        elements: [{ kind: 'L', orientation: 'series', value: 1e-9 }] as Element[],
      };
      const stock = { kind: 'values' as const, L: [1e-9, 2.7e-9, 8.8e-9], C: [] };
      const single = searchAntennaStock(ladder, { ...both, bands: [lower] }, stock, [0]);
      expect(single.elements[0]).toMatchObject({ value: 8.8e-9 });
      const result = searchAntennaStock(ladder, both, stock, [0]);
      expect(result.elements[0]).toMatchObject({ value: 2.7e-9 });
      expect(result.after).toBeCloseTo(assessAntennas(result.elements, 50, both).cost, 12);
      expect(result.frequencies.every((f) => f <= lower.stop || f >= upper.start)).toBe(true);
    },
  );
});

describe('one ladder across all conditions', () => {
  it('distinguishes a perfect dissipative input match from maximum delivered power', () => {
    const study = vswr(low);
    const bare = assessAntennas([], 50, study).worst;
    expect(bare.worstMatch.vswr).toBeCloseTo(2, 12);
    expect(bare.worstMatch.returnLossDb).toBeCloseTo(20 * Math.log10(3), 12);
    expect(bare.leastPower.power).toBeCloseTo(8 / 9, 12);
    const r: Element[] = [{ kind: 'R', orientation: 'series', value: 25 }];
    const lossy = assessAntennas(r, 50, study).worst;
    expect(lossy.worstMatch.vswr).toBeCloseTo(1, 12);
    expect(lossy.leastPower.power).toBeCloseTo(0.5, 12);
    const loss = antennaCost(antennaGrid(study), 50, 'power');
    expect(loss(r)).toBeGreaterThan(loss([]));
    expect(loss([{ kind: 'R', orientation: 'series', value: -10 }])).toBe(OPTIMIZE_FAIL);
  });
  it.each(['vswr', 'power'] as const)(
    'finds the analytic minimax transformer for 25 and 100 Ω using %s',
    (goal) => {
      // max(50/(25n²),100n²/50) has its unique minimum at n=1.
      const study = { conditions: [low, high], goal };
      const initial: Element[] = [{ kind: 'transformer', n: 2 }];
      const cost = antennaCost(antennaGrid(study), 50, goal);
      const { elements } = optimizeBand(
        { z0: 50, frequency: 1e9, load: complex(500), elements: initial },
        [900e6, 1100e6],
        { cost, restarts: 1 },
      );
      const verified = assessAntennas(elements, 50, study);
      expect(verified.cost).toBeLessThan(cost(initial));
      expect(elements[0]).toMatchObject({ n: expect.closeTo(1, 5) });
      expect(Math.abs(verified.worst.worstMatch.vswr - 2)).toBeLessThan(1e-5);
      expect(
        assessAntennas([{ kind: 'transformer', n: 1 }], 50, study).worst.worstMatch.vswr,
      ).toBeCloseTo(2, 12);
      expect(verified.worst.leastPower.power).toBeCloseTo(8 / 9, 5);
    },
  );
});

describe('band-selective import, measured builds and radio impedance', () => {
  const file =
    '# MHz S RI R 50\n2000 1.12 0\n2400 .4 0\n2448 .6 .1\n2483 .4 .1\n2484 .2 .3\n3000 1.05 0';
  it('excludes bad outside points only by explicit selection, preserving the exact Wi-Fi upper edge', () => {
    expect(() => readAntenna('load.S1P', file)).toThrow(/passive/);
    const c = readAntenna('load.S1P', file, WIFI_24);
    expect(c.points.map((p) => p.frequency)).toEqual([2400e6, 2448e6, 2483e6, 2483.5e6]);
    expect(c.points.at(-1)!.gamma.re).toBeCloseTo(0.3, 13);
    expect(c.points.at(-1)!.gamma.im).toBeCloseTo(0.2, 13);
    for (const invalid of ['2448 .6', '2484 .2'])
      expect(() =>
        readAntenna('load.s1p', file.replace(invalid, invalid.slice(0, 5) + '1.01'), WIFI_24),
      ).toThrow(/passive/);
    expect(() => readAntenna('load.s1p', file.replace('2448', '2399'), WIFI_24)).toThrow(
      /ascending|increasing/,
    );
    expect(() => readAntenna('load.s1p', file, { start: 1e9, stop: 2.5e9 })).toThrow(/cover/);
  });
  it('excludes populated boards from the objective and intersection even when enabled', () => {
    const b = { ...readAntenna('pcb.s1p', file, WIFI_24), built: true };
    const study = vswr(b, low);
    expect(antennaOverlap(study.conditions)).toEqual({ start: 900e6, stop: 1100e6 });
    expect(assessAntennas([], 50, study).cost).toBeCloseTo(1 / 3, 12);
    expect(() => antennaGrid(vswr(b))).toThrow(/bare/);
  });
  it('matches the conjugate source and keeps the actual impedance on the chart', () => {
    // gamma = -1/5 - j2/5 represents 25 - j25 ohm at 50 ohm
    const c = readAntenna('c.s1p', '# MHz S RI R 50\n900 -.2 -.4\n1100 -.2 -.4');
    const result = assessAntennas([], 25, { ...vswr(c), sourceX: 25 });
    expect(result.worst.worstMatch.input.im).toBeCloseTo(-25, 12);
    expect(result.cost).toBeLessThan(1e-13);
    expect(result.worst.leastPower.power).toBeCloseTo(1, 12);
    const wrong = assessAntennas([], 25, { ...vswr(c), sourceX: -25 });
    expect(wrong.worst.leastPower.power).toBeCloseTo(0.5, 12);
  });
});

describe('discrete antenna search', () => {
  const ladder = {
    frequency: 1e9,
    z0: 50,
    load: complex(50),
    elements: [
      { kind: 'L', orientation: 'series', value: 3e-9 },
      { kind: 'C', orientation: 'shunt', value: 2.1234567e-12 },
    ] as Element[],
  };
  it.each(['vswr', 'power'] as const)(
    'enumerates the whole list and keeps fixed positions for %s',
    (goal) => {
      const study = { ...vswr(low, high), goal, sourceX: -15 };
      const L = antennaValues('2.7, 1.8 1.8 3.9', 1e-9);
      const stock = { kind: 'values' as const, L, C: [3e-12, 4e-12] };
      const r = searchAntennaStock(ladder, study, stock, [0]);
      expect(r.evaluations).toBe(3);
      expect(r.elements[1]).toBe(ladder.elements[1]);
      expect(r.after).toBe(
        Math.min(
          ...L.map(
            (value) =>
              assessAntennas(
                [{ kind: 'L', orientation: 'series', value }, ladder.elements[1]!],
                50,
                study,
              ).cost,
          ),
        ),
      );
      expect(searchAntennaStock(ladder, study, stock, [1, 0]).evaluations).toBe(6);
      expect(() => antennaValues('0.7 invalid', 1e-12)).toThrow();
    },
  );
  it.each(['vswr', 'power'] as const)(
    'changes the nominal winner for %s and identifies opposite limiting corners analytically',
    (goal) => {
      // 50 ohm load, 50 - j 20 pi ohm source. At 1 GHz a series 10 nH
      // cancels the source. The residual is monotonic within either band.
      const study = {
        ...vswr(flat('matched', 0)),
        goal,
        sourceX: -20 * Math.PI,
        bands: [
          { start: 900e6, stop: 950e6 },
          { start: 1050e6, stop: 1100e6 },
        ],
      };
      const input = { ...ladder, elements: ladder.elements.slice(0, 1) };
      const stock = { kind: 'values' as const, L: [9.6e-9, 10e-9], C: [] };
      const score = (residual: number) => {
        const x = 2 * Math.PI * residual;
        const rho = x / Math.hypot(100, x);
        return goal === 'power' ? rho ** 2 : rho;
      };
      const regular = searchAntennaStock(input, study, stock, [0]);
      expect(regular.elements[0]).toMatchObject({ value: 10e-9 });
      expect(regular.tolerance).toBeUndefined();
      const result = searchAntennaStock(
        input,
        study,
        {
          ...stock,
          tolerances: [{ index: 0, unit: '%', limit: 20 }],
        },
        [0],
      );
      expect(result.elements[0]).toMatchObject({ value: 9.6e-9 });
      expect(result.evaluations).toBe(2);
      const report = result.tolerance!;
      expect(report.cases).toBe(3);
      expect(report.nominalWinner.elements).toEqual(regular.elements);
      expect(report.nominalWinner.cost).toBeCloseTo(score(1), 13);
      expect(report.nominalWinner.worst).toBeCloseTo(score(3.2), 13);
      expect(result.after).toBeCloseTo(score(1.36), 13);
      expect(report.nominal).toBe(result.after);
      expect(report.worst).toBeCloseTo(score(3.088), 13);
      expect(report.bands.map((b) => b.frequency)).toEqual([900e6, 1100e6]);
      expect(report.bands[0]!.cost).toBeCloseTo(score(3.088), 13);
      expect(report.bands[1]!.cost).toBeCloseTo(score(2.672), 13);
      expect(report.bands[0]!.values[0]!.value).toBeCloseTo(7.68e-9, 21);
      expect(report.bands[1]!.values[0]!.value).toBeCloseTo(11.52e-9, 21);
      expect(input.elements[0]).toMatchObject({ value: 3e-9 });
    },
  );
  it('varies a held part without changing its BOM and checks all loads independently', () => {
    const study = vswr(low, high, { ...flat('disabled', 0.99), enabled: false });
    const cap = 2.1234567e-12;
    const L = [3e-9, 4e-9];
    const result = searchAntennaStock(
      ladder,
      study,
      {
        kind: 'values',
        L,
        C: [],
        tolerances: [
          { index: 0, unit: '%', limit: 5 },
          { index: 1, unit: 'pF', limit: 0.1 },
        ],
      },
      [0],
    );
    const report = result.tolerance!;
    expect(report.cases).toBe(9);
    expect(result.elements[1]).toBe(ladder.elements[1]);
    // Independent series-L then shunt-C calculation in admittance.
    const grid = antennaGrid(study, true);
    const peaks = L.map((l) => {
      let peak = 0;
      for (const { frequency } of grid)
        for (const r of [25, 100])
          for (const a of [0.95, 1, 1.05])
            for (const shift of [-0.1, 0, 0.1]) {
              const w = 2 * Math.PI * frequency;
              const x = w * l * a;
              const g = r / (r * r + x * x),
                b = w * (cap + shift * 1e-12) - x / (r * r + x * x);
              peak = Math.max(peak, Math.hypot(0.02 - g, b) / Math.hypot(0.02 + g, b));
            }
      return peak;
    });
    expect(report.worst).toBeCloseTo(Math.min(...peaks), 12);
    expect(report.bands[0]!.values).toHaveLength(2);
    expect(report.bands[0]!.condition).not.toContain('disabled');
  });
  it('rejects invalid stock limits and counts tolerance cases against the budget', () => {
    const stock = { kind: 'values' as const, L: [2e-9, 1e-9], C: [1e-12] };
    const row = { index: 0, unit: 'nH' as const, limit: 1 };
    const run = (tolerances: StockTolerance[]) =>
      searchAntennaStock(ladder, vswr(low), { ...stock, tolerances }, [0]);
    expect(() => run([row])).toThrow(/positive value/);
    expect(() => run([{ ...row, unit: 'pF' }])).toThrow(/tolerances/);
    expect(() => run([{ ...row, unit: '%', limit: 100 }])).toThrow(/tolerances/);
    expect(() => run([{ ...row, limit: -1 }])).toThrow(/tolerances/);
    expect(() => run([row, row])).toThrow(/tolerances/);
    expect(run([{ ...row, limit: 0 }]).tolerance).toBeUndefined();
    const values = Array.from({ length: 100 }, (_, i) => (i + 1) * 1e-9);
    expect(() =>
      searchAntennaStock(
        ladder,
        vswr(low),
        {
          kind: 'values',
          L: values,
          C: values,
          tolerances: [
            { index: 0, unit: '%', limit: 1 },
            { index: 1, unit: '%', limit: 1 },
          ],
        },
        [0, 1],
      ),
    ).toThrow(/10000 networks × 9 tolerance cases/);
  });
  it('uses candidate S2P data by part number, never fitted-only approximations or out-of-range parts', () => {
    const parts = SYNTHETIC_PARTS.map(syntheticPart);
    const c = parts.find((p) => p.type === 'C')!;
    const study = vswr(low);
    const stock = {
      kind: 'library' as const,
      parts: [c, withoutData(c), { ...c, range: [2e9, 4e9] as const }],
    };
    const r = searchAntennaStock(ladder, study, stock, [1]);
    expect(r.evaluations).toBe(1);
    expect(r.elements[1]).toMatchObject({
      kind: 'part',
      part: { partNumber: c.partNumber },
      orientation: 'shunt',
    });
    expect(r.after).toBeCloseTo(assessAntennas(r.elements, 50, study).cost, 12);
    expect(() => searchAntennaStock(ladder, study, stock, [0])).toThrow(/No L candidates/);
  });
});
