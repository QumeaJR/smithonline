import { describe, expect, it } from 'vitest';
import {
  availableGainCircle,
  cabs,
  cdiv,
  complex,
  conjugateMatch,
  csub,
  gmaxDb,
  linearToDb,
  loadStabilityCircle,
  mag,
  msg,
  noiseCircle,
  noiseFigureDb,
  operatingGainCircle,
  polarDeg,
  snapToUnity,
  sourceStabilityCircle,
  stability,
  unilateralGain,
  unilateralGainCircle,
  type NoiseParameters,
  type SParameters,
} from '../src/index';

/** The transistor of Example 13 at 2 GHz, as stored in Example13-input.xmlsc. */
const ex13: SParameters = {
  s11: complex(-0.10371725261211395, -0.062319599092006683),
  s12: complex(0.054976470768451691, 0.092960141599178314),
  s21: complex(0.72311252355575562, 3.6857352256774902),
  s22: complex(0.2380882203578949, -0.33378735184669495),
};

const ex13Noise: NoiseParameters = {
  nfMinDb: 3.6,
  gammaOpt: complex(0.32438739815381623, 0.26362248750627759),
  rn: 0.98,
};

describe('stability', () => {
  it('reproduces K of Example 13 (stored 1.1660794)', () => {
    const st = stability(ex13);
    // The gain record stores the S-parameters as doubles, the stability record
    // as singles; the K values differ in the seventh digit accordingly.
    expect(st.k).toBeCloseTo(1.1660794019699097, 6);
    expect(st.deltaMag).toBeLessThan(1);
    expect(st.unconditionallyStable).toBe(true);
    expect(st.mu).toBeGreaterThan(1);
    expect(st.muPrime).toBeGreaterThan(1);
  });

  it('places the Example 13 stability circles on the sides the file records', () => {
    // Stable = 1 (inside) for the input plane, 2 (outside) for the output plane.
    const src = sourceStabilityCircle(ex13);
    const load = loadStabilityCircle(ex13);
    if (src.kind !== 'circle' || load.kind !== 'circle') throw new Error('Expected two circles');
    expect(src.stableInside).toBe(true);
    expect(load.stableInside).toBe(false);
    // An unconditionally stable device has the whole chart on the stable side:
    // the circle either encloses the chart (stable inside) or lies outside it.
    expect(src.radius - cabs(src.center)).toBeGreaterThan(1);
    expect(cabs(load.center) - load.radius).toBeGreaterThan(1);
  });

  it('flags a potentially unstable device', () => {
    const s: SParameters = {
      s11: polarDeg(0.7, -60),
      s12: polarDeg(0.1, 40),
      s21: polarDeg(4, 100),
      s22: polarDeg(0.5, -30),
    };
    const st = stability(s);
    expect(st.k).toBeLessThan(1);
    expect(st.unconditionallyStable).toBe(false);
    expect(Number.isNaN(mag(s))).toBe(true);
    expect(gmaxDb(s)).toBeCloseTo(linearToDb(msg(s)), 12);
  });
});

describe('gains', () => {
  it('reproduces Gmax of Example 13 (stored 12.943446 dB)', () => {
    expect(gmaxDb(ex13)).toBeCloseTo(12.943446241933499, 5);
    expect(linearToDb(msg(ex13))).toBeGreaterThan(gmaxDb(ex13));
  });

  it('simultaneous conjugate match reaches MAG and lies inside the chart', () => {
    const m = conjugateMatch(ex13);
    expect(m).not.toBeNull();
    expect(cabs(m!.gammaSource)).toBeLessThan(1);
    expect(cabs(m!.gammaLoad)).toBeLessThan(1);
    // The MAG circle degenerates to the conjugate-match point.
    const ga = availableGainCircle(ex13, mag(ex13));
    expect(ga.radius).toBeLessThan(1e-6);
    expect(cabs(csub(ga.center, m!.gammaSource))).toBeLessThan(1e-6);
    const gp = operatingGainCircle(ex13, mag(ex13));
    expect(gp.radius).toBeLessThan(1e-6);
    expect(cabs(csub(gp.center, m!.gammaLoad))).toBeLessThan(1e-6);
  });

  it('a lower gain gives a larger circle in the same plane', () => {
    const a = availableGainCircle(ex13, 10 ** (12.5 / 10));
    const b = availableGainCircle(ex13, 10 ** (12 / 10));
    expect(b.radius).toBeGreaterThan(a.radius);
    expect(cabs(a.center)).toBeLessThan(1);
  });

  it('unilateral figures of merit', () => {
    const u = unilateralGain(ex13);
    expect(u.u).toBeGreaterThan(0);
    expect(u.u).toBeLessThan(1);
    expect(u.errorLow).toBeLessThan(1);
    expect(u.errorHigh).toBeGreaterThan(1);
    expect(linearToDb(u.gtuMax)).toBeCloseTo(
      linearToDb(u.gsMax) + linearToDb(u.g0) + linearToDb(u.glMax),
      12,
    );
    // The maximum gain circle collapses onto conj(S11); zero gain is the chart rim.
    const top = unilateralGainCircle(ex13, 'source', u.gsMax);
    expect(top.radius).toBeLessThan(1e-12);
    expect(cabs(csub(top.center, { re: ex13.s11.re, im: -ex13.s11.im }))).toBeLessThan(1e-12);
    const zero = unilateralGainCircle(ex13, 'load', 0);
    expect(zero.radius).toBeCloseTo(1, 12);
    expect(cabs(zero.center)).toBeCloseTo(0, 12);
  });
});

