import { describe, expect, it } from 'vitest';
import { complex, designLcFilter, evaluateAt, lcMagnitudeDb, type LcSpec } from '../src/index';

const base: LcSpec = {
  shape: 'lowpass',
  response: 'butterworth',
  order: 3,
  edge: 1e9,
  z0: 50,
  rippleDb: 0.5,
  first: 'series',
};

// Independent magnitude-squared insertion loss polynomials, with no g-values or roots.
function expected(s: LcSpec, f: number): number {
  const a = s.edge,
    b = s.upperEdge!;
  const t =
    s.shape === 'lowpass'
      ? f / a
      : s.shape === 'highpass'
        ? a / f
        : s.shape === 'bandpass'
          ? (f * f - a * b) / (f * (b - a))
          : (f * (b - a)) / (f * f - a * b);
  const x = Math.abs(t);
  if (s.response === 'butterworth') return 1 / Math.sqrt(1 + x ** (2 * s.order));
  const T = x <= 1 ? Math.cos(s.order * Math.acos(x)) : Math.cosh(s.order * Math.acosh(x));
  return 1 / Math.sqrt(1 + (10 ** (s.rippleDb / 10) - 1) * T * T);
}
describe('ideal LC filter synthesis', () => {
  it('gives the 1, 2, 1 Butterworth ladder with a half-power edge', () => {
    const { ladder } = designLcFilter(base);
    const w = 2 * Math.PI * base.edge;
    expect(ladder.elements.map((e) => e.kind)).toEqual(['L', 'C', 'L']);
    const scaled = ladder.elements.map((el) =>
      el.kind === 'L' ? (el.value * w) / 50 : el.kind === 'C' ? el.value * w * 50 : 0,
    );
    scaled.forEach((x, i) => expect(x).toBeCloseTo([1, 2, 1][i]!, 12));
    expect(evaluateAt(ladder, base.edge, ladder.load).s21.db).toBeCloseTo(-3.01029995664, 9);
  });

  it('preserves ideal transmission zeros at the notch without flattening nearby samples', () => {
    for (const first of ['series', 'shunt'] as const) {
      const { ladder } = designLcFilter({
        ...base,
        first,
        shape: 'bandstop',
        edge: 2.4e9,
        upperEdge: 2.4835e9,
        order: 9,
      });
      const f = ladder.frequency;
      const notch = evaluateAt(ladder, f, ladder.load);
      expect(notch.s21.mag).toBe(0);
      expect(notch.s21.db).toBe(-Infinity);
      expect(notch.info.at(-1)!.gamma.re).toBe(first === 'series' ? 1 : -1);
      expect(notch.info.slice(1).every((p) => p.gammaMag === 1)).toBe(true);
      for (const offset of [-1e-12, 1e-12]) {
        const near = evaluateAt(ladder, f * (1 + offset), ladder.load);
        expect(Number.isFinite(near.s21.db)).toBe(true);
        expect(near.s21.mag).toBeGreaterThan(0);
      }
    }
  });

  it('keeps the resistance and via of a resonant shunt LC in the transmission path', () => {
    const { ladder } = designLcFilter({
      ...base,
      first: 'shunt',
      shape: 'bandstop',
      edge: 0.8e9,
      upperEdge: 1.25e9,
      order: 1,
    });
    const part = ladder.elements[0]!;
    if (part.kind !== 'RLC') throw new Error('Expected a resonator');
    const f = ladder.frequency;
    for (const [r, via] of [
      [2, 0],
      [0, 1e-9],
      [2, 1e-9],
    ] as const) {
      const x = 2 * Math.PI * f * via;
      const expectedMag = Math.hypot(2 * r, 2 * x) / Math.hypot(2 * r + ladder.z0, 2 * x);
      const circuit = { ...ladder, elements: [{ ...part, r, board: { via } }] };
      expect(evaluateAt(circuit, f, ladder.load).s21.mag).toBeCloseTo(expectedMag, 12);
    }
  });

  for (const shape of ['lowpass', 'highpass', 'bandpass', 'bandstop'] as const)
    for (const response of ['butterworth', 'chebyshev'] as const)
      for (const first of ['series', 'shunt'] as const)
        it(`${shape} ${response}, ${first} first, orders 1 to 9`, () => {
          for (let order = 1; order <= 9; order++) {
            const spec = {
              ...base,
              shape,
              response,
              first,
              order,
              edge: 2.4e9,
              upperEdge: 2.4835e9,
              z0: 75,
              rippleDb: 0.2,
            };
            const design = designLcFilter(spec);
            const { ladder, poles, zeros, turns } = design;
            const paired = shape === 'bandpass' || shape === 'bandstop';
            expect(poles).toHaveLength((paired ? 2 : 1) * order);
            expect(zeros).toHaveLength(
              (shape === 'lowpass' ? 0 : shape === 'bandstop' ? 2 : 1) * order,
            );
            expect(poles.every((p) => p.re < 0)).toBe(true);
            expect(turns !== 1).toBe(response === 'chebyshev' && order % 2 === 0);
            expect(ladder.load).toEqual(complex(75));
            for (const f of [
              0.41e9,
              1.936e9,
              2.389e9,
              2.4e9,
              2.417e9,
              ladder.frequency,
              2.47e9,
              2.4835e9,
              2.51e9,
              4.8e9,
            ]) {
              const result = evaluateAt(ladder, f, ladder.load, { arcSteps: 0 });
              const mag = expected(spec, f);
              expect(result.s21.mag).toBeCloseTo(mag, 9);
              expect(
                10 ** (lcMagnitudeDb(design, complex(0, f / ladder.frequency)) / 20),
              ).toBeCloseTo(mag, 9);
              expect(result.info.at(-1)!.gammaMag ** 2 + result.s21.mag ** 2).toBeCloseTo(1, 9);
            }
          }
        });

  it('rejects invalid specifications instead of emitting NaN values', () => {
    for (const patch of [
      { z0: 0 },
      { order: 1.5 },
      { order: 10 },
      { edge: NaN },
      { edge: Infinity },
      { shape: 'bandpass' as const, upperEdge: 1e9 },
      { response: 'chebyshev' as const, rippleDb: 0 },
    ]) {
      expect(() => designLcFilter({ ...base, ...patch })).toThrow();
    }
  });
});
