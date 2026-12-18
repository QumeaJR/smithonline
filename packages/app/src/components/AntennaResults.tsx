import { useState } from 'react';
import { type AntennaGoal, type AntennaStudy } from '@smithonline/core';
import { type Design } from '../lib/design';
import { bandName, type BandReport, worstPoint } from '../lib/antennaWorkflow';
import { metric, limitingPoint } from '../lib/antenna';
import { elementName, elementSummary } from '../lib/elements';
import { fmtFrequency } from '../lib/format';
import { useDesignStore } from '../store/useDesignStore';
import { AntennaPlot } from './AntennaPlot';
import { Button } from './ui/Button';

export function Bill({ elements }: Pick<Design, 'elements'>) {
  return (
    <ol className="aw-parts" aria-label="Parts from radio to antenna">
      {elements
        .slice()
        .reverse()
        .map((el) => (
          <li key={el.id}>
            <span>
              {elementName(el)} {el.fixedForOptimization ? '· fixed' : ''}
            </span>
            <b>{elementSummary(el)}</b>
          </li>
        ))}
    </ol>
  );
}

export function Scores({ reports, goal }: { reports: readonly BandReport[]; goal: AntennaGoal }) {
  const before = worstPoint(reports, 'before', goal);
  const after = worstPoint(reports, 'after', goal);
  const beforePower = Math.min(...reports.flatMap((r) => r.barePower));
  const afterPower = Math.min(...reports.flatMap((r) => r.networkPower));
  const improves =
    goal === 'vswr' ? after.vswr < before.vswr - 1e-10 : after.power > before.power + 1e-10;
  return (
    <>
      <div className="antenna-result">
        <div className="antenna-line">
          <span>{goal === 'vswr' ? 'Worst VSWR' : 'Minimum port power'}</span>
          <span>{fmtFrequency(after.frequency)}</span>
        </div>
        <div className="antenna-line">
          <b>Bare → Network</b>
          <strong>
            {metric(before, goal)} → {metric(after, goal)}
          </strong>
        </div>
        {reports.length > 1 &&
          reports.map((r) => (
            <div className="antenna-line" key={r.band.start}>
              <span>{bandName(r.band)}</span>
              <b>{metric(limitingPoint(r.after, goal), goal)}</b>
            </div>
          ))}
      </div>
      {goal === 'vswr' && improves && afterPower < beforePower - 1e-6 && (
        <p className="aw-warning aw-note">
          Minimum antenna port power falls from {(beforePower * 100).toFixed(2)}% to{' '}
          {(afterPower * 100).toFixed(2)}%. Try maximizing minimum port power.
        </p>
      )}
      {!improves && (
        <p className="aw-warning" role="status">
          This network does not improve on the bare antenna. Try a different topology or leave it
          unmatched.
        </p>
      )}
    </>
  );
}

export function Performance({
  reports,
  study,
  preview = false,
}: {
  preview?: boolean;
  reports: readonly BandReport[];
  study: AntennaStudy;
}) {
  const [index, setIndex] = useState(0);
  const [override, setOverride] = useState<AntennaGoal | null>(null);
  const r = reports[index] ?? reports[0]!;
  const built = r.traces.some((t) => t.built);
  const goal = override ?? (built ? 'vswr' : study.goal);
  return (
    <>
      {reports.length > 1 && (
        <label className="aw-choice">
          Inspect band
          <select
            value={reports.indexOf(r)}
            onChange={(e) => {
              const i = Number(e.target.value);
              setIndex(i);
              const { start, stop } = reports[i]!.band;
              if (!preview) useDesignStore.getState().setFrequency(start + (stop - start) / 2);
            }}
          >
            {reports.map(({ band }, i) => (
              <option key={band.start} value={i}>
                {bandName(band)}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="antenna-line">
        <b>{goal === 'vswr' ? 'VSWR' : 'Antenna port power'}</b>
        <button
          type="button"
          className="antenna-reset"
          onClick={() => setOverride(goal === 'vswr' ? 'power' : 'vswr')}
        >
          {goal === 'vswr' ? 'Show port power' : 'Show VSWR'}
        </button>
      </div>
      <AntennaPlot
        key={r.band.start + '-' + r.band.stop}
        traces={r.traces}
        goal={goal}
        band={r.band}
      />
      {r.omitted.length > 0 && (
        <p role="alert" className="aw-warning">
          Cannot compare in this band. Check coverage and passivity for {r.omitted.join(', ')}.
        </p>
      )}
    </>
  );
}

export function TraceList({
  study,
  built,
  busy,
  onChange,
}: {
  study: AntennaStudy;
  built: boolean;
  busy: boolean;
  onChange: (updated: AntennaStudy) => void;
}) {
  const list = study.conditions.filter((c) => !!c.built === built);
  const active = list.filter((c) => c.enabled);
  if (!list.length || (!built && list.length === 1)) return null;
  return (
    <div className="antenna-list">
      {list.map((c, i) => {
        const required = !built && active.length === 1 && c.enabled;
        return (
          <div className="antenna-condition" key={c.name + i}>
            <label>
              <input
                type="checkbox"
                aria-label={'Include ' + c.name}
                checked={c.enabled}
                disabled={busy || required}
                onChange={() =>
                  onChange({
                    ...study,
                    conditions: study.conditions.map((t) =>
                      t === c ? { ...t, enabled: !c.enabled } : t,
                    ),
                  })
                }
              />
              <span className="antenna-file" title={c.name}>
                {c.name}
                <small>
                  {c.points.length} samples · {c.z0} Ω
                </small>
              </span>
            </label>
            {!built &&
              c.enabled &&
              (c === active[0] ? (
                <small>On chart</small>
              ) : (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    onChange({
                      ...study,
                      conditions: [c, ...study.conditions.filter((t) => t !== c)],
                    })
                  }
                >
                  Show
                </Button>
              ))}
            <Button
              size="sm"
              variant="quiet"
              aria-label={'Remove ' + c.name}
              disabled={busy || required}
              onClick={() =>
                onChange({ ...study, conditions: study.conditions.filter((t) => t !== c) })
              }
            >
              ×
            </Button>
          </div>
        );
      })}
    </div>
  );
}
