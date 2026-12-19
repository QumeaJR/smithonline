/**
 * Usable bandwidth: the span around the working frequency over which VSWR
 * stays inside a limit, which for a matching network is the question right
 * after "does it match".
 *
 * Portions derived from QuickSmith-Web, copyright 2017 Nathan Iyer, MIT license
 * (engine.js bandwidth and edge, commit ca1b69e612f3e7c753591e2a09c38e19110136ef):
 * walk outwards from the centre in coarse steps until the limit is crossed,
 * then bisect each edge. The search function is passed in, so the same code
 * serves any network; the app builds it from the ladder.
 *
 * Differences from the original: frequencies are in hertz, the result says
 * whether an edge ran into the end of the search range (the true edge lies
 * beyond it), and a non-finite VSWR counts as outside the limit.
 */

export interface UsableBandwidth {
  /** Lower band edge, Hz. */
  readonly low: number;
  /** Upper band edge, Hz. */
  readonly high: number;
  /** high - low, Hz. */
  readonly span: number;
  /** True when VSWR is still inside the limit at the lowest frequency searched. */
  readonly lowOpen: boolean;
  /** True when VSWR is still inside the limit at the highest frequency searched. */
  readonly highOpen: boolean;
}

export interface BandwidthOptions {
  /** Lowest frequency searched, Hz. Default centre / 8. */
  readonly min?: number;
  /** Highest frequency searched, Hz. Default centre * 8. */
  readonly max?: number;
  /**
   * Fixed steps from the centre to each end. Omit for the default grid of
   * 200 intervals with up to eight subdivisions each for fractional resolution.
   */
  readonly steps?: number;
  /** Additional probe frequencies in Hz, e.g. known resonances. */
  readonly checkpoints?: readonly number[];
  /** Bisection steps per edge. Default 30. */
  readonly bisections?: number;
}

interface Edge {
  readonly f: number;
  readonly open: boolean;
}

/** Walk from `from` towards `towards` until the limit breaks, then bisect. */
function edge(
  vswrAt: (f: number) => number,
  from: number,
  towards: number,
  limit: number,
  fixedSteps: number | undefined,
  bisections: number,
  checkpoints: readonly number[],
): Edge {
  if (from === towards) return { f: from, open: true };
  const steps = fixedSteps ?? 200;
  let inside = from;
  let outside = NaN;
  // Merge the extra probes with the uniform grid in travel order so we
  // always bisect the first observed break on each side of the centre.
  const direction = Math.sign(towards - from);
  const extra = checkpoints
    .filter((f) => (f - from) * direction > 0 && (towards - f) * direction > 0)
    .sort((a, b) => direction * (a - b));
  let next = 0;
  walk: for (let i = 1; i <= steps;) {
    const grid = i === steps ? towards : from + (towards - from) * (i / steps);
    const probe = extra[next];
    let f = grid;
    if (probe !== undefined && (grid - probe) * direction > 0) {
      f = probe;
      next++;
    } else i++;
    if (f === inside) continue;
    // The old upper grid jumped 3.5% of the centre frequency at a time.
    // Aim for <= 0.5% locally while bounding work on very wide searches.
    const start = inside;
    const intervals =
      fixedSteps === undefined
        ? Math.min(8, Math.ceil(Math.abs(f - start) / Math.min(f, start) / 0.005))
        : 1;
    for (let j = 1; j <= intervals; j++) {
      const sample = j === intervals ? f : start + (f - start) * (j / intervals);
      if (!(vswrAt(sample) <= limit)) {
        outside = sample;
        break walk;
      }
      inside = sample;
    }
  }
  // Still inside at the end of the range.
  if (Number.isNaN(outside)) return { f: towards, open: true };
  for (let j = 0; j < bisections; j++) {
    const mid = inside + (outside - inside) / 2;
    if (mid === inside || mid === outside) break;
    if (vswrAt(mid) <= limit) inside = mid;
    else outside = mid;
  }
  return { f: inside, open: false };
}

/**
 * The band around `centre` where `vswrAt(f) <= limit`. Null when the centre
 * frequency itself is outside the limit (or the limit is not above 1, or the
 * centre is not a positive frequency). Explicit limits must define a finite
 * positive interval containing the centre. Either endpoint can be the centre.
 * Only omitted bounds get defaults. Invalid intervals return null before sampling.
 */
export function usableBandwidth(
  vswrAt: (f: number) => number,
  centre: number,
  limit: number,
  options: BandwidthOptions = {},
): UsableBandwidth | null {
  if (!(centre > 0) || !Number.isFinite(centre) || !(limit > 1) || !Number.isFinite(limit)) {
    return null;
  }
  const { min: lowest = centre / 8, max: highest = centre * 8 } = options;
  if (!(
    lowest > 0 &&
    lowest <= centre &&
    centre <= highest &&
    lowest < highest &&
    Number.isFinite(highest)
  ))
    return null;
  const steps = Number.isFinite(options.steps)
    ? Math.max(1, Math.floor(options.steps as number))
    : undefined;
  const bisections = Number.isFinite(options.bisections)
    ? Math.max(1, Math.floor(options.bisections as number))
    : 30;
  if (!(vswrAt(centre) <= limit)) return null;
  const checkpoints = options.checkpoints ?? [];
  const low = edge(vswrAt, centre, lowest, limit, steps, bisections, checkpoints);
  const high = edge(vswrAt, centre, highest, limit, steps, bisections, checkpoints);
  return {
    low: low.f,
    high: high.f,
    span: high.f - low.f,
    lowOpen: low.open,
    highOpen: high.open,
  };
}
