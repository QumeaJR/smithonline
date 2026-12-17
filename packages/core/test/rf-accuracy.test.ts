import { describe, expect, it } from 'vitest';
import {
  complex,
  datapointInfo,
  evaluateLadder,
  zToGamma,
  limitCost,
  limitStatus,
  OPTIMIZE_FAIL,
  sweepFrequency,
  sweepResponse,
  SYNTHETIC_PARTS,
  syntheticPart,
  type Ladder,
  type LimitArea,
} from '../src/index';

const through: Ladder = { load: complex(50), z0: 50, frequency: 1e9, elements: [] };
const part = syntheticPart(SYNTHETIC_PARTS[0]!);
const network: Ladder = { ...through, elements: [{ kind: 'part', orientation: 'series', part }] };
const grid = [1e9, 10e9, 11e9, 12e9];
const area: LimitArea = {
  id: 'match',
  kind: 'max',
  quantity: 's11Db',
  value: -10,
  f1: 11e9,
  f2: 12e9,
};

describe('unknown data, total reflection and exact matches', () => {
  it('keeps missing samples outside the part range distinct from a perfect match', () => {
    expect(part.range[1]).toBe(10e9);
    const response = sweepResponse(sweepFrequency(network, grid));
    expect(response.s11Db.slice(-2)).toEqual([NaN, NaN]);
    expect(response.vswr.slice(-2)).toEqual([NaN, NaN]);
    expect(limitStatus(area, response)).toBeNull();
    expect(limitCost(network, [area], grid)(network.elements)).toBe(OPTIMIZE_FAIL);
    const matched = sweepResponse(sweepFrequency(through, grid));
    expect(matched.s11Db[2]).toBe(-Infinity);
    expect(limitStatus(area, matched)?.worst).toBe(-Infinity);
    expect(limitCost(through, [area], grid)([])).toBe(0);
  });

  it('retains known breaches and refuses a pass when part of a band is missing', () => {
    const response = sweepResponse(sweepFrequency(network, grid));
    const partial = { ...area, f1: 1e9, value: 0 };
    const breach = limitStatus({ ...partial, value: -40 }, response);
    expect(breach?.worst).toBeGreaterThan(0);
    expect(breach?.incomplete).toBe(true);
    expect(limitStatus(partial, response)?.incomplete).toBe(true);
    expect(limitCost(network, [partial], grid)(network.elements)).toBe(OPTIMIZE_FAIL);
    const cropped = sweepResponse(sweepFrequency(through, [10e9, 11e9]));
    expect(limitStatus(area, cropped)?.incomplete).toBe(true);
  });

  it('does not interpolate delay across a transmission null', () => {
    const sweep = sweepFrequency(through, [0.9e9, 1e9, 1.1e9], (f) => complex(f === 1e9 ? 0 : 50));
    const response = sweepResponse(sweep);
    expect(response.phaseDeg[1]).toBeNaN();
    expect(response.groupDelay[1]).toBeNaN();
  });

  it('reports exact total reflection for finite pure reactances only', () => {
    const rim = datapointInfo(complex(0, 5), 50);
    expect(rim.gammaMag).toBe(1);
    expect(rim.vswr).toBe(Infinity);
    expect(rim.mismatchLossDb).toBe(Infinity);
    expect(datapointInfo(complex(1e-9, 5), 50).gammaMag).toBeLessThan(1);
    expect(datapointInfo(complex(0, NaN), 50).gammaMag).toBeNaN();
  });
});

describe('default Smith chart sampling', () => {
  it('keeps the chords of a series or shunt L/C locus clear of an unreachable match', () => {
    const w = 2 * Math.PI * 1e9;
    for (const z0 of [50, 75]) {
      const ratio = z0 / 50;
      for (const [kind, orientation, value, x] of [
        ['C', 'series', 1 / (w * 2560 * ratio), 40],
        ['L', 'series', (2560 * ratio) / w, -40],
        ['C', 'shunt', 1.024 / (w * ratio), 40],
        ['L', 'shunt', ratio / (1.024 * w), -40],
      ] as const) {
        const result = evaluateLadder({
          ...through,
          z0,
          load: complex(0.6 * z0, x * ratio),
          elements: [{ kind, orientation, value }],
        });
        const arc = result.arcs[0]!.map((z) => zToGamma(z, z0));
        let closest = Infinity;
        for (let i = 1; i < arc.length; i++) {
          const a = arc[i - 1]!,
            b = arc[i]!;
          const dx = b.re - a.re,
            dy = b.im - a.im;
          const t = Math.max(0, Math.min(1, -(a.re * dx + a.im * dy) / (dx * dx + dy * dy)));
          closest = Math.min(closest, Math.hypot(a.re + t * dx, a.im + t * dy));
        }
        // Normalized R (or G) is 0.6, so min |Gamma| is 0.4/1.6.
        expect(Math.abs(closest - 0.25)).toBeLessThan(0.001);
        expect(arc.at(-1)!.re).toBeCloseTo(result.info[1]!.gamma.re, 12);
        expect(arc.at(-1)!.im).toBeCloseTo(result.info[1]!.gamma.im, 12);
      }
    }
  });
  it('resolves all 32 turns of a 16-wavelength line and preserves fixed steps on request', () => {
    const n: Ladder = {
      ...through,
      load: complex(25),
      elements: [{ kind: 'line', z0: 50, length: 8, refFrequency: 0.5e9 }],
    };
    const arc = evaluateLadder(n).arcs[0]!.map((z) => zToGamma(z, 50));
    let length = 0;
    for (let i = 1; i < arc.length; i++) {
      const a = arc[i - 1]!,
        b = arc[i]!;
      length += Math.hypot(b.re - a.re, b.im - a.im);
    }
    expect(Math.abs(length - (32 * 2 * Math.PI) / 3)).toBeLessThan(0.01);
    expect(evaluateLadder(n, { arcSteps: 4 }).arcs[0]).toHaveLength(5);
  });
});
