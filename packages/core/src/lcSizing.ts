/** Minimum-order analog filter synthesis from insertion loss and rejection, in dB. */
import { MAX_FILTER_ORDER } from './distributed/prototype.js';
import { designLcFilter, hasTwoEdges, type LcFilter, type LcSpec } from './lcFilter.js';
import { evaluateAt } from './ladder.js';
import type { LimitArea } from './limits.js';

export interface LcRequirements extends Pick<LcSpec, 'shape' | 'response' | 'first' | 'z0'> {
  /** Frequency edges in Hz, in increasing order within each pair. */
  readonly pass: number;
  readonly stop: number;
  readonly passHigh?: number;
  readonly stopHigh?: number;
  readonly lossDb: number;
  readonly rejectionDb: number;
  /** Exclude a load-end transformer on an even-order Chebyshev I design. */
  readonly lcOnly?: boolean;
}

export interface SizedLcFilter extends LcFilter {
  readonly requirements: LcRequirements;
  readonly minimumOrder: number;
  /** Worst stopband attenuation at the requested edges, evaluated on the ladder. */
  readonly rejectionDb: number;
  readonly limits: readonly Omit<LimitArea, 'id'>[];
}

/** Return the limiting normalized stop frequency. For a two-edge
 * transformation, width is the bandwidth at the allowed passband loss.
 * Form differences before dividing to retain narrow-band precision. */
function normalizeEdges(r: LcRequirements) {
  const { pass: p, stop: s, passHigh: ph, stopHigh: sh, shape } = r;
  const paired = hasTwoEdges(shape);
  if (
    !(paired ? [p, s, ph, sh] : [p, s]).every((v) => v !== undefined && Number.isFinite(v) && v > 0)
  )
    throw new RangeError('Enter positive passband and stopband frequencies.');
  if (shape === 'lowpass' || shape === 'highpass') {
    const low = shape === 'lowpass';
    if (low ? s <= p : s >= p)
      throw new RangeError(
        low
          ? 'The stopband must start above the passband.'
          : 'The stopband must end below the passband.',
      );
    return { ratio: low ? s / p : p / s, centre: p, width: 0 };
  }
  if (ph === undefined || sh === undefined || ph <= p || sh <= s)
    throw new RangeError('Each upper frequency must exceed its lower frequency.');
  if (shape === 'bandpass') {
    if (!(s < p && ph < sh))
      throw new RangeError('Put the stopband edges outside the passband, one on each side.');
    // The two pass edges map to ±1. The closer transformed stop edge governs.
    const width = ph - p;
    const lo = (p - s) * (ph / s) + (ph - s);
    const hi = (sh - ph) * (p / sh) + (sh - p);
    return { ratio: Math.min(lo, hi) / width, centre: Math.sqrt(p) * Math.sqrt(ph), width };
  }
  if (!(p < s && sh < ph))
    throw new RangeError('Put both stopband edges between the two passband edges.');
  // Balance the stop edges at sqrt(s * sh). The narrower of the two
  // allowable widths binds, leaving the other pass edge inside its limit.
  const lo = (s - p) * (sh / p) + (sh - p);
  const hi = (ph - sh) * (s / ph) + (ph - s);
  const width = Math.min(lo, hi);
  return { ratio: width / (sh - s), centre: Math.sqrt(s) * Math.sqrt(sh), width };
}

function logEpsilon(db: number): number {
  const x = (Math.LN10 / 10) * db;
  return (x > 40 ? x : Math.log(Math.expm1(x))) / 2;
}

