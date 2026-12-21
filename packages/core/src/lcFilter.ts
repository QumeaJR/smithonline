/** Doubly terminated lumped LC filters. Frequencies are in Hz. The complex
 * plane uses s / (2π f₀), so the imaginary coordinate is f / f₀. */
import { cabs, cinv, cmul, complex, cscale, csub, type Complex } from './complex.js';
import { lowpassPrototype, type PrototypeResponse } from './distributed/prototype.js';
import type { Element, Orientation } from './elements.js';
import { evaluateAt, type Ladder } from './ladder.js';

export type LcShape = 'lowpass' | 'highpass' | 'bandpass' | 'bandstop';
export interface LcSpec {
  readonly shape: LcShape;
  readonly response: PrototypeResponse;
  readonly order: number;
  readonly rippleDb: number;
  readonly z0: number;
  /** Cutoff, or lower passband edge for a two-edge transformation. */
  readonly edge: number;
  readonly upperEdge?: number;
  /** Orientation at the source. */
  readonly first: Orientation;
}

export interface LcFilter {
  readonly spec: LcSpec;
  /** The existing simulator takes the load end first. */
  readonly ladder: Ladder;
  readonly poles: readonly Complex[];
  /** Finite transmission zeros, repeated with multiplicity. */
  readonly zeros: readonly Complex[];
  /** Logarithmic coefficient of the monic pole-zero product. */
  readonly gainDb: number;
  readonly span: readonly [number, number];
  /** Ideal transformer at the load end for even Chebyshev orders. */
  readonly turns: number;
}

export function hasTwoEdges(shape: LcShape): boolean {
  return shape === 'bandpass' || shape === 'bandstop';
}

// Solve s² - 2hs + 1 = 0. Pick the larger root, then use the product
// to avoid cancellation in its partner. Keep small damping terms near jω.
function splitPole(h: Complex): Complex[] {
  const d = csub(cmul(h, h), complex(1));
  const a = Math.sqrt((cabs(d) + Math.abs(d.re)) / 2);
  const b = a === 0 ? 0 : d.im / (2 * a);
  const root = d.re >= 0 ? complex(a, b) : complex(b, a);
  const sign = h.re * root.re + h.im * root.im >= 0 ? 1 : -1;
  const large = complex(h.re + sign * root.re, h.im + sign * root.im);
  return [large, cinv(large)];
}

/** Transform the analytic low-pass poles separately from the ladder. */
function roots(spec: LcSpec, bandwidth: number) {
  const { order: n, shape, response, rippleDb } = spec;
  const equalRipple = response === 'chebyshev';
  const mu = equalRipple
    ? Math.asinh(1 / Math.sqrt(Math.expm1((rippleDb * Math.LN10) / 10))) / n
    : 0;
  const dcDb = equalRipple && n % 2 === 0 ? -rippleDb : 0;
  const poles: Complex[] = [];
  const zeros: Complex[] = [];
  let gainDb = dcDb;
  for (let i = 0; i < n; i++) {
    const theta = (Math.PI * (2 * i + 1)) / (2 * n);
    const p = complex(
      -Math.sin(theta) * (equalRipple ? Math.sinh(mu) : 1),
      2 * i + 1 === n ? 0 : Math.cos(theta) * (equalRipple ? Math.cosh(mu) : 1),
    );
    switch (shape) {
      case 'lowpass':
        poles.push(p);
        gainDb += 20 * Math.log10(cabs(p));
        break;
      case 'highpass':
        poles.push(cinv(p));
        zeros.push(complex(0));
        break;
      case 'bandpass':
        poles.push(...splitPole(cscale(p, bandwidth / 2)));
        zeros.push(complex(0));
        gainDb += 20 * Math.log10(bandwidth * cabs(p));
        break;
      case 'bandstop':
        poles.push(...splitPole(cscale(cinv(p), bandwidth / 2)));
        zeros.push(complex(0, 1), complex(0, -1));
        break;
    }
  }
  return { poles, zeros, gainDb };
}

/** Analytic continuation of ideal S21 in dB, including singularities.
 * Summing log distances avoids powers and ill-conditioned polynomials. */
export function lcMagnitudeDb(filter: LcFilter, s: Complex): number {
  let db = filter.gainDb;
  for (const z of filter.zeros) db += 20 * Math.log10(cabs(csub(s, z)));
  for (const p of filter.poles) db -= 20 * Math.log10(cabs(csub(s, p)));
  return db;
}

