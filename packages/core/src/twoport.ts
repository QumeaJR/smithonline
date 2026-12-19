/**
 * Two-port S-parameter analysis on the Smith chart: stability (K, Delta, mu),
 * gains (MAG, MSG, simultaneous conjugate match) and the circle families the
 * original draws: input and output stability, operating and available power
 * gain, unilateral gain, and noise figure.
 *
 * Formulas follow Gonzalez, "Microwave Transistor Amplifiers", and HP
 * application note 95-1; see docs/01-original-analysis.md section 6.
 * All gains are linear unless the name says dB.
 */
import { cabs, cmul, complex, conj, csub, cadd, cscale, type Complex } from './complex.js';

export interface SParameters {
  readonly s11: Complex;
  readonly s12: Complex;
  readonly s21: Complex;
  readonly s22: Complex;
}

export interface NoiseParameters {
  /** Minimum noise figure, dB. */
  readonly nfMinDb: number;
  /** Source reflection coefficient for minimum noise. */
  readonly gammaOpt: Complex;
  /** Equivalent noise resistance normalized to Z0 (rn = Rn / Z0). */
  readonly rn: number;
}

/** A circle in the reflection-coefficient plane. */
export interface Circle {
  readonly center: Complex;
  readonly radius: number;
}

export function dbToLinear(db: number): number {
  return 10 ** (db / 10);
}

export function linearToDb(x: number): number {
  return 10 * Math.log10(x);
}

export interface Stability {
  /** Rollett stability factor. */
  readonly k: number;
  /** Numerator of K before dividing by 2 |S12 S21|, finite even at zero feedback. */
  readonly gainNumerator: number;
  readonly delta: Complex;
  readonly deltaMag: number;
  /** B1 = 1 + |S11|^2 - |S22|^2 - |Delta|^2; B1 > 0 selects the minus root of the conjugate match. */
  readonly b1: number;
  /** Edwards and Sinsky mu (source side) and mu prime (load side); > 1 means unconditionally stable. */
  readonly mu: number;
  readonly muPrime: number;
  readonly unconditionallyStable: boolean;
}

/**
 * K, mu and mu prime within this of 1 are 1. A lossless two-port has K = mu
 * = 1 exactly; computed from its S-parameters they come out a few units of
 * rounding either side, and the side decides between "unconditionally
 * stable" and "potentially unstable" and whether MAG exists. A real device
 * this close to the boundary is on it for every practical purpose.
 */
export const STABILITY_UNITY_TOLERANCE = 1e-9;

/** v, or exactly 1 when v is within STABILITY_UNITY_TOLERANCE of 1. */
export function snapToUnity(v: number): number {
  return Math.abs(v - 1) < STABILITY_UNITY_TOLERANCE ? 1 : v;
}

export function stability(s: SParameters): Stability {
  const product = cmul(s.s12, s.s21);
  const diagonal = cmul(s.s11, s.s22);
  const delta = csub(diagonal, product);
  const deltaMag = cabs(delta);
  const m11 = cabs(s.s11) ** 2;
  const m22 = cabs(s.s22) ** 2;
  const m1221 = cabs(product);
  // Expand |Delta|² so a unilateral device gives (1 - |S11|²)(1 - |S22|²) directly.
  const gainNumerator =
    (1 - m11) * (1 - m22) + m1221 ** 2 - 2 * (diagonal.re * product.re + diagonal.im * product.im);
  const k = snapToUnity(gainNumerator / (2 * m1221));
  const b1 = 1 + m11 - m22 - deltaMag * deltaMag;
  const mu = snapToUnity((1 - m11) / (cabs(csub(s.s22, cmul(delta, conj(s.s11)))) + m1221));
  const muPrime = snapToUnity((1 - m22) / (cabs(csub(s.s11, cmul(delta, conj(s.s22)))) + m1221));
  return {
    k,
    gainNumerator,
    delta,
    deltaMag,
    b1,
    mu,
    muPrime,
    unconditionallyStable: k > 1 && deltaMag < 1,
  };
}

export interface StabilityCircle extends Circle {
  readonly kind: 'circle';
  readonly stableInside: boolean;
  /** Distance to centre minus radius, evaluated without cancellation. */
  readonly reach: number;
}

/** A line has a unit normal pointing out of the stable half-plane.
 * Stable iff Re(conj(normal) Gamma) < offset. With no feedback the
 * reflection at the other port is independent of the termination. */
