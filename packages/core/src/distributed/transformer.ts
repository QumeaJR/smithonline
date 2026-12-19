/**
 * Multi-section quarter-wave transformers. Use lossless wave synthesis for
 * the lines. Retain the small-reflection design (Pozar, sections 5.6 and
 * 5.7) for the textbook bandwidth and peak mismatch comparison.
 */
import { cinv, csqrt, cabs, cadd, cdiv, cmul, complex, csub, type Complex } from '../complex.js';
import type { LineElement } from '../elements.js';

export type TransformerType = 'binomial' | 'chebyshev';

export const MAX_TRANSFORMER_SECTIONS = 6;

export interface TransformerOptions {
  readonly type: TransformerType;
  /** Centre frequency, Hz: every section is a quarter wave here. */
  readonly frequency: number;
  /**
   * Largest reflection magnitude allowed in the band, 0 to 1. The bandwidth
   * uses this limit. The Chebyshev peaks are at tanh(gammaMax). Default 0.05.
   */
  readonly gammaMax?: number;
  /** The same limit as a passband insertion-loss ripple in dB; overrides gammaMax. */
  readonly rippleDb?: number;
}

export interface TransformerDesign {
  readonly type: TransformerType;
  readonly sections: number;
  /** Section impedances, ohm, load side first. */
  readonly impedances: readonly number[];
  /** The reflection level the bandwidth and the Chebyshev ripple refer to. */
  readonly gammaMax: number;
  /** Design parameter. Even-order Chebyshev ripple is tanh(designGamma). */
  readonly designGamma: number;
  /**
   * Fractional bandwidth (delta f / f0) around f0 over which |Gamma| of the
   * built lines stays at or below gammaMax; 0 when |Gamma| at f0 is already
   * above it, null when it never leaves the limit (the step is that small).
   */
  readonly bandwidth: number | null;
  /** The same bandwidth by the small-reflection theory (the textbook figure). */
  readonly theoryBandwidth: number | null;
  /** The highest |Gamma| of the textbook design inside its theory band; near gammaMax when the theory holds. */
  readonly peakGamma: number;
  /** |Gamma| of the built lines at f0: 0, or the ripple for an even-order Chebyshev. */
  readonly centreGamma: number;
  /** Quarter-wave lines at the centre frequency, load side first, ready for the ladder. */
  readonly elements: readonly LineElement[];
}

/** |Gamma| of a passband insertion-loss ripple in dB: 1 - |Gamma|^2 = 10^(-dB / 10). */
export function gammaFromRippleDb(db: number): number {
  return Math.sqrt(1 - 10 ** (-db / 10));
}

/** Insertion-loss ripple in dB of a reflection magnitude. */
export function rippleDbFromGamma(gamma: number): number {
  return -10 * Math.log10(1 - gamma * gamma);
}

/** Chebyshev polynomial T_n(x) for any real x. */
export function chebyshevT(n: number, x: number): number {
  if (Math.abs(x) <= 1) return Math.cos(n * Math.acos(x));
  const t = Math.cosh(n * Math.acosh(Math.abs(x)));
  return x < 0 && n % 2 === 1 ? -t : t;
}