export function designLcFilter(spec: LcSpec): LcFilter {
  const { shape, order, z0, edge, upperEdge, first, response, rippleDb } = spec;
  if (!(Number.isFinite(z0) && z0 > 0)) throw new RangeError('Enter a positive port resistance.');
  if (!(Number.isFinite(edge) && edge > 0))
    throw new RangeError('Enter a positive edge frequency.');
  if (response === 'chebyshev' && !(rippleDb > 0 && Number.isFinite(rippleDb)))
    throw new RangeError('Enter a positive passband ripple.');
  let f0 = edge;
  let width = 1;
  let span: [number, number] = [edge * 0.05, edge * 3];
  if (hasTwoEdges(shape)) {
    if (upperEdge === undefined || !Number.isFinite(upperEdge) || upperEdge <= edge)
      throw new RangeError('The upper edge must be above the lower edge.');
    f0 = Math.sqrt(edge) * Math.sqrt(upperEdge);
    const delta = upperEdge - edge;
    width = delta / f0;
    span = [Math.max(edge * 0.2, edge - delta), upperEdge + delta];
  }
  const g = lowpassPrototype(order, { response, rippleDb });
  const w0 = 2 * Math.PI * f0;
  const elements: Element[] = [];
  for (let i = 0; i < order; i++) {
    const v = g[i]!;
    const series = (i % 2 === 0) === (first === 'series');
    const orientation = series ? 'series' : 'shunt';
    // Normalized reactance (series) or susceptance (shunt) of the prototype.
    if (shape === 'lowpass') {
      elements.push(
        series
          ? { kind: 'L', orientation, value: (z0 * v) / w0 }
          : { kind: 'C', orientation, value: v / (z0 * w0) },
      );
    } else if (shape === 'highpass') {
      elements.push(
        series
          ? { kind: 'C', orientation, value: 1 / (z0 * w0 * v) }
          : { kind: 'L', orientation, value: z0 / (w0 * v) },
      );
    } else {
      const scale = shape === 'bandpass' ? v / width : v * width;
      const l = (z0 * (series ? scale : 1 / scale)) / w0;
      const c = (series ? 1 / scale : scale) / (z0 * w0);
      if (shape === 'bandpass') {
        // Separate adjacent elements allow package and Q models for both parts.
        elements.push({ kind: 'L', orientation, value: l }, { kind: 'C', orientation, value: c });
      } else {
        elements.push({
          kind: 'RLC',
          orientation,
          connection: series ? 'parallel' : 'series',
          l,
          c,
        });
      }
    }
  }
  // The dual (shunt-first) prototype terminates in a conductance.
  const ratio = Math.sqrt(g[order]!);
  const turns = first === 'series' ? ratio : 1 / ratio;
  if (turns !== 1) elements.push({ kind: 'transformer', n: turns });
  const ladder: Ladder = { frequency: f0, z0, load: complex(z0), elements: elements.reverse() };
  const plane = roots(spec, width);
  if (
    !Number.isFinite(span[1]) ||
    !(span[0] > 0 && span[0] < span[1]) ||
    !Number.isFinite(plane.gainDb) ||
    plane.poles.some((p) => !(p.re < 0 && Number.isFinite(cabs(p)))) ||
    ![
      turns,
      ...elements.flatMap((el) =>
        el.kind === 'L' || el.kind === 'C' ? [el.value] : el.kind === 'RLC' ? [el.l!, el.c!] : [],
      ),
    ].every((v) => v > 0 && Number.isFinite(v))
  ) {
    throw new RangeError('The specified values exceed the numerical range.');
  }
  // Refuse a numerically unresolved network rather than presenting an
  // attractive response that its own component values cannot reproduce.
  const expected = response === 'butterworth' ? 1 / Math.SQRT2 : 10 ** (-rippleDb / 20);
  for (const f of hasTwoEdges(shape) ? [edge, upperEdge!] : [edge]) {
    const transmission = evaluateAt(ladder, f, ladder.load, { arcSteps: 0 }).s21.mag;
    if (!Number.isFinite(transmission) || Math.abs(transmission - expected) > 1e-7) {
      throw new RangeError('The ladder cannot resolve these edges at numerical precision.');
    }
  }
  return { spec, ladder, span, turns, ...plane };
}