export type StabilityBoundary =
  | StabilityCircle
  | { readonly kind: 'line'; readonly normal: Complex; readonly offset: number }
  | { readonly kind: 'constant'; readonly stable: boolean };

function stabilityBoundary(s: SParameters, near: Complex, far: Complex): StabilityBoundary {
  const product = cmul(s.s12, s.s21);
  const p = cabs(product);
  if (p === 0) return { kind: 'constant', stable: cabs(far) < 1 };
  // |1 - near Gamma|² - |far - Delta Gamma|² > 0 is the stable region.
  // A |Gamma|² - 2 Re(C Gamma) + B > 0 has a straight boundary for A = 0.
  const delta = csub(cmul(near, far), product);
  const c = csub(near, cmul(delta, conj(far)));
  const a = cabs(near) ** 2 - cabs(delta) ** 2;
  if (a === 0) {
    const magC = cabs(c);
    const b = 1 - cabs(far) ** 2;
    if (magC === 0) return { kind: 'constant', stable: b > 0 };
    return { kind: 'line', normal: cscale(conj(c), 1 / magC), offset: b / (2 * magC) };
  }
  return {
    kind: 'circle',
    center: cscale(conj(c), 1 / a),
    radius: p / Math.abs(a),
    stableInside: a < 0,
    // |C|² - P² = A B. Keep the intercept accurate for nearly straight boundaries.
    reach: (Math.sign(a) * (1 - cabs(far) ** 2)) / (cabs(c) + p),
  };
}

/** Source terminations on which |Gamma_out| = 1. */
export function sourceStabilityCircle(s: SParameters): StabilityBoundary {
  return stabilityBoundary(s, s.s11, s.s22);
}

/** Load terminations on which |Gamma_in| = 1. */
export function loadStabilityCircle(s: SParameters): StabilityBoundary {
  return stabilityBoundary(s, s.s22, s.s11);
}

/** Maximum stable gain |S21 / S12|, linear. */
export function msg(s: SParameters): number {
  return cabs(s.s21) / cabs(s.s12);
}

/**
 * Maximum available gain. Rationalize K - sqrt(K² - 1) and cancel the
 * product |S12 S21| before division. This also gives the unilateral limit.
 * At K = 1 retain the limiting MAG = MSG on the stable branch.
 */
export function mag(s: SParameters, st = stability(s)): number {
  if (st.k === 1 && snapToUnity(st.deltaMag) <= 1) return msg(s);
  if (!st.unconditionallyStable) return NaN;
  const d = st.gainNumerator;
  const twiceP = 2 * cabs(cmul(s.s12, s.s21));
  return (2 * cabs(s.s21) ** 2) / (d + Math.sqrt(Math.max(0, (d - twiceP) * (d + twiceP))));
}

/** MAG in dB, or the conventional MSG reference for K < 1. */
export function gmaxDb(s: SParameters): number {
  const st = stability(s);
  return linearToDb(st.k < 1 && Number.isFinite(st.k) ? msg(s) : mag(s, st));
}

export interface ConjugateMatch {
  readonly gammaSource: Complex;
  readonly gammaLoad: Complex;
}

/** Simultaneous conjugate match, defined for an unconditionally stable device (K > 1). */
export function conjugateMatch(s: SParameters): ConjugateMatch | null {
  const st = stability(s);
  if (!st.unconditionallyStable) return null;
  const c1 = csub(s.s11, cmul(st.delta, conj(s.s22)));
  const c2 = csub(s.s22, cmul(st.delta, conj(s.s11)));
  const b2 = 1 + cabs(s.s22) ** 2 - cabs(s.s11) ** 2 - st.deltaMag ** 2;
  const root = (b: number, c: Complex): Complex => {
    const disc = Math.max(b * b - 4 * cabs(c) ** 2, 0);
    // B is positive on the stable branch. Rationalizing the smaller
    // root avoids cancellation for small C and also covers C = 0.
    return cscale(conj(c), 2 / (b + Math.sqrt(disc)));
  };
  return { gammaSource: root(st.b1, c1), gammaLoad: root(b2, c2) };
}

/**
 * Operating power gain circle in the load plane for Gp (linear):
 * gp = Gp / |S21|^2, C2 = S22 - Delta conj(S11).
 */
export function operatingGainCircle(s: SParameters, gpLinear: number): Circle {
  const st = stability(s);
  const gp = gpLinear / cabs(s.s21) ** 2;
  const c2 = csub(s.s22, cmul(st.delta, conj(s.s11)));
  const m1221 = cabs(cmul(s.s12, s.s21));
  const denom = 1 + gp * (cabs(s.s22) ** 2 - st.deltaMag ** 2);
  const center = cscale(conj(c2), gp / denom);
  const radius =
    Math.sqrt(Math.max(1 - st.gainNumerator * gp + gp * gp * m1221 * m1221, 0)) / Math.abs(denom);
  return { center, radius };
}

