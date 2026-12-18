import './antenna.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  antennaGrid,
  antennaOverlap,
  assessAntennas,
  MAX_ANTENNAS,
  readAntenna,
  type AntennaBand,
  type AntennaStudy,
  type Complex,
  type OptimizeProgress,
} from '@smithonline/core';
import { useDesignStore } from '../store/useDesignStore';
import { useReportJob } from '../store/useJobs';
import { optimizationIndices, tunedElements, type Design } from '../lib/design';
import { designLadder, effectiveElements } from '../lib/realize';
import { fmtFrequency, fmtNum } from '../lib/format';
import { startOptimizer, type OptimizeJob } from '../lib/optimizer';
import {
  ANTENNA_COLORS,
  EMPTY_STUDY,
  addAntennaPair,
  antennaDemo,
  limitingPoint,
  metric,
} from '../lib/antenna';
import { AntennaPlot } from './AntennaPlot';
import { OptimizerParts } from './OptimizerParts';
import { Button } from './ui/Button';
import { Field } from './ui/Field';
import { Progress } from './ui/Progress';
import { Segmented } from './ui/Segmented';

export interface AntennaOverlay {
  readonly design: Design;
  readonly traces: readonly {
    name: string;
    color: string;
    inputs: readonly Complex[];
    worst: Complex;
  }[];
}
export type OverlayHandler = (overlay: AntennaOverlay | null) => void;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const color = (i: number) => ANTENNA_COLORS[i]!;
const rangeText = (b: AntennaBand) => fmtFrequency(b.start) + ' to ' + fmtFrequency(b.stop);

function report(design: Design, study: AntennaStudy) {
  try {
    const grid = antennaGrid(study, true);
    const result = assessAntennas(effectiveElements(design), design.z0, study, grid);
    const colors = study.conditions.flatMap((c, i) => (c.enabled ? [color(i)] : []));
    const traces = result.traces.map((t, i) => ({
      ...t,
      color: colors[i]!,
    }));
    const at = limitingPoint(result.worst, study.goal);
    return { grid, result, traces, at };
  } catch (e) {
    return { error: message(e) };
  }
}

