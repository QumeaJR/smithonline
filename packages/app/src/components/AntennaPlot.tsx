import { useState } from 'react';
import {
  type AntennaBand,
  type AntennaGoal,
  type AntennaPoint,
  type AntennaTrace,
} from '@smithonline/core';
import { fmtFrequency, fmtNum } from '../lib/format';
import { limitingPoint, percent } from '../lib/antenna';

export interface ColoredTrace extends AntennaTrace {
  readonly color: string;
  readonly built?: boolean;
}

interface Props {
  readonly traces: readonly ColoredTrace[];
  readonly goal: AntennaGoal;
  readonly band: AntennaBand;
}

/** The 201 shared frequencies are present in every trace, including with ragged S1P grids. */
export function AntennaPlot({ traces, goal, band }: Props) {
  const [cursor, setCursor] = useState<number | null>(null);
  const { start, stop } = band;
  const limit = goal === 'vswr';
  const value = (p: AntennaPoint) => (limit ? p.vswr : 100 * p.power);
  const peak = traces.reduce((m, t) => Math.max(m, t.worstMatch.vswr), 1);
  const max = limit ? Math.max(2, Math.ceil(peak * 10) / 10) : 100;
  const min = limit ? 1 : 0;
  const y = (p: AntennaPoint) => 64 - (60 * (value(p) - min)) / (max - min);
  const x = (f: number) => (100 * (f - start)) / (stop - start);
  const frequency =
    cursor === null ? null : cursor === 200 ? stop : start + ((stop - start) * cursor) / 200;
  return (
    <div className="antenna-graph">
      {Number.isFinite(max) && (
        <>
          <div className="antenna-plot">
            <div aria-hidden="true" className="antenna-axis mono">
              <span>{limit ? fmtNum(max, 1) : '100%'}</span>
              <span>{min}</span>
            </div>
            <div className="antenna-lines">
              <svg
                viewBox="0 0 100 68"
                preserveAspectRatio="none"
                role="img"
                aria-label={limit ? 'VSWR by frequency' : 'Delivered power by frequency'}
              >
                {[4, 34, 64].map((y) => (
                  <line
                    key={y}
                    x1="0"
                    x2="100"
                    y1={y}
                    y2={y}
                    stroke="var(--border-strong)"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {traces
                  .filter((t) => limit || !t.built)
                  .map((t, i) => (
                    <path
                      key={i}
                      fill="none"
                      stroke={t.color}
                      strokeDasharray={t.built ? '4 2' : undefined}
                      strokeWidth="1.9"
                      vectorEffect="non-scaling-stroke"
                      d={t.points
                        .map(
                          (p, j) =>
                            `${j === 0 ? 'M' : 'L'}${x(p.frequency).toFixed(4)} ${y(p).toFixed(4)}`,
                        )
                        .join('')}
                    />
                  ))}
                {frequency !== null && (
                  <line
                    x1={x(frequency)}
                    x2={x(frequency)}
                    y1="0"
                    y2="68"
                    stroke="var(--text-primary)"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>
              <input
                type="range"
                min="0"
                max="200"
                value={cursor ?? 100}
                aria-label="Inspect antenna frequency"
                aria-valuetext={fmtFrequency(frequency ?? (start + stop) / 2)}
                onChange={(e) => setCursor(Number(e.target.value))}
                onFocus={() => setCursor(cursor ?? 100)}
                onPointerMove={(e) => {
                  if (e.pointerType === 'mouse') {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setCursor(
                      Math.max(
                        0,
                        Math.min(200, Math.round(((e.clientX - rect.left) * 200) / rect.width)),
                      ),
                    );
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setCursor(null);
                }}
              />
            </div>
          </div>
          <div className="antenna-scale mono">
            <span>{fmtFrequency(start)}</span>
            <span>{fmtFrequency(stop)}</span>
          </div>
          {frequency !== null && (
            <div className="antenna-line">
              <span className="mono">{fmtFrequency(frequency)}</span>
              <button type="button" className="antenna-reset" onClick={() => setCursor(null)}>
                Show extremes
              </button>
            </div>
          )}
        </>
      )}
      <table aria-label="Antenna performance">
        <thead>
          <tr>
            <th>Condition</th>
            <th>VSWR{frequency === null ? ' ↑' : ''}</th>
            <th title="Return loss in dB">RL dB{frequency === null ? ' ↓' : ''}</th>
            <th title="Power delivered to the antenna terminals">
              Port{frequency === null ? ' ↓' : ''}
            </th>
          </tr>
        </thead>
        <tbody>
          {traces.map((trace, i) => {
            const at =
              frequency === null ? null : trace.points.find((p) => p.frequency === frequency);
            const m = at ?? trace.worstMatch;
            const w = at ?? trace.leastPower;
            return (
              <tr key={i}>
                <th scope="row" title={trace.name}>
                  <span className="antenna-dot" style={{ background: trace.color }} />
                  {trace.built ? 'Build · ' : ''}
                  {trace.name}
                  {frequency === null && (
                    <small>
                      {fmtFrequency(limitingPoint(trace, trace.built ? 'vswr' : goal).frequency)}
                    </small>
                  )}
                </th>
                <td title={fmtFrequency(m.frequency)}>{fmtNum(m.vswr, 3)}</td>
                <td title={fmtFrequency(m.frequency)}>{fmtNum(m.returnLossDb, 2)}</td>
                <td
                  title={
                    trace.built
                      ? 'A measured input reflection cannot separate loss from delivered power.'
                      : fmtFrequency(w.frequency)
                  }
                >
                  {trace.built ? '·' : percent(w.power)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {traces.some((t) => t.built) && (
        <div className="muted small">
          Builds are measured at the input. Port power is unknown. Dashed VSWR traces are
          comparisons only.
        </div>
      )}
      <div className="muted small">
        {frequency === null
          ? 'Peak VSWR, minimum return loss and minimum port power. Frequencies mark the selected objective. Drag the plot to inspect.'
          : 'Values at the cursor frequency.'}
      </div>
    </div>
  );
}
