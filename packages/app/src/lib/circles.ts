import {
  availableGainCircle,
  dbToLinear,
  loadStabilityCircle,
  noiseCircle,
  operatingGainCircle,
  sourceStabilityCircle,
  unilateralGain,
  unilateralGainCircle,
  type Circle,
  type StabilityBoundary,
  type StabilityCircle,
  type Complex,
  cargDeg,
} from '@smithonline/core';
import { fmtNum } from './format';
import type { Design, GainCircleType } from './design';

export type ChartCircleKind = 'stability' | 'gain' | 'noise';

/** One circle ready to draw, with the label the chart shows next to it. */
export type ChartCircle = { readonly label: string } & (
  | { readonly kind: Exclude<ChartCircleKind, 'stability'>; readonly circle: Circle }
  | { readonly kind: 'stability'; readonly circle: StabilityCircle }
  | { readonly kind: 'stability'; readonly line: Extract<StabilityBoundary, { kind: 'line' }> }
);

export function stableSide(c: StabilityBoundary): string {
  if (c.kind === 'circle') return c.stableInside ? 'inside' : 'outside';
  if (c.kind === 'constant') return c.stable ? 'everywhere' : 'nowhere';
  const { re, im } = c.normal;
  if (Math.abs(c.offset) > 1) return c.offset > 0 ? 'throughout the chart' : 'off the chart';
  if (im === 0 || re === 0) {
    const sign = im === 0 ? re : im;
    return `${im === 0 ? 'Re' : 'Im'} Γ ${sign > 0 ? '<' : '>'} ${fmtNum(c.offset * sign, 4)}`;
  }
  return `towards ${fmtNum(cargDeg({ re: -re, im: -im }), 1)}°`;
}

/** Clip a straight or very large circular stability boundary to the unit disc.
 * For a circle, intersect |Γ| = 1 and |Γ - centre| = radius by subtraction.
 * Use a quadratic through the two ends and the midpoint for radii >= 50.
 * Its maximum deviation is < 3e-7. SVG arcs lose precision at large radii. */
export function stabilityPath(c: ChartCircle): { d: string; label: Complex } | null {
  if (c.kind !== 'stability') return null;
  let normal: Complex, offset: number, reach: number;
  let command = 'L';
  if ('line' in c) {
    normal = c.line.normal;
    offset = reach = c.line.offset;
  } else {
    const { center } = c.circle;
    const distance = Math.hypot(center.re, center.im);
    if (!(distance > 0)) return null;
    normal = { re: center.re / distance, im: center.im / distance };
    reach = c.circle.reach;
    offset = reach + (1 - reach ** 2) / (2 * distance);
    const control = 2 * reach - offset;
    command = `Q ${normal.re * control} ${-normal.im * control}`;
  }
  if (!(Math.abs(offset) < 1)) return null;
  const h = Math.sqrt(1 - offset ** 2);
  const x = normal.re * offset,
    y = normal.im * offset;
  const dx = -normal.im * h,
    dy = normal.re * h;
  return {
    d: `M ${x - dx} ${-y + dy} ${command} ${x + dx} ${-y - dy}`,
    label: { re: normal.re * reach, im: normal.im * reach },
  };
}

export const GAIN_TYPE_LABELS: Readonly<Record<GainCircleType, string>> = {
  available: 'Ga (source plane)',
  operating: 'Gp (load plane)',
  unilateralSource: 'Gs unilateral (source plane)',
  unilateralLoad: 'Gl unilateral (load plane)',
};

const SHORT: Readonly<Record<GainCircleType, string>> = {
  available: 'Ga',
  operating: 'Gp',
  unilateralSource: 'Gs',
  unilateralLoad: 'Gl',
};

/** All two-port circles the design asks for. Empty without device parameters. */
export function designCircles(design: Design): ChartCircle[] {
  const tp = design.twoPort;
  if (!tp) return [];
  const out: ChartCircle[] = [];
  if (design.showStability) {
    for (const [plane, c] of [
      ['in', sourceStabilityCircle(tp.s)],
      ['out', loadStabilityCircle(tp.s)],
    ] as const) {
      const label = `S ${plane}, stable ${stableSide(c)}`;
      if (c.kind === 'line') out.push({ kind: 'stability', line: c, label });
      if (c.kind === 'circle') out.push({ kind: 'stability', circle: c, label });
    }
  }
  const u = unilateralGain(tp.s);
  for (const g of design.gainCircles) {
    const lin = dbToLinear(g.gainDb);
    let circle: Circle;
    switch (g.type) {
      case 'available':
        circle = availableGainCircle(tp.s, lin);
        break;
      case 'operating':
        circle = operatingGainCircle(tp.s, lin);
        break;
      case 'unilateralSource':
        circle = unilateralGainCircle(tp.s, 'source', Math.min(lin, u.gsMax));
        break;
      case 'unilateralLoad':
        circle = unilateralGainCircle(tp.s, 'load', Math.min(lin, u.glMax));
        break;
    }
    if (Number.isFinite(circle.radius) && Number.isFinite(circle.center.re)) {
      out.push({
        kind: 'gain',
        circle,
        label: `${SHORT[g.type]} ${Number(g.gainDb.toFixed(3))} dB`,
      });
    }
  }
  if (tp.noise) {
    for (const nf of design.noiseCircles) {
      const circle = noiseCircle(tp.noise, nf);
      out.push({ kind: 'noise', circle, label: `NF ${nf} dB` });
    }
  }
  return out;
}
