import { describe, expect, it } from 'vitest';
import {
  antennaCost,
  antennaGrid,
  antennaOverlap,
  assessAntennas,
  complex,
  MAX_ANTENNAS,
  MAX_ANTENNA_POINTS,
  optimizeBand,
  OPTIMIZE_FAIL,
  readAntenna,
  type AntennaCondition,
  type AntennaStudy,
  type Element,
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
      expect(() => readAntenna('invalid.s1p', line + '\n900 .1 .2\n1100 .2 .3')).toThrow();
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