/**
 * Available power gain circle in the source plane for Ga (linear):
 * ga = Ga / |S21|^2, C1 = S11 - Delta conj(S22).
 */
export function availableGainCircle(s: SParameters, gaLinear: number): Circle {
  const st = stability(s);
  const ga = gaLinear / cabs(s.s21) ** 2;
  const c1 = csub(s.s11, cmul(st.delta, conj(s.s22)));
  const m1221 = cabs(cmul(s.s12, s.s21));
  const denom = 1 + ga * (cabs(s.s11) ** 2 - st.deltaMag ** 2);
  const center = cscale(conj(c1), ga / denom);
  const radius =
    Math.sqrt(Math.max(1 - st.gainNumerator * ga + ga * ga * m1221 * m1221, 0)) / Math.abs(denom);
  return { center, radius };
}

export interface UnilateralGain {
  /** Gs,max = 1 / (1 - |S11|^2), Gl,max = 1 / (1 - |S22|^2), G0 = |S21|^2, all linear. */
  readonly gsMax: number;
  readonly glMax: number;
  readonly g0: number;
  /** Maximum unilateral transducer gain, linear. */
  readonly gtuMax: number;
  /** Unilateral figure of merit U and the error bounds of the unilateral approximation, linear. */
  readonly u: number;
  readonly errorLow: number;
  readonly errorHigh: number;
}

export function unilateralGain(s: SParameters): UnilateralGain {
  const m11 = cabs(s.s11) ** 2;
  const m22 = cabs(s.s22) ** 2;
  const gsMax = 1 / (1 - m11);
  const glMax = 1 / (1 - m22);
  const g0 = cabs(s.s21) ** 2;
  const u = (cabs(s.s11) * cabs(s.s22) * cabs(s.s12) * cabs(s.s21)) / ((1 - m11) * (1 - m22));
  return {
    gsMax,
    glMax,
    g0,
    gtuMax: gsMax * g0 * glMax,
    u,
    errorLow: 1 / (1 + u) ** 2,
    errorHigh: 1 / (1 - u) ** 2,
  };
}

/**
 * Unilateral constant gain circle for the source (`plane` 'source', uses S11)
 * or the load ('load', uses S22). `gLinear` is Gs or Gl, at most Gs,max or Gl,max.
 */
export function unilateralGainCircle(
  s: SParameters,
  plane: 'source' | 'load',
  gLinear: number,
): Circle {
  const sii = plane === 'source' ? s.s11 : s.s22;
  const m = cabs(sii) ** 2;
  const g = gLinear * (1 - m); // normalized gain g = G / G_max
  const denom = 1 - m * (1 - g);
  return {
    center: cscale(conj(sii), g / denom),
    radius: (Math.sqrt(Math.max(1 - g, 0)) * (1 - m)) / denom,
  };
}

/** Noise figure at a source reflection coefficient, dB. */
export function noiseFigureDb(n: NoiseParameters, gammaSource: Complex): number {
  const fmin = dbToLinear(n.nfMinDb);
  const d = cabs(csub(gammaSource, n.gammaOpt)) ** 2;
  const f =
    fmin +
    (4 * n.rn * d) / ((1 - cabs(gammaSource) ** 2) * cabs(cadd(complex(1), n.gammaOpt)) ** 2);
  return linearToDb(f);
}

/**
 * Constant noise figure circle for `nfDb` (must be at or above NFmin):
 * N = (F - Fmin) |1 + Gamma_opt|^2 / (4 rn), centre Gamma_opt / (1 + N),
 * radius sqrt(N^2 + N (1 - |Gamma_opt|^2)) / (1 + N).
 */
export function noiseCircle(n: NoiseParameters, nfDb: number): Circle {
  const f = dbToLinear(nfDb);
  const fmin = dbToLinear(n.nfMinDb);
  const big = (Math.max(f - fmin, 0) * cabs(cadd(complex(1), n.gammaOpt)) ** 2) / (4 * n.rn);
  const gm = cabs(n.gammaOpt) ** 2;
  return {
    center: cscale(n.gammaOpt, 1 / (1 + big)),
    radius: Math.sqrt(big * big + big * (1 - gm)) / (1 + big),
  };
}