function binomial(n: number, k: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/**
 * The cosine coefficients a_k of T_N(s cos theta) = sum a_k cos(k theta), by
 * sampling the polynomial: it is a cosine series of degree N, so 4N + 4
 * points recover it exactly up to rounding.
 */
function chebyshevCosineSeries(n: number, s: number): number[] {
  const m = 4 * n + 4;
  const out: number[] = [];
  for (let k = 0; k <= n; k++) {
    let sum = 0;
    for (let j = 0; j < m; j++) {
      const th = (2 * Math.PI * j) / m;
      sum += chebyshevT(n, s * Math.cos(th)) * Math.cos(k * th);
    }
    out.push(((k === 0 ? 1 : 2) * sum) / m);
  }
  return out;
}

function checkTransformer(z0: number, zl: number, sections: number, gammaMax: number): void {
  if (!(z0 > 0) || !Number.isFinite(z0)) throw new RangeError('Z0 must be a positive number.');
  if (!(zl > 0) || !Number.isFinite(zl)) throw new RangeError('ZL must be a positive number.');
  if (!Number.isInteger(sections) || sections < 1 || sections > MAX_TRANSFORMER_SECTIONS) {
    throw new RangeError(`The number of sections must be 1 to ${MAX_TRANSFORMER_SECTIONS}.`);
  }
  if (!(gammaMax > 0) || !(gammaMax < 1)) {
    throw new RangeError('The maximum reflection must lie between 0 and 1.');
  }
}

/** The section reflections Gamma_0 .. Gamma_N, source side first, and the band edge theta_m. */
function reflections(
  type: TransformerType,
  n: number,
  gamma0: number,
  gammaMax: number,
): { readonly gammas: number[]; readonly thetaM: number | null } {
  const mag = Math.abs(gamma0);
  if (type === 'binomial') {
    // Gamma(theta) = A (1 + exp(-2 j theta))^N with 2^N A = Gamma(0).
    const a = gamma0 / 2 ** n;
    const gammas = Array.from({ length: n + 1 }, (_, k) => a * binomial(n, k));
    const c = mag > 0 ? (gammaMax / mag) ** (1 / n) : Infinity;
    return { gammas, thetaM: c < 1 ? Math.acos(c) : null };
  }
  // Gamma(theta) exp(j N theta) = A T_N(sec(theta_m) cos theta) with A T_N(sec theta_m) = Gamma(0).
  // A step already inside the limit has nothing to ripple; the binomial split keeps it matched at f0.
  const ratio = mag / gammaMax;
  if (!(ratio > 1))
    return { gammas: reflections('binomial', n, gamma0, gammaMax).gammas, thetaM: null };
  const s = Math.cosh(Math.acosh(ratio) / n);
  const a = gamma0 / chebyshevT(n, s);
  const series = chebyshevCosineSeries(n, s);
  // 2 sum_{k < N/2} Gamma_k cos((N - 2k) theta) + Gamma_{N/2} (N even) = A T_N(...).
  const gammas = Array.from({ length: n + 1 }, (_, k) => {
    const order = Math.abs(n - 2 * k);
    const coefficient = series[order] ?? 0;
    return order === 0 ? a * coefficient : (a * coefficient) / 2;
  });
  return { gammas, thetaM: Math.acos(1 / s) };
}

/**
 * |Gamma| towards a z0 source of the quarter-wave cascade (impedances
 * normalized to z0, source side first) on the normalized load, at x = f / f0.
 */
function cascadeGamma(fromSource: readonly number[], load: number, x: number): number {
  const t = Math.tan((Math.PI / 2) * x);
  let z: Complex = complex(load);
  for (let k = fromSource.length - 1; k >= 0; k--) {
    const zc = complex(fromSource[k] as number);
    // Zin = Zc (Z + j Zc t) / (Zc + j Z t)
    z = cmul(zc, cdiv(cadd(z, cmul(zc, complex(0, t))), cadd(zc, cmul(z, complex(0, t)))));
  }
  return cabs(cdiv(csub(z, complex(1)), cadd(z, complex(1))));
}

/** The normalized section impedances, source side first, and the theory band edge. */
function synthesize(
  type: TransformerType,
  n: number,
  gamma0: number,
  gammaMax: number,
): { readonly normalized: number[]; readonly thetaM: number | null } {
  const { gammas, thetaM } = reflections(type, n, gamma0, gammaMax);
  // Z_{n+1} = Z_n exp(2 Gamma_n), from the source; the last step reaches ZL.
  const normalized: number[] = [];
  let lnz = 0;
  for (let k = 0; k < n; k++) {
    lnz += 2 * (gammas[k] as number);
    normalized.push(Math.exp(lnz));
  }
  return { normalized, thetaM };
}

/**
 * Exact synthesis of N lossless equal-length lines. With q = exp(-2j theta),
 * write the input reflection as B(q)/A(q). For symmetric junction steps the
 * numerator after removal of its linear phase is a real polynomial P(cos theta).
 * Losslessness gives |A|^2 = 1 + P^2 and P(1) = sinh(log(ZL/Z0)/2).
 *
 * Choose P = D cos^N(theta) or epsilon T_N(s cos theta). The same cosine
 * coefficients used by the textbook approximation now specify the numerator,
 * not the junction reflections. Keep the existing Chebyshev centre convention
 * |Gamma| = tanh(gammaMax) at even orders, just inside the specified limit.
 */
function waveSections(type: TransformerType, n: number, gamma0: number, gammaMax: number) {
  const d = Math.sinh(Math.abs(gamma0));
  const limit = gammaMax / Math.sqrt((1 - gammaMax) * (1 + gammaMax));
  const ripple = Math.sinh(gammaMax);
  const equalRipple = type === 'chebyshev' && d > limit;
  const s = equalRipple ? Math.cosh(Math.acosh(d / ripple) / n) : 1;
  const shape = equalRipple ? 'chebyshev' : 'binomial';
  let b = reflections(shape, n, d, ripple).gammas;

  // Factor 1 + P^2. Each root x of P(x) = ±j in the upper half-plane
  // gives one denominator factor (1 - r q) with |r| < 1. Pair conjugates
  // for real coefficients. Only the first quadrant and imaginary axis remain.
  const u = Math.asinh(1 / ripple) / n;
  const radius = d ** (-1 / n);
  const major = equalRipple ? Math.cosh(u) / s : radius;
  const minor = equalRipple ? Math.sinh(u) / s : radius;
  let a = [1];
  for (let k = 0; k < Math.ceil(n / 2); k++) {
    const angle = ((k + 0.5) * Math.PI) / n;
    const axis = 2 * k + 1 === n;
    const x = complex(axis ? 0 : Math.cos(angle) * major, Math.sin(angle) * minor);
    const root = cadd(x, csqrt(csub(cmul(x, x), complex(1))));
    const r = cinv(cmul(root, root));
    const factor = axis ? [1, -r.re] : [1, -2 * r.re, r.re ** 2 + r.im ** 2];
    const next = new Array<number>(a.length + factor.length - 1).fill(0);
    for (const [i, v] of a.entries())
      for (const [j, w] of factor.entries()) next[i + j] = next[i + j]! + v * w;
    a = next;
  }
  // Normalize at q = -1 (centre) to avoid subtracting large terms at DC.
  const centre = equalRipple && n % 2 === 0 ? ripple : 0;
  const scale = Math.hypot(1, centre) / a.reduceRight((acc, v) => v - acc, 0);
  a = a.map((v) => v * scale);

  // Strip the first junction rho = B(0)/A(0). The remaining reflection is
  // (B - rho A) / (q (A - rho B)). Symmetry fixes the other half exactly.
  const normalized = new Array<number>(n).fill(Math.exp(gamma0));
  let logZ = 0;
  for (let k = 0; k < Math.floor(n / 2); k++) {
    const rho = b[0]! / a[0]!;
    if (!(rho > 0 && rho < 1)) throw new RangeError('Cannot resolve the transformer impedances.');
    logZ += Math.sign(gamma0) * 2 * Math.atanh(rho);
    normalized[k] = Math.exp(logZ);
    normalized[n - 1 - k] = Math.exp(2 * gamma0 - logZ);
    if (k + 1 === Math.floor(n / 2)) break;
    const next = a.slice(0, -1).map((v, i) => v - rho * b[i]!);
    b = b.slice(1).map((v, i) => v - rho * a[i + 1]!);
    a = next;
  }

  // The first crossing lies outside the last ripple peak. Solving for
  // cos(theta) also resolves an edge arbitrarily close to DC.
  const edge = equalRipple ? Math.cosh(Math.acosh(limit / ripple) / n) / s : (limit / d) ** (1 / n);
  const bandwidth = d <= limit ? null : (4 / Math.PI) * Math.asin(Math.min(1, edge));
  return { normalized, bandwidth };
}

/**
 * A binomial or Chebyshev transformer of 1 to 6 quarter-wave sections from
 * a real load ZL to a real source Z0. The impedances come back load side
 * first, as the ladder runs.
 */
export function multisectionTransformer(
  z0: number,
  zl: number,
  sections: number,
  options: TransformerOptions,
): TransformerDesign {
  const gammaMax =
    options.rippleDb !== undefined
      ? gammaFromRippleDb(options.rippleDb)
      : (options.gammaMax ?? 0.05);
  checkTransformer(z0, zl, sections, gammaMax);
  if (!(options.frequency > 0) || !Number.isFinite(options.frequency)) {
    throw new RangeError('The centre frequency must be a positive number.');
  }
  // Logarithms of each impedance, so a quotient that over- or underflows never forms.
  const gamma0 = (Math.log(zl) - Math.log(z0)) / 2;
  const plain = synthesize(options.type, sections, gamma0, gammaMax);
  const thetaM = plain.thetaM;
  const fromPlain = plain.normalized.map((r) => r * z0);
  const load = Math.exp(2 * gamma0);
  if (
    !fromPlain.every((zc) => zc > 0 && Number.isFinite(zc)) ||
    !(load > 0 && Number.isFinite(load))
  ) {
    throw new RangeError('The impedance step is too large for a transformer.');
  }
  const theoryBandwidth = thetaM === null ? null : 2 - (4 * thetaM) / Math.PI;
  // The worst |Gamma| of the textbook design inside its band (the whole band when it has no edge).
  const half = theoryBandwidth === null ? 1 : theoryBandwidth / 2;
  let peakGamma = 0;
  for (let i = 0; i <= 400; i++) {
    peakGamma = Math.max(peakGamma, cascadeGamma(plain.normalized, load, 1 - (half * i) / 400));
  }
  const { normalized, bandwidth } =
    gamma0 === 0
      ? { normalized: plain.normalized, bandwidth: null }
      : waveSections(options.type, sections, gamma0, gammaMax);
  const centreGamma = cascadeGamma(normalized, load, 1);
  const impedances = normalized.map((r) => r * z0).reverse();
  if (
    !impedances.every((v) => Number.isFinite(v) && v > 0) ||
    !(centreGamma <= gammaMax) ||
    (bandwidth !== null &&
      !(Math.abs(cascadeGamma(normalized, load, 1 - bandwidth / 2) - gammaMax) <= 1e-9))
  ) {
    throw new RangeError('Cannot resolve the transformer band at this impedance step.');
  }
  return {
    type: options.type,
    sections,
    impedances,
    gammaMax,
    designGamma: gammaMax,
    bandwidth,
    theoryBandwidth,
    peakGamma,
    centreGamma,
    elements: impedances.map((zc) => ({
      kind: 'line',
      z0: zc,
      length: 0.25,
      refFrequency: options.frequency,
      er: 1,
      alphaDbPerM: 0,
    })),
  };
}
