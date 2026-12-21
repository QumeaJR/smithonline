import { useId, useMemo, useState, type PointerEvent } from 'react';
import {
  sweepFrequency,
  sweepPoints,
  cabs,
  hasTwoEdges,
  type LcFilter,
  type SizedLcFilter,
  type Complex,
} from '@smithonline/core';
import { fmtComplex, fmtFrequency, fmtNum, fmtSig } from '../lib/format';
import { FilterSurface } from './FilterSurface';
import { Button } from './ui/Button';

const tabs = ['Response', 'Poles & zeros', '3D surface'] as const;
const W = 550,
  H = 280;

/** Round a tick spacing up while keeping a useful number of divisions. */
function niceStep(raw: number) {
  const unit = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].find((t) => t * unit >= raw) ?? 10) * unit;
}

type Preview = LcFilter | SizedLcFilter;
function ResponsePlot({ filter }: { readonly filter: Preview }) {
  const limits = 'limits' in filter ? filter.limits : undefined;
  const targets = 'requirements' in filter ? filter.requirements : undefined;
  const { spec, ladder, span } = filter;
  const [detail, setDetail] = useState(false);
  const [position, setPosition] = useState<number | null>(null);
  const [start, stop] = span;
  const clip = useId();
  const left = 72,
    right = W - 18,
    top = 17,
    bottom = H - 30;
  const floor = targets
    ? -niceStep((detail ? targets.lossDb : targets.rejectionDb) / 3) * 4
    : detail
      ? spec.response === 'butterworth'
        ? -4
        : -niceStep(spec.rippleDb / 3) * 4
      : -80;
  const chart = useMemo(() => {
    const frequencies = [
      ...new Set([
        ...sweepPoints(start, stop, 601),
        ...(limits?.flatMap((a) => [a.f1, a.f2]) ?? []),
        ladder.frequency,
        spec.edge,
        ...(spec.upperEdge ? [spec.upperEdge] : []),
      ]),
    ].sort((a, b) => a - b);
    return sweepFrequency(ladder, frequencies);
  }, [start, stop, ladder, spec, limits]);
  const x = (f: number) => left + ((f - start) / (stop - start)) * (right - left);
  const y = (db: number) => top + (bottom - top) * Math.max(0, Math.min(1, db / floor));
  const paths = useMemo(() => {
    const path = (db: (p: (typeof chart)[number]) => number) =>
      chart
        .map((p, i) => {
          const px = left + ((p.frequency - start) / (stop - start)) * (right - left);
          const py = top + (bottom - top) * Math.max(0, Math.min(2, db(p) / floor));
          return (i ? 'L' : 'M') + px.toFixed(2) + ' ' + py.toFixed(2);
        })
        .join('');
    return [path((p) => p.s21.db), path((p) => -p.info.returnLossDb)];
  }, [chart, start, stop, floor, top, bottom, left, right]);
  const index = Math.min(
    position ?? chart.findIndex((p) => p.frequency === (targets?.pass ?? spec.edge)),
    chart.length - 1,
  );
  const point = chart[index]!;
  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const f =
      start +
      ((stop - start) * (((event.clientX - rect.left) * W) / rect.width - left)) / (right - left);
    let nearest = 0;
    for (let i = 1; i < chart.length; i++)
      if (Math.abs(chart[i]!.frequency - f) < Math.abs(chart[nearest]!.frequency - f)) nearest = i;
    setPosition(nearest);
  };
  const end = spec.upperEdge ?? spec.edge;
  const buttons = targets
    ? [
        { label: targets.passHigh ? 'Pass 1' : 'Pass', f: targets.pass },
        ...(targets.passHigh ? [{ label: 'Pass 2', f: targets.passHigh }] : []),
        { label: targets.stopHigh ? 'Stop 1' : 'Stop', f: targets.stop },
        ...(targets.stopHigh ? [{ label: 'Stop 2', f: targets.stopHigh }] : []),
      ]
    : [
        { label: spec.upperEdge ? 'Lower' : 'Cutoff', f: spec.edge },
        ...(spec.upperEdge ? [{ label: 'Upper', f: spec.upperEdge }] : []),
      ];
  const bands = limits
    ? limits.filter((a) => a.kind === 'min').map((a) => [a.f1, a.f2])
    : spec.shape === 'lowpass'
      ? [[start, spec.edge]]
      : spec.shape === 'highpass'
        ? [[spec.edge, stop]]
        : spec.shape === 'bandpass'
          ? [[spec.edge, end]]
          : [
              [start, spec.edge],
              [end, stop],
            ];
  const tick = niceStep((stop - start) / 5);
  const first = Math.ceil(start / tick) * tick;
  const ticks = Array.from({ length: 6 }, (_, i) => first + tick * i).filter((f) => f <= stop);
  const prefix = stop >= 1e9 ? 1e9 : stop >= 1e6 ? 1e6 : stop >= 1e3 ? 1e3 : 1;
  const unit = prefix === 1e9 ? 'GHz' : prefix === 1e6 ? 'MHz' : prefix === 1e3 ? 'kHz' : 'Hz';
  return (
    <>
      <div className="lc-readings">
        <strong>{fmtFrequency(point.frequency)}</strong>
        <span className="lc-s21">S21 {fmtNum(point.s21.db, 3)} dB</span>
        <span className="lc-s11">S11 {fmtNum(-point.info.returnLossDb, 2)} dB</span>
      </div>
      <svg
        className="lc-plot"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Transmission S21 and reflection S11 in dB"
        onPointerMove={pick}
        onPointerDown={pick}
      >
        {bands.map(([a, b]) => (
          <rect
            key={a}
            x={x(a!)}
            y={top}
            width={x(b!) - x(a!)}
            height={bottom - top}
            fill="#27ddc2"
            opacity=".06"
          />
        ))}
        <defs>
          <clipPath id={clip}>
            <rect x={left - 2} y={top - 2} width={right - left + 4} height={bottom - top + 2} />
          </clipPath>
        </defs>
        {Array.from({ length: 5 }, (_, i) => {
          const db = (floor * i) / 4;
          return (
            <g key={i}>
              <path d={`M${left} ${y(db)}H${right}`} className="lc-gridline" />
              <text x={left - 7} y={y(db) + 4} textAnchor="end">
                {db !== 0 && Math.abs(db) < 0.001 ? db.toExponential(1) : fmtSig(db, 3)}
              </text>
            </g>
          );
        })}
        <text x={left - 7} y={bottom + 20} textAnchor="end">
          {unit}
        </text>
        {ticks.map((f, i) => (
          <g key={i}>
            <path d={`M${x(f)} ${top}V${bottom}`} className="lc-gridline" />
            <text
              x={x(f)}
              y={bottom + 20}
              textAnchor={x(f) > right - 30 ? 'end' : x(f) < left + 30 ? 'start' : 'middle'}
            >
              {fmtSig(f / prefix, 9)}
            </text>
          </g>
        ))}
        {buttons.map(({ f }) => (
          <path key={f} d={`M${x(f)} ${top}V${bottom}`} stroke="#839cb4" strokeDasharray="4 4" />
        ))}
        {limits?.map((area) => {
          const bar = y(area.value);
          const isPass = area.kind === 'min';
          const from = x(area.f1),
            to = x(area.f2);
          return (
            <g key={area.f1}>
              <rect
                x={from}
                width={to - from}
                y={isPass ? bar : top}
                height={isPass ? bottom - bar : bar - top}
                fill="#ff6a7e"
                opacity=".12"
              />
              {area.value >= floor && (
                <path
                  d={`M${from} ${bar}H${to}`}
                  stroke="#ff899d"
                  strokeWidth="2"
                  strokeDasharray="5 3"
                />
              )}
            </g>
          );
        })}
        {paths.map((d, i) => (
          <path
            key={i}
            d={d}
            clipPath={`url(#${clip})`}
            className={i ? 'lc-s11' : 'lc-s21'}
            stroke="currentColor"
            fill="none"
            strokeWidth={i ? 1.5 : 2.3}
            strokeLinejoin="round"
          />
        ))}
        <path d={`M${x(point.frequency)} ${top}V${bottom}`} stroke="#dce8f5" />
        {[point.s21.db, -point.info.returnLossDb].map(
          (db, i) =>
            db >= floor && (
              <circle
                key={i}
                cx={x(point.frequency)}
                cy={y(db)}
                r="4"
                fill="currentColor"
                stroke="#07172a"
                className={i ? 'lc-s11' : 'lc-s21'}
              />
            ),
        )}
      </svg>
      <div className="lc-plotfoot">
        <Button size="sm" pressed={detail} onClick={() => setDetail(!detail)}>
          Zoom dB
        </Button>
        <input
          type="range"
          aria-label="Inspect frequency"
          aria-valuetext={fmtFrequency(point.frequency)}
          min={0}
          max={chart.length - 1}
          value={index}
          onChange={(e) => setPosition(Number(e.target.value))}
        />
        <div className="lc-edge-buttons">
          {buttons.map(({ label, f }) => (
            <Button
              key={label}
              size="sm"
              title={fmtFrequency(f)}
              onClick={() => setPosition(chart.findIndex((p) => p.frequency === f))}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
    </>
  );
}

function PolePlot({ filter }: { readonly filter: LcFilter }) {
  const { poles, zeros } = filter;
  const [selection, setSelection] = useState(0);
  const [zoom, setZoom] = useState(false);
  const marks: { kind: string; root: Complex; count: number }[] = [];
  for (const [kind, points] of [
    ['Pole', poles],
    ['Zero', zeros],
  ] as const)
    for (const root of points) {
      const same = marks.find(
        (p) =>
          p.kind === kind && cabs({ re: p.root.re - root.re, im: p.root.im - root.im }) < 1e-10,
      );
      if (same) same.count++;
      else marks.push({ root, kind, count: 1 });
    }
  const index = selection % marks.length;
  const current = marks[index]!;
  // In narrow-band designs the roots collapse into two clusters around ±j.
  // Magnify the selected cluster at equal scales on both axes.
  const spread = hasTwoEdges(filter.spec.shape)
    ? Math.max(...poles.map((p) => Math.hypot(p.re, Math.abs(p.im) - 1)))
    : Infinity;
  const focus = zoom && spread < 0.6 ? Math.sign(current.root.im) : 0;
  const radius = (focus ? spread : Math.max(1, ...marks.map((m) => cabs(m.root)))) * 1.18;
  const scale = (H / 2 - 10) / radius;
  const ox = W / 2 + 35,
    oy = H / 2;
  const map = (p: Complex) => [ox + scale * p.re, oy - scale * (p.im - focus)] as const;
  const advance = (step: number) => setSelection((index + marks.length + step) % marks.length);
  return (
    <>
      <div className="lc-readings">
        <span className="lc-s21">× {poles.length} poles</span>
        <span className="lc-s11">○ {zeros.length} finite zeros</span>
        <span>{poles.length - zeros.length} at ∞</span>
      </div>
      <svg
        className="lc-plot"
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label="Normalized transmission poles and zeros"
      >
        <path d={`M20 ${oy}H${W - 20} M${ox} 10V${H - 10}`} stroke="#688398" />
        {!focus && (
          <circle cx={ox} cy={oy} r={scale} fill="none" stroke="#48687b" strokeDasharray="3 5" />
        )}
        <text x={ox + 10} y={17}>
          {focus ? `jω / ω₀ around ${focus > 0 ? '+j' : '-j'}` : 'jω / ω₀'}
        </text>
        <text x={W - 22} y={oy - 9} textAnchor="end">
          σ / ω₀
        </text>
        {[-1, 1].map((sign) => (
          <text
            key={sign}
            x={ox + sign * scale * (focus ? spread : 1)}
            y={oy + 20}
            textAnchor="middle"
          >
            {sign > 0 ? '+' : '−'}
            {focus ? fmtSig(spread, 3) : '1'}
          </text>
        ))}
        {marks.map(({ root, kind, count }, i) => {
          const [x, y] = map(root);
          if (y < 0 || y > H) return null;
          return (
            <g
              key={i}
              transform={`translate(${x} ${y})`}
              className={kind === 'Pole' ? 'lc-s21' : 'lc-s11'}
              onPointerEnter={() => setSelection(i)}
              onClick={() => setSelection(i)}
              role="button"
              aria-label={`${kind} ${fmtComplex(root, 6)}, multiplicity ${count}`}
              tabIndex={0}
              onFocus={() => setSelection(i)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelection(i);
                }
              }}
            >
              <circle
                r="11"
                stroke={index === i ? '#fff' : 'none'}
                fill={index === i ? '#ffffff24' : 'transparent'}
              />
              {kind === 'Pole' ? (
                <path d="M-5 -5L5 5M5 -5L-5 5" stroke="currentColor" strokeWidth="2.7" />
              ) : (
                <circle r="6" stroke="currentColor" fill="none" strokeWidth="2.6" />
              )}
              {count > 1 && (
                <text x={15} y={5}>
                  ×{count}
                </text>
              )}
            </g>
          );
        })}
        <text x="17" y="23">
          s / ω₀
        </text>
        <text x="17" y="42">
          f₀ = {fmtFrequency(filter.ladder.frequency)}
        </text>
      </svg>
      <div className="lc-plotfoot">
        {spread < 0.6 && (
          <Button
            size="sm"
            pressed={zoom}
            onClick={() => {
              if (current.root.im === 0) setSelection(0);
              setZoom(!zoom);
            }}
          >
            Zoom
          </Button>
        )}
        <Button size="sm" aria-label="Previous root" onClick={() => advance(-1)}>
          ‹
        </Button>
        <span className="lc-root" aria-live="polite">
          {current.kind}
          {current.count > 1 ? ` ×${current.count}` : ''} · {fmtComplex(current.root, 6)}
        </span>
        <Button size="sm" aria-label="Next root" onClick={() => advance(1)}>
          ›
        </Button>
      </div>
    </>
  );
}