export function AntennaMatcher({ onOverlay }: { onOverlay: OverlayHandler | undefined }) {
  const design = useDesignStore((s) => s.design);
  const next = useDesignStore((s) => s.future[0]);
  const { step, undo, redo } = useDesignStore.getState();
  const study = design.antennas ?? EMPTY_STUDY;
  const { conditions, goal } = study;
  const active = conditions.filter((c) => c.enabled);
  const overlap = antennaOverlap(conditions);
  const band = study.band ?? overlap;
  const check = useMemo(
    () => (conditions.length ? report(design, study) : null),
    [design, study, conditions],
  );
  const summary = check?.result ? check : null;
  const indices = optimizationIndices(design.elements);
  const input = useRef<HTMLInputElement>(null);
  const job = useRef<OptimizeJob | null>(null);
  const mounted = useRef(true);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<OptimizeProgress | null>(null);
  const [notice, setNotice] = useState<{
    design: Design;
    text: string;
    applied?: boolean;
    error?: boolean;
  } | null>(null);
  const undone = notice?.applied && next === notice.design;
  const busy = loading || !!progress;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      job.current?.cancel();
      job.current = null;
    };
  }, []);
  useEffect(() => {
    if (!onOverlay || !summary) return;
    onOverlay({
      design,
      traces: summary.traces.map((t) => ({
        name: t.name,
        color: t.color,
        inputs: t.points.map((p) => p.input),
        worst: limitingPoint(t, goal).input,
      })),
    });
    return () => onOverlay(null);
  }, [design, summary, onOverlay, goal]);
  const stop = () => {
    const running = job.current;
    job.current = null;
    running?.cancel();
    setProgress(null);
    setNotice({ design, text: 'Stopped. The ladder is unchanged.' });
  };
  const label = progress?.total
    ? `Restart ${progress.done} of ${progress.total} · ${active.length} conditions`
    : 'Evaluating antenna conditions';
  useReportJob(
    'optimize',
    progress ? { done: progress.done, total: progress.total, label } : null,
    stop,
  );

  function edit(label: string, updated: AntennaStudy) {
    if (busy) return;
    step(
      label,
      (d) => {
        if (updated.conditions.length) return { ...d, antennas: updated };
        const rest = { ...d };
        delete rest.antennas;
        return rest;
      },
      { undo: true },
    );
  }
  const error = (e: unknown) =>
    setNotice({ design: useDesignStore.getState().design, text: message(e), error: true });
  async function addFiles(files: File[]) {
    if (busy || !files.length) return;
    if (conditions.length + files.length > MAX_ANTENNAS) {
      error(`Choose up to ${MAX_ANTENNAS} conditions in total.`);
      return;
    }
    setLoading(true);
    setNotice(null);
    try {
      const imported = await Promise.all(
        files.map(async (file) => {
          try {
            if (file.size > 2 * 1024 * 1024) throw new Error('File exceeds 2 MiB.');
            return readAntenna(file.name, await file.text());
          } catch (e) {
            throw new Error(file.name + ' · ' + message(e), { cause: e });
          }
        }),
      );
      if (!mounted.current) return;
      if (useDesignStore.getState().design !== design)
        throw new Error('The design changed. Select the files again.');
      // Resolve equal basenames from different measurement folders.
      const list = [...conditions];
      for (const c of imported) {
        let name = c.name;
        for (let n = 2; list.some((t) => t.name === name); n++)
          name = c.name.slice(0, 245) + ' (' + n + ')';
        list.push({ ...c, name });
      }
      edit('Added antenna conditions', { ...study, conditions: list });
    } catch (e) {
      if (mounted.current) error(e);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }
  async function run() {
    if (!band || !summary || !indices.length || busy || job.current) return;
    setNotice(null);
    const ladder = designLadder(design, effectiveElements(design));
    setProgress({ done: 0, total: 0, best: summary.result.cost });
    let started: OptimizeJob | undefined;
    try {
      started = startOptimizer(
        { ladder, frequencies: [band.start, band.stop], antennas: study, options: { indices } },
        setProgress,
      );
      job.current = started;
      const raw = await started.result;
      if (job.current !== started) return;
      if (useDesignStore.getState().design !== design)
        throw new Error(
          'The design changed during optimization. Run again with the current values.',
        );
      const elements = tunedElements(design, raw);
      // Check the as-applied network, including inherited Q, on held-out midpoints.
      const verified = assessAntennas(
        effectiveElements({ ...design, elements }),
        design.z0,
        study,
        summary.grid,
      );
      if (!(verified.cost < summary.result.cost - 1e-12)) {
        setNotice({
          design,
          text: 'No improvement on the verification grid. The ladder is unchanged.',
        });
        return;
      }
      const text = `${goal === 'vswr' ? 'Worst VSWR' : 'Minimum port power'} ${metric(summary.at, goal)} → ${metric(limitingPoint(verified.worst, goal), goal)}`;
      step(text, (d) => ({ ...d, elements }), { undo: true });
      setNotice({ design: useDesignStore.getState().design, text, applied: true });
    } catch (e) {
      if (mounted.current && (!started || job.current === started)) error(e);
    } finally {
      if (mounted.current && (!started || job.current === started)) {
        job.current = null;
        setProgress(null);
      }
    }
  }
  const setBand = (b: AntennaBand) => {
    if (!overlap || b.start < overlap.start || b.stop > overlap.stop || b.start >= b.stop) {
      error('Use increasing frequencies inside the shared band.');
      return;
    }
    edit('Changed antenna band', { ...study, band: b });
  };
  const last = notice && (notice.design === design || undone) ? notice : null;
  const count = conditions.length;
  return (
    <div
      className="tool-panel antenna"
      onPointerDown={(e) => e.stopPropagation()}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="antenna-line">
        <strong>
          Conditions{' '}
          {count > 0 && (
            <span className="muted">
              {active.length}/{count}
            </span>
          )}
        </strong>
        <Button
          size="sm"
          disabled={busy || count >= MAX_ANTENNAS}
          onClick={() => input.current?.click()}
        >
          {loading ? 'Reading…' : '+ Add S1P'}
        </Button>
        <input
          ref={input}
          type="file"
          aria-label="Antenna S1P files"
          multiple
          accept=".s1p"
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            void addFiles(files);
          }}
        />
      </div>
      {!count && (
        <div className="antenna-intro">
          <strong>One ladder, several antenna loads</strong>
          <p>
            Drop S1P files here or add them above. Use the same calibrated feed plane for each
            measurement.
          </p>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => step('Loaded synthetic antenna example', antennaDemo, { undo: true })}
          >
            Try three conditions
          </Button>
          <p className="muted small">
            Synthetic board, enclosure and hand loads near 1 GHz.{' '}
            {design.elements.length
              ? 'Keeps your ladder.'
              : 'Includes an L-C-L ladder with a fixed capacitor.'}
          </p>
        </div>
      )}
      {count > 0 && (
        <>
          <div className="antenna-list">
            {conditions.map((c, i) => (
              <div key={i} className="antenna-condition">
                <label>
                  <input
                    type="checkbox"
                    checked={c.enabled}
                    aria-label={`Include ${c.name}`}
                    disabled={busy}
                    onChange={() =>
                      edit('Changed active antenna conditions', {
                        ...study,
                        conditions: conditions.map((v, j) =>
                          i === j ? { ...v, enabled: !v.enabled } : v,
                        ),
                      })
                    }
                  />
                  <span
                    className="antenna-dot"
                    style={{ background: c.enabled ? color(i) : 'var(--border-strong)' }}
                  />
                  <span className="antenna-file" title={c.name}>
                    {c.name}
                    <small>
                      {rangeText({
                        start: c.points[0]!.frequency,
                        stop: c.points.at(-1)!.frequency,
                      })}{' '}
                      · {c.z0} Ω · {c.points.length} pts
                    </small>
                  </span>
                </label>
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={busy}
                  aria-label={`Remove ${c.name}`}
                  onClick={() =>
                    edit('Removed antenna condition', {
                      ...study,
                      conditions: conditions.filter((_, j) => i !== j),
                    })
                  }
                >
                  ×
                </Button>
              </div>
            ))}
          </div>
          {overlap && band && (
            <>
              <div className="antenna-line">
                <span>Shared band · {rangeText(overlap)}</span>
                {study.band && (
                  <button
                    className="antenna-reset"
                    disabled={busy}
                    onClick={() => edit('Use full antenna overlap', { conditions, goal })}
                  >
                    Reset
                  </button>
                )}
              </div>
              <fieldset disabled={busy} className="antenna-band">
                <Field
                  label="From"
                  ariaLabel="Antenna band start"
                  unit="Hz"
                  digits={8}
                  width="8em"
                  value={band.start}
                  onCommit={(start) => setBand({ ...band, start })}
                />
                <Field
                  label="To"
                  ariaLabel="Antenna band stop"
                  unit="Hz"
                  digits={8}
                  width="8em"
                  value={band.stop}
                  onCommit={(stop) => setBand({ ...band, stop })}
                />
              </fieldset>
            </>
          )}
          <Segmented
            ariaLabel="Antenna objective"
            radio
            size="sm"
            value={goal}
            options={[
              { value: 'vswr', label: 'Minimize VSWR', disabled: busy },
              { value: 'power', label: 'Maximize power', disabled: busy },
            ]}
            onChange={(goal) => edit('Changed antenna objective', { ...study, goal })}
          />
          {check?.error && (
            <div role="alert" className="row danger">
              {check.error}
            </div>
          )}
          {!design.elements.length && band && (
            <div className="actions">
              <Button
                disabled={busy}
                onClick={() =>
                  step(
                    'Added series L and shunt C',
                    (d) => addAntennaPair(d, (band.start + band.stop) / 2),
                    { undo: true },
                  )
                }
              >
                Add L-C pair
              </Button>
            </div>
          )}
          {design.elements.length > 0 && <OptimizerParts busy={busy} compact />}
          {progress && (
            <Progress
              ariaLabel="Antenna optimizer"
              done={progress.done}
              total={progress.total}
              label={label}
            />
          )}
        </>
      )}
      {last && (
        <div
          role={last.error ? 'alert' : 'status'}
          className={last.error ? 'row danger' : 'row result'}
        >
          {last.text}
          {undone ? ' (undone)' : ''}
        </div>
      )}
      {count > 0 && (
        <>
          <div className="actions">
            {progress ? (
              <Button onClick={stop}>Stop</Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => void run()}
                disabled={busy || !summary || !indices.length}
              >
                Optimize antennas
              </Button>
            )}
            {last?.applied && !busy && (
              <Button onClick={() => (undone ? redo() : undo())}>
                {undone ? 'Reapply' : 'Undo'}
              </Button>
            )}
          </div>
          {summary && band && (
            <>
              <div className="antenna-result">
                <div className="antenna-line">
                  <span>{goal === 'vswr' ? 'Worst VSWR' : 'Minimum port power'}</span>
                  <strong className="mono">{metric(summary.at, goal)}</strong>
                </div>
                <div className="antenna-line small">
                  <b>{summary.result.worst.name}</b>
                  <span>{fmtFrequency(summary.at.frequency)}</span>
                </div>
              </div>
              <AntennaPlot traces={summary.traces} goal={goal} band={band} />
            </>
          )}
          <div className="row small">
            Curves show the nominal ladder input at {fmtNum(design.z0, 2)} Ω. Rings mark the
            limiting points. The original load and sweep stay separate.
          </div>
          <details className="row small">
            <summary>Measurements and power</summary>
            Use a common feed plane. Complex S11 is interpolated in each file’s reference. Each
            trace includes all in-band samples, a 201-point grid and verification midpoints. No
            extrapolation. Port power is the share of available source power reaching the antenna
            terminals, including mismatch and ladder loss. Radiation efficiency is unknown. Save
            JSON or a project to keep measurements. Share links omit them.
          </details>
        </>
      )}
    </div>
  );
}
