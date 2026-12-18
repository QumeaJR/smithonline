import {
  MAX_ANTENNA_BANDS,
  WIFI_24,
  suggestAntennaBands,
  type AntennaBand,
  type AntennaCondition,
} from '@smithonline/core';
import { useId, useMemo, useState, type PointerEvent } from 'react';
import { fmtFrequency, fmtNum } from '../lib/format';
import { Button } from './ui/Button';
import { Field } from './ui/Field';
import './antenna-bands.css';

interface Survey {
  condition: AntennaCondition;
  bands: readonly AntennaBand[];
}
interface Editor extends Survey {
  onChange: (bands: AntennaBand[]) => void;
}

const edges = ['start', 'stop'] as const;
type Edge = (typeof edges)[number];

function replaceEdge(bands: readonly AntennaBand[], i: number, edge: Edge, value: number) {
  return bands.map((band, j) => (i === j ? { ...band, [edge]: value } : band));
}

// Use every original row and its actual frequency, including non-passive samples.
// A perfect match has -Infinity dB. Only the plot coordinates have a display floor.
function trace({ points }: AntennaCondition) {
  const start = points[0]!.frequency;
  const stop = points.at(-1)!.frequency;
  const step = (stop - start) / (points.length - 1);
  const linear = points.every(
    ({ frequency }, i) => Math.abs(frequency - (start + i * step)) < step * 1e-6,
  );
  const db = points.map(({ gamma }) => 20 * Math.log10(Math.hypot(gamma.re, gamma.im)));
  const minimum = Math.min(...db);
  const peak = Math.max(...db);
  const flagged = db.filter((v) => v >= 0).length;
  const floor = Math.max(-120, Math.min(-10, Math.floor(minimum / 10) * 10));
  const ceiling = flagged ? Math.max(Math.ceil(peak), -floor * 0.2) : 0;
  const x = (f: number) => (100 * (f - start)) / (stop - start);
  const y = (v: number) => (100 * (ceiling - Math.max(v, floor))) / (ceiling - floor);
  const line = points
    .map(({ frequency }, i) => x(frequency).toFixed(4) + ',' + y(db[i]!).toFixed(4))
    .join(' ');
  return { start, stop, step, linear, db, minimum, flagged, floor, x, y, line };
}

interface Drag {
  index: number;
  edge: Edge;
  pointer: number;
  value: number;
}

