import { useMemo, useRef, useState } from 'react';
import {
  measuredBuildBand,
  returnLossDb,
  type AntennaCondition,
  type AntennaStudy,
  type Element,
} from '@smithonline/core';
import { ANTENNA_COLORS } from '../lib/antenna';
import { partText, slotName } from '../lib/antennaBench';
import { bandName } from '../lib/antennaWorkflow';
import { fmtFrequency, fmtNum } from '../lib/format';
import { nearestIndex } from '../lib/splot';
import { Button } from './ui/Button';
import './antenna-history.css';

type Sweep = ReturnType<typeof measuredBuildBand>;
type Entry = { scan: AntennaCondition; number: number; color: string };
interface Props {
  study: AntennaStudy;
  z0: number;
  inspect: (scan: AntennaCondition) => void;
}

function label({ number }: Entry) {
  return String(number).padStart(2, '0');
}

function Badge({ entry }: { entry: Entry }) {
  return (
    <span className="history-badge" style={{ borderColor: entry.color }}>
      {label(entry)}
    </span>
  );
}

function part(el: Element, includePackage = true) {
  if (el.kind !== 'L' && el.kind !== 'C') return partText(el);
  return [
    partText(el),
    includePackage && el.package,
    el.q && Number.isFinite(el.q) ? 'Q ' + el.q : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Compare recorded positions only. A value shown on the current schematic
 * is not evidence that it was ever soldered onto an earlier board. */
function RecordedParts({ entry, base }: { entry: Entry; base: Entry | undefined }) {
  const parts = entry.scan.fitted;
  if (!parts) return <small>Fitted parts not recorded</small>;
  const before = base?.scan.fitted;
  const aligned = before && before.length === parts.length;
  const rows = parts
    .flatMap((el, i) => {
      const old = aligned ? before[i] : undefined;
      const name = slotName(el, i);
      const previous = old && slotName(old, i);
      if (old && previous === name && part(old) === part(el)) return [];
      const pkg =
        (el.kind === 'L' || el.kind === 'C') &&
        (!old || (old.kind === el.kind && old.package === el.package && previous === name))
          ? el.package
          : undefined;
      return [
        <li key={i}>
          <span>
            {previous && previous !== name ? previous + ' → ' + name : name}
            {pkg && ' · ' + pkg}
          </span>
          <b>
            {old ? part(old, !pkg) + ' → ' : ''}
            {part(el, !pkg)}
          </b>
        </li>,
      ];
    })
    .reverse();
  if (!rows.length) return <small>Same recorded part values</small>;
  return (
    <>
      {base && !aligned && (
        <small>
          {before ? 'Different network lengths' : 'Baseline parts unknown'} · fitted here
        </small>
      )}
      <ul className="bench-changes">{rows}</ul>
    </>
  );
}

function delta(value: number) {
  return (value >= 0.0005 ? '+' : '') + fmtNum(value, 3);
}

export function AntennaHistory({ study, z0, inspect }: Props) {
  const { conditions, bands } = study;
  const entries = useMemo(
    () =>
      conditions
        .filter((c) => c.built)
        .map((scan, i) => ({
          scan,
          number: i + 1,
          color: ANTENNA_COLORS[conditions.indexOf(scan)]!,
        }))
        .filter((e) => e.scan.enabled),
    [conditions],
  );
  const sweeps = useMemo(
    () => bands!.map((b) => measuredBuildBand(conditions, b, z0)),
    [conditions, bands, z0],
  );
  const [baseline, compare] = useState<AntennaCondition['points']>();
  const fixed = entries.findIndex((e) => e.scan.points === baseline);
  const [position, jump] = useState<{ band: number; frequency?: number }>({ band: 0 });
  const plot = useRef<HTMLDivElement>(null);
  const active = sweeps[position.band] ? position.band : 0;
  const sweep = sweeps[active]!;
  const last = entries.length - 1;
  const compareTo = fixed < 0 ? last - 1 : fixed;
  const previous = sweep.traces[compareTo];
  const latest = sweep.traces[last];
  return (
    <section className="bench-history" aria-label="Tuning history">
      <div className="history-controls">
        <label className="aw-choice">
          Compare with
          <select
            aria-label="History baseline"
            value={entries[fixed]?.scan.name ?? ''}
            onChange={(e) =>
              compare(entries.find((entry) => entry.scan.name === e.target.value)?.scan.points)
            }
          >
            <option value="">Previous enabled build</option>
            {entries.map((e) => (
              <option key={e.number} value={e.scan.name}>
                {label(e)} · {e.scan.name}
              </option>
            ))}
          </select>
        </label>
        {sweeps.length > 1 && (
          <label className="aw-choice">
            Plot band
            <select
              aria-label="History band"
              value={active}
              onChange={(e) => jump({ band: Number(e.target.value) })}
            >
              {sweeps.map(({ band }, i) => (
                <option key={i} value={i}>
                  {bandName(band)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="history-target" ref={plot}>
        <HistoryPlot
          entries={entries}
          sweep={sweep}
          z0={z0}
          frequency={position.frequency}
          move={(frequency) => jump({ band: active, frequency })}
        />
      </div>
      {previous && latest && compareTo !== last && (
        <div className="antenna-line history-summary">
          <span>
            Peak VSWR · {label(entries[compareTo]!)} → {label(entries[last]!)}
          </span>
          <b>
            {fmtNum(previous.vswr, 4)} → {fmtNum(latest.vswr, 4)}
          </b>
        </div>
      )}
      <div className="history-note">
        Import order · Lower peak VSWR is better. Use the same radio port and housing.
      </div>
      {entries.map((entry, i) => {
        const j = fixed < 0 ? i - 1 : fixed;
        const base = i === j ? undefined : entries[j];
        const scan = entry.scan;
        return (
          <article key={scan.name} aria-label={'Build ' + label(entry)} className="history-build">
            <div className="antenna-line">
              <Badge entry={entry} />
              <b className="history-name" title={scan.name}>
                {scan.name}
              </b>
              <Button
                size="sm"
                aria-label={(scan.fitted ? 'Inspect ' : 'Record parts for ') + scan.name}
                onClick={() => inspect(scan)}
              >
                {scan.fitted ? 'Inspect' : 'Record parts'}
              </Button>
            </div>
            <small>
              {base ? 'Change from ' + label(base) : 'Baseline'}
              {scan.z0 !== z0 && ' · Converted from ' + scan.z0 + ' Ω'}
            </small>
            <div className="history-peaks">
              <span>Band</span>
              <span>Peak VSWR</span>
              <span>Change</span>
              <span>Peak at</span>
              {sweeps.map(({ band, traces }, k) => {
                const current = traces[i];
                const prior = base && traces[j];
                const diff = current && prior ? current.vswr - prior.vswr : null;
                return (
                  <div key={k} className="history-row" data-active={active === k}>
                    <span>{bandName(band)}</span>
                    {current ? (
                      <>
                        <b>{fmtNum(current.vswr, 3)}</b>
                        <b
                          className={
                            diff !== null && Math.abs(diff) >= 0.0005
                              ? diff < 0
                                ? 'history-up'
                                : 'history-down'
                              : ''
                          }
                        >
                          {diff === null ? '·' : delta(diff)}
                        </b>
                        <button
                          className="antenna-reset"
                          type="button"
                          aria-label={'Show peak of build ' + label(entry) + ' in band ' + (k + 1)}
                          onClick={() => {
                            jump({ band: k, frequency: current.frequency });
                            plot.current?.scrollIntoView?.({ block: 'nearest' });
                          }}
                        >
                          {fmtFrequency(current.frequency)}
                        </button>
                      </>
                    ) : (
                      <span className="history-missing">No complete passive sweep</span>
                    )}
                  </div>
                );
              })}
            </div>
            <RecordedParts entry={entry} base={base} />
          </article>
        );
      })}
      <small>
        Only enabled builds are shown. Changes use unrounded peaks, which may occur at different
        frequencies. A dot means there is no comparable baseline. Parts run from radio to antenna.
      </small>
    </section>
  );
}

function HistoryPlot({
  entries,
  sweep,
  z0,
  frequency,
  move,
}: {
  entries: Entry[];
  sweep: Sweep;
  z0: number;
  frequency: number | undefined;
  move: (frequency: number) => void;
}) {
  const {
    band: { start, stop },
    traces,
    frequencies,
  } = sweep;
  const { floor, lines, clipped } = useMemo(() => {
    let deepest = 0;
    for (const t of traces)
      if (t) for (const g of t.magnitudes) deepest = Math.max(deepest, returnLossDb(g));
    const floor = Math.min(60, Math.max(10, Math.ceil(deepest / 10) * 10));
    const lines = traces.map((t) =>
      t?.magnitudes
        .map((g, i) => {
          const x = (100 * (frequencies[i]! - start)) / (stop - start);
          const y = 4 + 60 * Math.min(1, returnLossDb(g) / floor);
          return x.toFixed(5) + ',' + y.toFixed(4);
        })
        .join(' '),
    );
    return { floor, lines, clipped: deepest > floor };
  }, [traces, frequencies, start, stop]);
  const latest = traces.filter((t) => t !== null).at(-1);
  if (!latest)
    return <p className="aw-warning">No enabled build covers this band with passive data.</p>;
  const index = nearestIndex(frequencies, frequency ?? latest.frequency)!;
  const f = frequencies[index]!;
  const cursor = (100 * (f - start)) / (stop - start);
  const readouts = entries.flatMap((entry, i) => {
    const t = traces[i];
    if (!t) return [];
    const native = entry.scan.points.some((p) => p.frequency === f);
    const value = (native ? '' : '≈ ') + fmtNum(-returnLossDb(t.magnitudes[index]!), 2) + ' dB';
    return [{ entry, value, native }];
  });
  return (
    <div className="history-plot">
      <div className="antenna-line">
        <b>Measured S11 · {z0} Ω</b>
        <strong className="mono">{fmtFrequency(f)}</strong>
      </div>
      <div className="antenna-plot">
        <div className="antenna-axis mono" aria-hidden="true">
          <span>0</span>
          <span>-{floor / 2}</span>
          <span>-{floor}</span>
        </div>
        <div className="antenna-lines">
          <svg
            viewBox="0 0 100 68"
            preserveAspectRatio="none"
            role="img"
            aria-label="Measured S11 in dB by frequency"
          >
            {[4, 19, 34, 49, 64].map((y) => (
              <line
                key={y}
                x1="0"
                x2="100"
                y1={y}
                y2={y}
                stroke="var(--border-strong)"
                strokeDasharray={y === 19 || y === 49 ? '2 3' : undefined}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {lines.map(
              (points, i) =>
                points && (
                  <polyline
                    key={i}
                    points={points}
                    fill="none"
                    stroke={entries[i]!.color}
                    strokeWidth="2"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                ),
            )}
            <line
              x1={cursor}
              x2={cursor}
              y1="0"
              y2="68"
              stroke="var(--text-primary)"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {traces.map(
            (t, i) =>
              t && (
                <span
                  key={i}
                  className="history-probe"
                  style={{
                    left: cursor + '%',
                    top:
                      ((4 + 60 * Math.min(1, returnLossDb(t.magnitudes[index]!) / floor)) * 100) /
                        68 +
                      '%',
                    background: entries[i]!.color,
                  }}
                />
              ),
          )}
          <input
            type="range"
            min={start}
            max={stop}
            step="any"
            value={f}
            aria-label="Inspect measured S11"
            aria-valuetext={
              fmtFrequency(f) +
              ' · ' +
              readouts.map(({ entry, value }) => label(entry) + ' ' + value).join(', ')
            }
            onPointerMove={(e) => {
              if (e.pointerType !== 'mouse') return;
              const rect = e.currentTarget.getBoundingClientRect();
              move(start + ((stop - start) * (e.clientX - rect.left)) / rect.width);
            }}
            onChange={(e) => move(Number(e.target.value))}
            onKeyDown={(e) => {
              const next =
                e.key === 'ArrowLeft' || e.key === 'ArrowDown'
                  ? index - 1
                  : e.key === 'ArrowRight' || e.key === 'ArrowUp'
                    ? index + 1
                    : null;
              if (next !== null) {
                e.preventDefault();
                move(frequencies[next] ?? f);
              }
            }}
          />
        </div>
      </div>
      <div className="antenna-scale mono">
        <span>{fmtFrequency(start)}</span>
        <span>{fmtFrequency(stop)}</span>
      </div>
      <div className="history-legend">
        {readouts.map(({ entry, value }) => (
          <span key={entry.number} title={entry.scan.name}>
            <Badge entry={entry} />
            {value}
          </span>
        ))}
      </div>
      {readouts.some((r) => !r.native) && <small>≈ Interpolated complex S11</small>}
      {clipped && <small>Plot stops at -60 dB. Readouts retain deeper nulls.</small>}
      {readouts.length !== entries.length && (
        <small>
          Showing {readouts.length} of {entries.length} enabled builds with complete data in this
          band.
        </small>
      )}
    </div>
  );
}
