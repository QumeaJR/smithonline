import { describe, it, expect } from 'vitest';
import {
  evaluateAt,
  limitStatus,
  sizeLcFilter,
  sweepFrequency,
  sweepPoints,
  sweepResponse,
  type LcRequirements,
} from '../src/index';

const base: LcRequirements = {
  shape: 'lowpass',
  response: 'butterworth',
  first: 'series',
  z0: 50,
  pass: 1e9,
  stop: 2e9,
  lossDb: 0.5,
  rejectionDb: 40,
};

describe('minimum-order LC filters', () => {
  it('puts the Butterworth pass edge at the requested loss and solves for the half-power cutoff', () => {
    const d = sizeLcFilter(base);
    expect(d.minimumOrder).toBe(9);
    const epsilon2 = 10 ** (base.lossDb / 10) - 1;
    expect(10 * Math.log10(1 + epsilon2 * 2 ** 16)).toBeLessThan(40);
    expect(d.spec.edge).toBeCloseTo(1e9 / epsilon2 ** (1 / 18), 4);
    expect(d.rejectionDb).toBeCloseTo(45.0497901837, 8);
    const hp = sizeLcFilter({ ...base, shape: 'highpass', stop: 0.5e9 });
    expect((hp.spec.edge * d.spec.edge) / 1e18).toBeCloseTo(1, 12);
    expect(hp.rejectionDb).toBeCloseTo(d.rejectionDb, 9);
  });

  it('selects the exact integer order at equality and increases it when tightened', () => {
    for (const response of ['butterworth', 'chebyshev'] as const) {
      // At a normalized stop frequency of two, 2^3 = 8 and T3(2) = 26.
      const factor = response === 'butterworth' ? 8 : 26;
      const rejectionDb = 10 * Math.log10(1 + (10 ** (base.lossDb / 10) - 1) * factor ** 2);
      expect(sizeLcFilter({ ...base, response, rejectionDb }).spec.order).toBe(3);
      expect(sizeLcFilter({ ...base, response, rejectionDb: rejectionDb + 1e-6 }).spec.order).toBe(
        4,
      );
    }
  });

  it('balances the two notch edges when the outside passbands are asymmetric', () => {
    const d = sizeLcFilter({
      ...base,
      shape: 'bandstop',
      response: 'chebyshev',
      stop: 1.14e9,
      stopHigh: 1.4e9,
      passHigh: 2e9,
    });
    expect(d.minimumOrder).toBe(5);
    expect(d.ladder.frequency / 1e9).toBeCloseTo(Math.sqrt(1.14 * 1.4), 12);
    expect(d.spec.upperEdge! / 1e9).toBeCloseTo(1.596, 12);
    for (const f of [1.14e9, 1.4e9])
      expect(-evaluateAt(d.ladder, f, d.ladder.load).s21.db).toBeCloseTo(48.7424723343, 8);
  });

  const wifi: LcRequirements = {
    ...base,
    shape: 'bandpass',
    response: 'chebyshev',
    pass: 2.4e9,
    passHigh: 2.4835e9,
    stop: 2.32e9,
    stopHigh: 2.57e9,
  };
  it('selects the limiting stopband and can exclude a transformer', () => {
    const d = sizeLcFilter(wifi);
    expect(d.spec.order).toBe(4);
    expect(d.turns).not.toBe(1);
    expect(d.rejectionDb).toBeCloseTo(45.88689397, 7);
    const lc = sizeLcFilter({ ...wifi, lcOnly: true });
    expect(lc.minimumOrder).toBe(4);
    expect(lc.spec.order).toBe(5);
    expect(lc.ladder.elements).toHaveLength(10);
    expect(lc.turns).toBe(1);
    expect(lc.rejectionDb).toBeGreaterThan(d.rejectionDb);
  });
  for (const [shape, edges] of [
    ['lowpass', { pass: 1e9, stop: 2e9 }],
    ['highpass', { pass: 2e9, stop: 1e9 }],
    ['bandpass', { pass: 2.4e9, passHigh: 2.4835e9, stop: 2.32e9, stopHigh: 2.57e9 }],
    ['bandstop', { pass: 1e9, passHigh: 2e9, stop: 1.14e9, stopHigh: 1.4e9 }],
  ] as const)
    it(`meets all ${shape} limits including their endpoints`, () => {
      for (const response of ['butterworth', 'chebyshev'] as const)
        for (const first of ['series', 'shunt'] as const) {
          const d = sizeLcFilter({ ...base, ...edges, shape, response, first, z0: 75 });
          for (const area of d.limits) {
            const grid = sweepPoints(area.f1, area.f2, 201);
            grid[grid.length - 1] = area.f2;
            const res = sweepResponse(sweepFrequency(d.ladder, grid));
            const status = limitStatus({ ...area, id: '1' }, res)!;
            expect(status.incomplete).toBeUndefined();
            expect(status.worst).toBeLessThanOrEqual(0);
            expect(area.f1).toBeGreaterThanOrEqual(d.span[0]);
            expect(area.f2).toBeLessThanOrEqual(d.span[1]);
          }
        }
    });
  it('rejects impossible or reversed inputs without clamping order or moving the requested bands', () => {
    expect(() => sizeLcFilter({ ...base, stop: 1.1e9 })).toThrow(/Requires prototype order 60/);
    for (const invalid of [
      { ...base, stop: base.pass },
      { ...base, pass: 0 },
      { ...base, stop: Infinity },
      { ...base, lossDb: 0 },
      { ...base, lossDb: 40 },
      { ...base, rejectionDb: NaN },
      { ...wifi, stop: 2.41e9 },
      { ...wifi, stopHigh: 2.44e9 },
      { ...wifi, passHigh: 1e9 },
      { ...wifi, shape: 'bandstop' as const },
      { ...base, shape: 'bandstop' as const },
    ])
      expect(() => sizeLcFilter(invalid)).toThrow(RangeError);
  });
});