export function FilterPlots({ filter }: { readonly filter: Preview }) {
  const [tab, setTab] = useState<(typeof tabs)[number]>('Response');
  const { shape, edge, upperEdge } = filter.spec;
  return (
    <div className="lc-plots">
      <div className="lc-tabs" role="group" aria-label="Filter plots">
        {tabs.map((t) => (
          <Button key={t} pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </Button>
        ))}
      </div>
      <div className="lc-display">
        {tab === 'Response' ? (
          <ResponsePlot key={`${shape}-${edge}-${upperEdge}`} filter={filter} />
        ) : tab === 'Poles & zeros' ? (
          <PolePlot filter={filter} />
        ) : (
          <FilterSurface filter={filter} />
        )}
      </div>
      <div className="lc-explain">
        {tab === 'Response'
          ? 'limits' in filter
            ? 'Pink marks excluded S21 regions. Select an edge to read its exact response. Limits carry into Response.'
            : 'Shading marks the passband. Select a frequency or use the slider.'
          : tab === 'Poles & zeros'
            ? `Select a root. Frequencies are normalized to the ${hasTwoEdges(shape) ? 'centre' : 'cutoff'}.`
            : 'Drag to rotate. The bright trace follows the frequency axis at σ = 0.'}
      </div>
    </div>
  );
}