export function sizeLcFilter(r: LcRequirements): SizedLcFilter {
  const { shape, response, first, z0, lossDb, rejectionDb, pass, stop, passHigh, stopHigh } = r;
  if (!(lossDb > 0 && Number.isFinite(lossDb)))
    throw new RangeError('Enter a positive maximum passband loss.');
  if (!(rejectionDb > lossDb && Number.isFinite(rejectionDb)))
    throw new RangeError('Minimum rejection must exceed the maximum passband loss.');
  const { ratio, centre, width } = normalizeEdges(r);
  const paired = hasTwoEdges(shape);
  const butter = response === 'butterworth';
  const lp = logEpsilon(lossDb);
  const delta = logEpsilon(rejectionDb) - lp;
  // acosh(exp(delta)) without exponentiating a large positive value.
  const exact = butter
    ? delta / Math.log(ratio)
    : (delta + Math.log1p(Math.sqrt(-Math.expm1(-2 * delta)))) / Math.acosh(ratio);
  if (!(ratio > 1 && Number.isFinite(ratio) && exact > 0 && Number.isFinite(exact)))
    throw new RangeError('The specified limits are outside numerical resolution.');
  // Avoid turning an exact integer order into the next order due to roundoff.
  const minimumOrder = Math.max(1, Math.ceil(exact - 32 * Number.EPSILON * Math.max(1, exact)));
  if (minimumOrder > MAX_FILTER_ORDER)
    throw new RangeError(
      `Requires prototype order ${Number.isSafeInteger(minimumOrder) ? minimumOrder : 'above the supported range'} (maximum ${MAX_FILTER_ORDER}). Widen the transition or reduce rejection.`,
    );
  const order = minimumOrder + (!butter && r.lcOnly && minimumOrder % 2 === 0 ? 1 : 0);
  // Butterworth's natural edge is at half power, not generally at the
  // passband limit. Invert the scaling for high-pass and band-stop.
  const k = butter ? Math.exp(-lp / order) : 1;
  const scale = shape === 'lowpass' || shape === 'bandpass' ? k : 1 / k;
  const half = (width * scale) / 2;
  const upper = Math.hypot(centre, half) + half;
  const filter = designLcFilter({
    shape,
    response,
    order,
    first,
    z0,
    rippleDb: lossDb,
    edge: paired ? centre * (centre / upper) : pass * scale,
    ...(paired ? { upperEdge: upper } : {}),
  });
  const { ladder } = filter;
  const loss = (f: number) => -evaluateAt(ladder, f, ladder.load, { arcSteps: 0 }).s21.db;
  const worstPass = paired ? Math.max(loss(pass), loss(passHigh!)) : loss(pass);
  const worstStop = paired ? Math.min(loss(stop), loss(stopHigh!)) : loss(stop);
  if (!(
    worstPass <= lossDb + 1e-7 &&
    worstStop >= rejectionDb - 1e-7 &&
    Number.isFinite(worstStop)
  ))
    throw new RangeError(
      'The synthesized ladder cannot reproduce these limits at numerical precision.',
    );
  const low = Math.min(pass, stop);
  const high = paired ? Math.max(passHigh!, stopHigh!) : Math.max(pass, stop);
  const start = Math.min(filter.span[0], Math.max(low / 2, low - (high - low) / 4));
  const end = Math.max(filter.span[1], high + (high - low) / 4);
  if (!(start > 0 && Number.isFinite(end)))
    throw new RangeError('The sweep is outside the numerical range.');
  const band = (kind: 'min' | 'max', f1: number, f2: number): Omit<LimitArea, 'id'> => ({
    quantity: 's21Db',
    kind,
    f1,
    f2,
    value: kind === 'min' ? -lossDb : -rejectionDb,
  });
  const limits =
    shape === 'lowpass'
      ? [band('min', start, pass), band('max', stop, end)]
      : shape === 'highpass'
        ? [band('max', start, stop), band('min', pass, end)]
        : shape === 'bandpass'
          ? [band('max', start, stop), band('min', pass, passHigh!), band('max', stopHigh!, end)]
          : [band('min', start, pass), band('max', stop, stopHigh!), band('min', passHigh!, end)];
  return {
    ...filter,
    span: [start, end],
    requirements: r,
    minimumOrder,
    rejectionDb: worstStop,
    limits,
  };
}