function SweepPlot({ condition, bands, onChange }: Survey & Partial<Pick<Editor, 'onChange'>>) {
  const id = useId();
  const t = useMemo(() => trace(condition), [condition]);
  const { points } = condition;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [probe, setProbe] = useState<number | null>(null);
  const visible = drag ? replaceEdge(bands, drag.index, drag.edge, drag.value) : bands;
  function move(e: PointerEvent<HTMLDivElement>) {
    if (drag && drag.pointer !== e.pointerId) return;
    const { left, width } = e.currentTarget.getBoundingClientRect();
    const f = t.start + ((t.stop - t.start) * (e.clientX - left)) / width;
    const row = points.reduce(
      (prev, p, i) =>
        Math.abs(p.frequency - f) < Math.abs(points[prev]!.frequency - f) ? i : prev,
      0,
    );
    if (!drag) {
      setProbe(row);
      return;
    }
    const value = points[row]!.frequency;
    const band = bands[drag.index]!;
    if (drag.edge === 'start' ? value < band.stop : value > band.start) setDrag({ ...drag, value });
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    if (!drag || drag.pointer !== e.pointerId) return;
    if (drag.value !== bands[drag.index]![drag.edge]) onChange?.([...visible]);
    setDrag(null);
  }
  const showProbe = probe !== null && probe < points.length;
  const row = showProbe ? probe : t.db.indexOf(t.minimum);
  const marker = drag ? drag.value : points[row]!.frequency;
  const db = t.db[row]!;
  return (
    <div className="ant-survey">
      <div className="ant-survey-row">
        <b>Measured S11 (dB)</b>
        <span>
          {points.length} pts · {t.linear ? fmtFrequency(t.step) + ' step' : 'uneven spacing'}
        </span>
      </div>
      <div
        className="ant-survey-graph"
        role="img"
        aria-label={
          'Measured S11 from ' +
          fmtFrequency(t.start) +
          ' to ' +
          fmtFrequency(t.stop) +
          ', ' +
          bands.length +
          ' shaded bands'
        }
        onPointerMove={move}
        onPointerLeave={() => setProbe(null)}
        onPointerUp={end}
        onPointerCancel={() => setDrag(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {t.flagged > 0 && (
            <>
              <clipPath id={id}>
                <rect width="100" height={t.y(0)} />
              </clipPath>
              <rect width="100" height={t.y(0)} fill="var(--warning)" opacity="0.09" />
            </>
          )}
          {[25, 50, 75].map((x) => (
            <line
              key={x}
              x1={x}
              x2={x}
              y2="100"
              stroke="var(--border-subtle)"
              strokeDasharray="2 3"
            />
          ))}
          {[0, t.floor / 2, t.floor].map((db) => (
            <line
              key={db}
              x2="100"
              y1={t.y(db)}
              y2={t.y(db)}
              stroke={db === 0 ? 'var(--border-strong)' : 'var(--border-subtle)'}
            />
          ))}
          {visible.map(
            ({ start, stop }, i) =>
              stop > start && (
                <rect
                  key={i}
                  x={t.x(start)}
                  width={t.x(stop) - t.x(start)}
                  height="100"
                  fill="var(--accent)"
                  opacity="0.15"
                />
              ),
          )}
          <polyline points={t.line} stroke="var(--board-fitted)" />
          {t.flagged > 0 && (
            <polyline points={t.line} stroke="var(--warning)" clipPath={'url(#' + id + ')'} />
          )}
        </svg>
        {[0, t.floor / 2, t.floor].map((db) => (
          <span key={db} className="ant-survey-db" style={{ top: t.y(db) + '%' }}>
            {db}
          </span>
        ))}
        {visible.map((b, index) =>
          edges.map((edge) => {
            const value = b[edge];
            if (value < t.start || value > t.stop) return null;
            return (
              <span
                key={index + edge}
                className={'ant-survey-edge ' + edge + (onChange ? ' can-drag' : '')}
                style={{ left: t.x(value) + '%' }}
                title={'Band ' + (index + 1) + ' ' + edge + ' · ' + fmtFrequency(value)}
                onPointerDown={(e) => {
                  if (!onChange || !e.isPrimary || e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setProbe(null);
                  setDrag({ index, edge, pointer: e.pointerId, value });
                }}
              />
            );
          }),
        )}
        {!drag && (
          <span
            className="ant-survey-min"
            style={{
              left: t.x(marker) + '%',
              top: t.y(db) + '%',
              background: db >= 0 ? 'var(--warning)' : 'var(--board-fitted)',
            }}
          />
        )}
      </div>
      <div className="ant-survey-row ant-survey-axis">
        <span>{fmtFrequency(t.start)}</span>
        <span>{fmtFrequency(t.stop)}</span>
      </div>
      <div className="ant-survey-row">
        <span>
          {drag
            ? 'Band ' + (drag.index + 1) + ' ' + drag.edge
            : (showProbe ? '' : 'Sweep min ') + fmtNum(db) + ' dB at'}{' '}
          <b>{fmtFrequency(marker)}</b>
        </span>
        {t.flagged > 0 && (
          <span
            className="ant-survey-warning"
            title="Check calibration. These samples cannot be optimized."
          >
            {t.flagged} {t.flagged === 1 ? 'pt' : 'pts'} ≥ 0 dB
          </span>
        )}
      </div>
      {t.minimum < t.floor && <div>Display floor {t.floor} dB</div>}
    </div>
  );
}

export function AntennaSurvey(props: Survey) {
  return <SweepPlot {...props} />;
}

// Offer a free, passive window so that adding a band doesn't invalidate the previous one.
function additionalBand({ condition, bands }: Survey, suggestions: readonly AntennaBand[]) {
  const available = suggestions.find((s) =>
    bands.every((b) => s.stop < b.start || s.start > b.stop),
  );
  if (available) return available;
  let widest: AntennaBand | undefined;
  let first: number | undefined;
  let previous = 0;
  for (const { frequency: f, gamma } of condition.points) {
    if (Math.hypot(gamma.re, gamma.im) >= 1 || bands.some((b) => f >= b.start && f <= b.stop)) {
      first = undefined;
      continue;
    }
    if (first === undefined || bands.some((b) => previous < b.start && b.stop < f)) first = f;
    previous = f;
    if (f > first && (!widest || f - first > widest.stop - widest.start))
      widest = { start: first, stop: f };
  }
  return widest;
}

function same(a: AntennaBand, b: AntennaBand) {
  return a.start === b.start && a.stop === b.stop;
}

function suggestionLabel(s: AntennaBand) {
  if (same(s, WIFI_24)) return 'Wi-Fi 2.4 GHz';
  return 'Span · ' + fmtFrequency(s.start) + ' to ' + fmtFrequency(s.stop);
}

export function AntennaBands({ condition, bands, onChange }: Editor) {
  const suggestions = useMemo(() => suggestAntennaBands(condition), [condition]);
  const next = additionalBand({ condition, bands }, suggestions);
  const limit = bands.length >= MAX_ANTENNA_BANDS;
  return (
    <div className="ant-bands">
      <SweepPlot condition={condition} bands={bands} onChange={onChange} />
      {suggestions.length > 0 && (
        <div className="ant-bands-suggest">
          <span>Suggested</span>
          {suggestions.map((s) => {
            const selected = bands.some((b) => same(b, s));
            const overlapping = bands.filter((b) => b.start <= s.stop && b.stop >= s.start);
            const conflict = overlapping.length > 1 && !selected;
            return (
              <Button
                key={s.start}
                size="sm"
                pressed={selected}
                title={
                  conflict
                    ? 'Remove overlapping bands before applying this suggestion.'
                    : fmtFrequency(s.start) + ' to ' + fmtFrequency(s.stop)
                }
                disabled={conflict || (limit && !overlapping.length)}
                onClick={() =>
                  onChange(
                    selected
                      ? bands.filter((b) => !same(b, s))
                      : overlapping.length
                        ? bands.map((b) => (b === overlapping[0] ? s : b))
                        : [...bands, s],
                  )
                }
              >
                {suggestionLabel(s)}
              </Button>
            );
          })}
        </div>
      )}
      <div className="ant-bands-grid">
        <span />
        <span>Start (MHz)</span>
        <span>Stop (MHz)</span>
        <span />
        {bands.map((b, i) => (
          <div className="ant-bands-line" key={i}>
            <b>{i + 1}</b>
            {edges.map((edge) => (
              <Field
                key={edge}
                width="100%"
                digits={10}
                plain
                ariaLabel={'Band ' + (i + 1) + ' ' + edge + ' in MHz'}
                acceptUnit="MHz"
                value={b[edge] / 1e6}
                onCommit={(v) => onChange(replaceEdge(bands, i, edge, v * 1e6))}
              />
            ))}
            <Button
              variant="quiet"
              aria-label={'Remove band ' + (i + 1)}
              title="Remove band"
              onClick={() => onChange(bands.filter((_, j) => i !== j))}
            >
              ×
            </Button>
          </div>
        ))}
      </div>
      <div className="ant-bands-add">
        <Button
          size="sm"
          aria-label="Add band"
          disabled={limit || !next}
          onClick={() => next && onChange([...bands, next])}
        >
          + Add band
        </Button>
        <span>
          {limit
            ? 'Up to ' + MAX_ANTENNA_BANDS + ' bands'
            : next
              ? 'Drag edges or enter MHz.'
              : bands.length
                ? 'Narrow a band to make room.'
                : 'No usable range.'}
        </span>
      </div>
    </div>
  );
}
