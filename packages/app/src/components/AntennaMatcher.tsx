import './antenna.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  antennaGrid,
  activeLoads,
  WIFI_24,
  type AntennaStock,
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
import { designLadder } from '../lib/realize';
import { fmtFrequency, fmtNum } from '../lib/format';
import { startOptimizer, type OptimizeJob } from '../lib/optimizer';
import {
  ANTENNA_COLORS,
  EMPTY_STUDY,
  applyStock,
  antennaNetwork,
  antennaDemo,
  limitingPoint,
  metric,
} from '../lib/antenna';
import { elementSummary, elementName } from '../lib/elements';
import { PcbLadder, StockSearch } from './AntennaSetup';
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
    const result = assessAntennas(antennaNetwork(design), design.z0, study, grid);
    const colors = study.conditions.flatMap((c, i) => (c.enabled && !c.built ? [color(i)] : []));
    const traces = result.traces.map((t, i) => ({
      ...t,
      color: colors[i]!,
    }));
    const at = limitingPoint(result.worst, study.goal);
    const band = study.band ?? antennaOverlap(study.conditions)!;
    const omitted: string[] = [];
    const measured = study.conditions.flatMap((c, i) => {
      if (!c.built || !c.enabled) return [];
      if (c.points[0]!.frequency > band.start || c.points.at(-1)!.frequency < band.stop) {
        omitted.push(c.name);
        return [];
      }
      const t = assessAntennas([], design.z0, {
        ...study,
        goal: 'vswr',
        conditions: [{ ...c, built: false }],
        band,
      }).worst;
      return [{ ...t, color: color(i), built: true }];
    });
    return { grid, result, traces: [...traces, ...measured], at, omitted };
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
  const active = activeLoads(conditions);
  const [span, setSpan] = useState<'full' | 'wifi' | 'custom'>(() =>
    conditions[0]?.points[0]?.frequency === WIFI_24.start &&
    conditions[0].points.at(-1)?.frequency === WIFI_24.stop
      ? 'wifi'
      : 'full',
  );
  const [custom, setCustom] = useState(WIFI_24);
  const [built, setBuilt] = useState(false);
  const [retry, setRetry] = useState<File[]>([]);
  const [stockRun, setStockRun] = useState(false);
  const [offer, setOffer] = useState<{
    design: Design;
    elements: Design['elements'];
    text: string;
    count: number;
    indices: readonly number[];
    worse: boolean;
  } | null>(null);
  const importBand = span === 'wifi' ? WIFI_24 : span === 'custom' ? custom : undefined;
  const isBuild = built && conditions.some((c) => !c.built);
  const overlap = antennaOverlap(conditions);
  const band = study.band ?? overlap;
  const check = useMemo(
    () => (conditions.length ? report(design, study) : null),
    [design, study, conditions],
  );
  const summary = check?.result ? check : null;
  const indices = optimizationIndices(design.elements);
  const stockIndices = indices.filter((i) => ['L', 'C'].includes(design.elements[i]!.kind));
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
        worst: limitingPoint(t, 'built' in t ? 'vswr' : goal).input,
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
    ? `${stockRun ? 'Combination' : 'Restart'} ${progress.done} of ${progress.total} · ${active.length} conditions`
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
  async function addFiles(files: File[], selected = importBand) {
    if (busy || !files.length) return;
    if (conditions.length + files.length > MAX_ANTENNAS) {
      error(`Choose up to ${MAX_ANTENNAS} conditions in total.`);
      return;
    }
    setOffer(null);
    setLoading(true);
    setRetry([]);
    setNotice(null);
    try {
      const imported = await Promise.all(
        files.map(async (file) => {
          try {
            if (file.size > 2 * 1024 * 1024) throw new Error('File exceeds 2 MiB.');
            const raw = await file.text();
            const c = readAntenna(file.name, raw, selected);
            return isBuild ? { ...c, built: true } : c;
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
      edit(isBuild ? 'Added measured builds' : 'Added antenna loads', {
        ...study,
        conditions: list,
      });
      if (selected)
        setNotice({
          design: useDesignStore.getState().design,
          text:
            'Imported only ' +
            rangeText(selected) +
            '. Outside rows omitted. Band edges use bracketing data.',
        });
    } catch (e) {
      if (mounted.current) {
        if (
          !selected &&
          /passive antenna|samples per S1P/.test(message(e)) &&
          useDesignStore.getState().design === design
        )
          setRetry(files);
        error(e);
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }
  function apply(elements: Design['elements'], text: string) {
    step(text, (d) => ({ ...d, elements }), { undo: true });
    setNotice({ design: useDesignStore.getState().design, text, applied: true });
    setOffer(null);
  }
  async function run(stock?: AntennaStock) {
    if (!band || !summary || !indices.length || busy || job.current) return;
    setNotice(null);
    setOffer(null);
    setStockRun(!!stock);
    const ladder = designLadder(design, antennaNetwork(design));
    setProgress({ done: 0, total: 0, best: summary.result.cost });
    let started: OptimizeJob | undefined;
    try {
      started = startOptimizer(
        {
          ladder,
          frequencies: [band.start, band.stop],
          antennas: study,
          ...(stock ? { stock } : {}),
          options: { indices: stock ? stockIndices : indices },
        },
        setProgress,
      );
      job.current = started;
      const raw = await started.result;
      if (job.current !== started) return;
      if (useDesignStore.getState().design !== design)
        throw new Error(
          'The design changed during optimization. Run again with the current values.',
        );
      const elements = stock ? applyStock(design, raw) : tunedElements(design, raw);
      // Check the as-applied network, including inherited Q, on held-out midpoints.
      const verified = assessAntennas(
        antennaNetwork({ ...design, elements }),
        design.z0,
        study,
        summary.grid,
      );
      const text = `${goal === 'vswr' ? 'Worst VSWR' : 'Minimum port power'} ${metric(summary.at, goal)} → ${metric(limitingPoint(verified.worst, goal), goal)}`;
      if (stock) {
        if (Math.abs(verified.cost - raw.after) > 1e-9)
          throw new Error('Applied values do not reproduce the stock score.');
        setOffer({
          design,
          elements,
          text,
          count: raw.evaluations,
          indices: raw.indices,
          worse: verified.cost > summary.result.cost + 1e-12,
        });
        return;
      }
      if (!(verified.cost < summary.result.cost - 1e-12)) {
        setNotice({
          design,
          text: 'No improvement on the verification grid. The ladder is unchanged.',
        });
        return;
      }
      apply(elements, text);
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
      <fieldset className="antenna-settings" disabled={busy}>
        <legend>Import S1P</legend>
        <label>
          Keep
          <select
            aria-label="Import frequency band"
            value={span}
            onChange={(e) => setSpan(e.target.value as typeof span)}
          >
            <option value="full">Full file</option>
            <option value="wifi">Wi-Fi 2.4 GHz · 2400 to 2483.5 MHz</option>
            <option value="custom">Custom band</option>
          </select>
        </label>
        {span === 'custom' && (
          <div className="antenna-band">
            <Field
              label="From"
              ariaLabel="Import start"
              unit="Hz"
              width="8em"
              digits={8}
              value={custom.start}
              onCommit={(start) => setCustom({ ...custom, start })}
            />
            <Field
              label="To"
              ariaLabel="Import stop"
              unit="Hz"
              width="8em"
              digits={8}
              value={custom.stop}
              onCommit={(stop) => setCustom({ ...custom, stop })}
            />
          </div>
        )}
        {conditions.some((c) => !c.built) && (
          <label>
            File role
            <select
              aria-label="S1P role"
              value={isBuild ? 'build' : 'load'}
              onChange={(e) => setBuilt(e.target.value === 'build')}
            >
              <option value="load">Bare load · optimize</option>
              <option value="build">Measured build · compare only</option>
            </select>
          </label>
        )}
        {isBuild && (
          <div className="small">
            Already matched. The ladder is never applied again. Measurements do not affect the
            search.
          </div>
        )}
        {importBand && (
          <div className="small">
            Applies to new imports only. Both samples bracketing each edge must be passive.
          </div>
        )}
      </fieldset>
      {retry.length > 0 && notice?.error && notice.design === design && (
        <div className="antenna-retry">
          <b>Check only the operating band</b>
          <div>Outside rows will be omitted. Invalid in-band data still stops the import.</div>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              if (span === 'full') setSpan('wifi');
              void addFiles(retry, importBand ?? WIFI_24);
            }}
          >
            {span === 'custom' ? 'Retry custom band' : 'Retry Wi-Fi 2.4 GHz'}
          </Button>
        </div>
      )}
      <div className="antenna-line">
        <strong>
          Conditions{' '}
          {count > 0 && (
            <span className="muted">
              {conditions.filter((c) => c.enabled).length}/{count}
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
            Start with the unmatched antenna at the PCB pads. Select the import band above, then
            drop or add S1P files. Import populated boards separately as measured builds.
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
                <select
                  className="antenna-role"
                  aria-label={'Role of ' + c.name}
                  disabled={busy}
                  value={c.built ? 'build' : 'load'}
                  onChange={(e) => {
                    const built = e.target.value === 'build';
                    edit('Changed measurement role', {
                      ...study,
                      conditions: conditions.map((v, j) => (j === i ? { ...v, built } : v)),
                    });
                  }}
                >
                  <option value="load">Load</option>
                  <option value="build">Build</option>
                </select>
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
                    onClick={() =>
                      edit('Use full antenna overlap', {
                        conditions,
                        goal,
                        ...(study.sourceX !== undefined ? { sourceX: study.sourceX } : {}),
                      })
                    }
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
          <details className="row">
            <summary>
              Radio output · {fmtNum(design.z0, 2)} {study.sourceX && study.sourceX < 0 ? '-' : '+'}{' '}
              j{fmtNum(Math.abs(study.sourceX ?? 0), 2)} Ω
            </summary>
            <fieldset className="antenna-band" disabled={busy}>
              <Field
                label="R"
                unit="Ω"
                ariaLabel="Source resistance"
                width="7em"
                value={design.z0}
                onCommit={(z0) => {
                  if (z0 > 0)
                    step('Changed source and design Z0', (d) => ({ ...d, z0 }), { undo: true });
                  else error('Use positive source resistance.');
                }}
              />
              <Field
                label="X"
                unit="Ω"
                ariaLabel="Source reactance"
                width="7em"
                value={study.sourceX ?? 0}
                onCommit={(sourceX) => edit('Changed source reactance', { ...study, sourceX })}
              />
            </fieldset>
            <div className="small">
              R changes design Z0. X is constant across this band. Use the actual source impedance,
              not the desired load.
            </div>
          </details>
          {!!study.sourceX && (
            <div className="row small">
              VSWR and RL use equivalent source mismatch to the conjugate target. Smith traces use
              real Z0.
            </div>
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
            <PcbLadder busy={busy} frequency={(band.start + band.stop) / 2} />
          )}
          {design.elements.length > 0 && <OptimizerParts busy={busy} compact />}
          {summary && band && stockIndices.length > 0 && (
            <StockSearch
              onEdit={() => setOffer(null)}
              busy={busy}
              band={band}
              onRun={(s) => void run(s)}
            />
          )}
          {offer?.design === design && !busy && (
            <div className="antenna-retry">
              <b>
                Best of {offer.count} {offer.count === 1 ? 'combination' : 'combinations'}
              </b>
              {offer.indices.map((i) => (
                <div key={i}>
                  {i + 1} · {elementName(offer.elements[i]!)} · {elementSummary(offer.elements[i]!)}
                </div>
              ))}
              <div>{offer.text}</div>
              {offer.worse && <div className="danger">Worse than the current network.</div>}
              <Button size="sm" onClick={() => apply(offer.elements, offer.text)}>
                Apply combination
              </Button>
            </div>
          )}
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
          {summary && summary.omitted.length > 0 && (
            <div className="row danger">
              Build outside the selected band · {summary.omitted.join(', ')}
            </div>
          )}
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
            Continuous optimization uses nominal values, Q, package and board settings. For discrete
            values use Search available parts. Rings mark limiting points. The ordinary load and
            sweep stay separate.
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
