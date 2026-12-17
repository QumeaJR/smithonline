import {
  evaluateAt,
  measuredLoadInfo,
  usableBandwidth,
  vswrTowards,
  viaInductanceOf,
  type Complex,
  type Ladder,
  type LoadModel,
  type UsableBandwidth,
} from '@smithonline/core';

/** VSWR limit the usable bandwidth is measured against until the user changes it. */
export const DEFAULT_VSWR_LIMIT = 2;

/**
 * Usable bandwidth of a ladder about its design frequency, with VSWR referred
 * to the target when one is given (the design's own: what Tolerance, the next
 * steps and "a match lands" judge against), else to the ladder's Z0. With a measured `load` (a model across frequency) the load is
 * read per frequency and the search stays inside the measured data (the
 * fitted model's 5 percent past it is an extrapolation, not a measurement, so
 * it is not reported as band): an open edge then means the band reaches the
 * end of the data, and the edges and span are clamped to it.
 */
export function ladderBandwidth(
  ladder: Ladder,
  limit: number,
  load: LoadModel = ladder.load,
  target: Complex | null = null,
): UsableBandwidth | null {
  const vswrAt = (f: number): number => {
    const z = typeof load === 'function' ? load(f) : load;
    const r = evaluateAt(ladder, f, z, { arcSteps: 0 });
    if (target) return vswrTowards(r.zin, target);
    return r.info[r.info.length - 1]?.vswr ?? Infinity;
  };
  // Probe each explicit LC resonance, even if a narrow stop band would
  // fit entirely between consecutive grid samples. Coupling and loading
  // can move the true peak, so this remains a sampled estimate.
  const checkpoints: number[] = [];
  const resonance = (l: number, c: number): void => {
    if (l > 0 && c > 0) checkpoints.push(1 / (2 * Math.PI * Math.sqrt(l * c)));
  };
  for (const el of ladder.elements) {
    if (el.kind === 'RLC') resonance(el.l ?? 0, el.c ?? 0);
    if (el.kind === 'L') resonance(el.value, el.parasitics?.cp ?? 0);
    if (el.kind === 'C') resonance((el.parasitics?.esl ?? 0) + viaInductanceOf(el), el.value);
  }
  const info = measuredLoadInfo(load);
  if (!info) return usableBandwidth(vswrAt, ladder.frequency, limit, { checkpoints });
  const [lo, hi] = info.band;
  // The design frequency outside the data: no band can be read from it.
  if (!(ladder.frequency >= lo && ladder.frequency <= hi)) return null;
  // A centre on the edge of the range: a hair inside it, so the search has room on that side.
  return usableBandwidth(vswrAt, ladder.frequency, limit, {
    checkpoints,
    min: Math.min(lo, ladder.frequency * (1 - 1e-12)),
    max: Math.max(hi, ladder.frequency * (1 + 1e-12)),
  });
}