describe('noise', () => {
  it('NFmin is reached at Gamma_opt and the NFmin circle is a point', () => {
    expect(noiseFigureDb(ex13Noise, ex13Noise.gammaOpt)).toBeCloseTo(3.6, 12);
    const c = noiseCircle(ex13Noise, 3.6);
    expect(c.radius).toBeCloseTo(0, 12);
    expect(cabs(csub(c.center, ex13Noise.gammaOpt))).toBeLessThan(1e-12);
  });

  it('every point on a noise circle has that noise figure (Example 13 circles)', () => {
    for (const nf of [3.601, 3.7, 3.8, 3.9, 4]) {
      const c = noiseCircle(ex13Noise, nf);
      expect(c.radius).toBeGreaterThan(0);
      for (const deg of [0, 90, 180, 270]) {
        const p = polarDeg(c.radius, deg);
        const gs = complex(c.center.re + p.re, c.center.im + p.im);
        expect(noiseFigureDb(ex13Noise, gs)).toBeCloseTo(nf, 9);
      }
    }
    expect(noiseCircle(ex13Noise, 4).radius).toBeGreaterThan(noiseCircle(ex13Noise, 3.7).radius);
  });
});

describe('K and mu of a lossless network', () => {
  it('reads K = mu = mu prime = 1 within 1e-9 of 1, so MAG = MSG and no warning', () => {
    // A lossless reciprocal two-port: a series 30 ohm reactance between 50 ohm ports.
    const den = complex(100, 30);
    const s11 = cdiv(complex(0, 30), den);
    const s21 = cdiv(complex(100), den);
    const s = { s11, s12: s21, s21, s22: s11 };
    const st = stability(s);
    expect(st.k).toBe(1);
    expect(st.mu).toBe(1);
    expect(st.muPrime).toBe(1);
    expect(mag(s)).toBe(msg(s));
  });

  it('snaps only within 1e-9', () => {
    expect(snapToUnity(1 - 5e-10)).toBe(1);
    expect(snapToUnity(1 + 5e-10)).toBe(1);
    expect(snapToUnity(1 - 2e-9)).toBe(1 - 2e-9);
    expect(snapToUnity(0.5)).toBe(0.5);
  });
});

describe('gain and stability at singular limits', () => {
  const u = { s11: complex(0.2), s22: complex(0.3), s12: complex(0), s21: complex(2) };
  it('withholds MAG and the match for K > 1 on the unstable branch', () => {
    const s = { s11: complex(0), s22: complex(0), s12: complex(0.5), s21: complex(4) };
    expect(stability(s)).toMatchObject({ k: 1.25, deltaMag: 2, unconditionallyStable: false });
    expect(mag(s)).toBeNaN();
    expect(gmaxDb(s)).toBeNaN();
    expect(conjugateMatch(s)).toBeNull();
  });

  it('reaches the analytical unilateral limit continuously', () => {
    const expected = 4 / ((1 - 0.2 ** 2) * (1 - 0.3 ** 2));
    expect(mag(u)).toBeCloseTo(expected, 13);
    expect(gmaxDb(u)).toBeCloseTo(6.607473659673, 11);
    expect(conjugateMatch(u)?.gammaSource.re).toBeCloseTo(0.2, 14);
    expect(conjugateMatch(u)?.gammaLoad.re).toBeCloseTo(0.3, 14);
    expect(mag({ ...u, s12: complex(1e-10) })).toBeCloseTo(4.57875457888037, 12);
    expect(conjugateMatch({ ...u, s11: complex(1e-10) })?.gammaSource.re).toBeCloseTo(1e-10, 20);
    expect(sourceStabilityCircle(u)).toEqual({ kind: 'constant', stable: true });
    for (const [circle, near, far] of [
      [operatingGainCircle(u, 2), 0.3, 0.2],
      [availableGainCircle(u, 2), 0.2, 0.3],
    ] as const) {
      // With S12=0 a point on this circle gives gain
      // |S21|²(1 - |Γ|²) / ((1 - |far|²) |1 - near Γ|²).
      const g = circle.center.re + circle.radius;
      expect((4 * (1 - g * g)) / ((1 - far ** 2) * (1 - near * g) ** 2)).toBeCloseTo(2, 12);
    }
  });
  it('represents both planes as oriented half-planes when the quadratic term vanishes', () => {
    const s = { ...u, s11: complex(0.75), s22: complex(0), s12: complex(0.375) };
    const src = sourceStabilityCircle(s);
    const load = loadStabilityCircle({ ...s, s11: s.s22, s22: s.s11 });
    expect(src).toEqual(load);
    if (src.kind !== 'line') throw new Error('Expected a straight boundary');
    expect(src.offset).toBeCloseTo(2 / 3, 14);
    for (const x of [-0.8, 0, 0.6, 0.8]) {
      expect(src.normal.re * x < src.offset).toBe(Math.abs((0.75 * x) / (1 - 0.75 * x)) < 1);
    }
    const rotated = sourceStabilityCircle({ ...s, s11: complex(0, 0.75) });
    if (rotated.kind !== 'line') throw new Error('Expected a straight boundary');
    expect(rotated.normal.im).toBeCloseTo(-1, 14);
    expect(rotated.offset).toBeCloseTo(2 / 3, 14);
  });
});
