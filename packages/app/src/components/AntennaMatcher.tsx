import './antenna.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  antennaGrid,
  activeLoads,
  type AntennaStock,
  type AntennaStockResult,
  type StockToleranceReport,
  assessAntennas,
  readRawAntenna,
  type AntennaBand,
  type AntennaStudy,
  type Complex,
  type OptimizeProgress,
} from '@smithonline/core';
import { useDesignStore } from '../store/useDesignStore';
import { useReportJob } from '../store/useJobs';
import { optimizationIndices, tunedElements, type Design } from '../lib/design';
import { designLadder } from '../lib/realize';
import { fmtFrequency, fmtComplex } from '../lib/format';
import { startOptimizer, type OptimizeJob } from '../lib/optimizer';
import {
  EMPTY_STUDY,
  applyStock,
  stockCase,
  antennaNetwork,
  antennaDemo,
  limitingPoint,
  metric,
} from '../lib/antenna';

import { StockToleranceResult } from './AntennaStockTolerance';
import { NetworkSetup, StockSearch } from './AntennaSetup';

import { Button } from './ui/Button';

import { Progress } from './ui/Progress';
import { Bill, Performance, Scores, TraceList } from './AntennaResults';
import { AntennaVerification } from './AntennaVerification';
import { AntennaBands } from './AntennaBands';
import { linkAntenna } from '../lib/antennaLink';
import { openImportText } from '../lib/importDialog';
import {
  addTraces,
  bandName,
  compareBands,
  selectedBands,
  withBands,
  problem as message,
  type MatchStep,
} from '../lib/antennaWorkflow';

import { AntennaSteps } from './AntennaSteps';

export interface AntennaOverlay {
  readonly design: Design;
  readonly traces: readonly {
    name: string;
    color: string;
    inputs: readonly Complex[];
    frequencies: readonly number[];
    worst: Complex;
    measured?: boolean;
  }[];
}
export type OverlayHandler = (overlay: AntennaOverlay | null) => void;

function assess(design: Design, study: AntennaStudy) {
  try {
    const grid = antennaGrid(study, true);
    const result = assessAntennas(antennaNetwork(design), design.z0, study, grid);
    return { grid, result, at: limitingPoint(result.worst, study.goal) };
  } catch (e) {
    return { error: message(e) };
  }
}

export function AntennaMatcher({
  onOverlay,
  initialStep,
}: {
  onOverlay: OverlayHandler | undefined;
  initialStep?: MatchStep | undefined;
}) {
  const design = useDesignStore((s) => s.design);
  const { step, undo, redo } = useDesignStore.getState();
  const next = useDesignStore((s) => s.future[0]);
  const study = design.antennas ?? EMPTY_STUDY;
  const { conditions, goal } = study;
  const active = activeLoads(conditions);
  const primary = active[0] ?? conditions.find((c) => !c.built);
  const linked = !!study.bands?.length;
  const [stage, setStage] = useState<MatchStep>(
    initialStep ?? (design.elements.length ? 'results' : 'circuit'),
  );
  const screen = !linked
    ? 'bands'
    : stage !== 'bands' && !design.elements.length
      ? 'circuit'
      : stage;
  const [draft, setDraft] = useState<{ study: AntennaStudy; bands: readonly AntennaBand[] } | null>(
    null,
  );
  const bands = selectedBands(study);
  const selected = draft?.study === study ? draft.bands : bands;
  const band = bands.length ? { start: bands[0]!.start, stop: bands.at(-1)!.stop } : undefined;
  const body = useRef<HTMLDivElement>(null);
  const check = useMemo(() => (linked ? assess(design, study) : null), [linked, design, study]);
  const summary = check?.result ? check : null;
  const [stockRun, setStockRun] = useState(false);
  const [corner, previewCorner] = useState(-1);
  const [offer, setOffer] = useState<{
    design: Design;
    elements: Design['elements'];
    text: string;
    count: number;
    inventory: NonNullable<Design['antennaInventory']>;
    worse: boolean;
    tolerance?: StockToleranceReport;
  } | null>(null);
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

  const proposed = screen === 'search' && offer?.design === design ? offer : null;
  const reports = useMemo(() => {
    if (!linked || design.realize.enabled) return [];
    try {
      if (!proposed) return compareBands(design, study);
      const limit = proposed.tolerance?.bands[corner];
      const elements = limit ? stockCase(proposed.elements, limit) : proposed.elements;
      return compareBands({ ...design, elements }, study);
    } catch {
      return [];
    }
  }, [design, proposed, study, linked, corner]);
  useEffect(() => {
    if (!onOverlay || !reports.length) return;
    onOverlay({
      design,
      traces: reports.flatMap((r) =>
        r.traces
          .filter((t) => !t.reference)
          .map((t) => ({
            name: t.name,
            color: t.color,
            inputs: t.points.map((p) => p.input),
            frequencies: t.points.map((p) => p.frequency),
            worst: limitingPoint(t, t.built ? 'vswr' : goal).input,
            measured: !!t.built,
          })),
      ),
    });
    return () => onOverlay(null);
  }, [onOverlay, design, reports, goal]);
  useEffect(() => {
    body.current?.scrollIntoView?.({ block: 'start' });
  }, [screen, proposed]);
  function go(s: MatchStep) {
    setStage(s);
    setOffer(null);
    setNotice(null);
    setDraft(null);
  }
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

  function error(e: unknown) {
    setNotice({ design: useDesignStore.getState().design, text: message(e), error: true });
  }
  function update(updated: AntennaStudy, reset = false) {
    const normalized = withBands(updated, reset ? selected : selectedBands(updated));
    const current = normalized.bands!.some(
      (b) => design.frequency >= b.start && design.frequency <= b.stop,
    );
    const linkedDesign = linkAntenna(
      design,
      normalized,
      !reset && current ? design.frequency : undefined,
    );
    step(reset ? 'Updated operating bands' : 'Updated antenna measurements', () => linkedDesign, {
      undo: true,
    });
    return useDesignStore.getState().design.antennas === normalized;
  }
  function change(updated: AntennaStudy) {
    try {
      if (draft?.study === study) updated = withBands(updated, selected);
      if (update(updated)) {
        setDraft(null);
        setNotice(null);
      }
    } catch (e) {
      error(e);
    }
  }
  const built = screen === 'results';
  async function addFiles(files: File[]) {
    if (busy || !files.length) return;
    setLoading(true);
    setNotice(null);
    setOffer(null);
    try {
      if (!primary || (screen !== 'bands' && !built)) {
        if (files.length !== 1) throw new Error('Open one antenna first, then add conditions.');
        const f = files[0]!;
        if (f.size > 2 * 1024 * 1024) throw new Error('File exceeds 2 MiB.');
        const text = await f.text();
        if (mounted.current) openImportText(f.name, text);
        return;
      }
      const imported = await Promise.all(
        files.map(async (f) => {
          if (f.size > 2 * 1024 * 1024) throw new Error(f.name + ' exceeds 2 MiB.');
          return readRawAntenna(f.name, await f.text());
        }),
      );
      if (!mounted.current) return;
      if (useDesignStore.getState().design !== design)
        throw new Error('The design changed. Select the files again.');
      change(addTraces(withBands(study, selected), imported, built));
    } catch (e) {
      if (mounted.current) error(e);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }
  function apply({ elements, text, inventory }: NonNullable<typeof offer>) {
    setStage('results');
    step(text, (d) => ({ ...d, elements, antennaInventory: inventory }), { undo: true });
    setNotice({ design: useDesignStore.getState().design, text, applied: true });
    setOffer(null);
  }
  async function run(inventory: NonNullable<Design['antennaInventory']>, stock?: AntennaStock) {
    if (!band || !summary || !indices.length || busy || job.current) return;
    setNotice(null);
    setOffer(null);
    setStockRun(!!stock);
    previewCorner(-1);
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
      const raw: AntennaStockResult = await started.result;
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
        const tolerance = raw.tolerance;
        if (stock.kind === 'values' && stock.tolerances?.length) {
          if (
            !tolerance ||
            tolerance.bands.length !== bands.length ||
            tolerance.cases !== 3 ** stock.tolerances.length ||
            Math.abs(tolerance.nominal - verified.cost) > 1e-9 ||
            Math.abs(tolerance.worst - Math.max(...tolerance.bands.map((b) => b.cost))) > 1e-9
          )
            throw new Error('Incomplete tolerance result. Run the search again.');
          for (const row of tolerance.bands) {
            const actual = antennaNetwork({ ...design, elements: stockCase(elements, row) });
            const frames = summary.grid.filter(
              ({ frequency: f }) => f >= row.band.start && f <= row.band.stop,
            );
            const verify = assessAntennas(actual, design.z0, study, frames);
            if (!(Math.abs(verify.cost - row.cost) <= 1e-9))
              throw new Error('The tolerance case could not be reproduced.');
          }
        }
        setOffer({
          design,
          elements,
          ...(tolerance ? { tolerance } : {}),
          text,
          count: raw.evaluations,
          inventory,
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
      setOffer({
        design,
        elements,
        text,
        count: raw.evaluations,
        inventory,
        worse: false,
      });
    } catch (e) {
      if (mounted.current && (!started || job.current === started)) error(e);
    } finally {
      if (mounted.current && (!started || job.current === started)) {
        job.current = null;
        setProgress(null);
      }
    }
  }
  function commitBands() {
    try {
      if (update(study, true)) go('circuit');
    } catch (e) {
      error(e);
    }
  }
  const last = notice && (notice.design === design || undone) ? notice : null;
  const fileButton = (text: string, primaryAction = false) => (
    <Button
      variant={primaryAction ? 'primary' : 'secondary'}
      disabled={busy}
      onClick={() => input.current?.click()}
    >
      {text}
    </Button>
  );
  const changeStudy = (s: AntennaStudy) => change(s);
  const resultBands = reports.length > 0;
  const labelGoal = goal === 'vswr' ? 'worst VSWR' : 'minimum antenna port power';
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
      <input
        type="file"
        aria-label={built ? 'Measured build S1P' : 'Antenna load S1P'}
        hidden
        accept=".s1p"
        multiple={!!primary}
        ref={input}
        onChange={(e) => {
          void addFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      {!primary ? (
        <div className="antenna-intro">
          <h3>Match a measured antenna</h3>
          <p>
            Open the bare antenna at the matching pads. Choose one or more bands, then set up the
            PCB and radio.
          </p>
          {fileButton('Open antenna S1P', true)}
          <p>Or drop a file here.</p>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              step(
                'Loaded synthetic antenna example',
                (d) => {
                  const example = antennaDemo(d);
                  return linkAntenna(
                    example,
                    withBands(example.antennas!, [{ start: 950e6, stop: 1050e6 }]),
                  );
                },
                { undo: true },
              );
              go('bands');
            }}
          >
            Try three conditions
          </Button>
          <p>Synthetic board, enclosure and hand loads near 1 GHz.</p>
        </div>
      ) : (
        <>
          <AntennaSteps
            body={body}
            screen={screen}
            busy={busy}
            proposed={!!proposed}
            commitBands={commitBands}
            go={go}
          />
          <div className="aw-id">
            <b title={primary.name}>{primary.name}</b>
            <span>{primary.z0} Ω S1P</span>
          </div>
          {screen !== 'bands' && (
            <div className="aw-info">
              <div>{bands.map(bandName).join(' · ')}</div>
              <div className="antenna-line">
                <span>Antenna · {fmtFrequency(design.frequency)}</span>
                <b>{fmtComplex(design.load)} Ω</b>
              </div>
            </div>
          )}
          {screen === 'bands' && (
            <>
              <h3>Choose operating bands</h3>
              <AntennaBands
                condition={primary}
                bands={selected}
                onChange={(b) => {
                  setDraft({ study, bands: b });
                  setNotice(null);
                }}
              />
              <TraceList study={study} built={false} busy={busy} onChange={changeStudy} />
              {fileButton('Add bare condition')}
              <p>
                Only add unmatched antennas at the same feed plane. One network must work across all
                enabled loads and bands.
              </p>
              <div className="aw-actions">
                <Button disabled={busy} variant="primary" onClick={commitBands}>
                  Next · Network
                </Button>
              </div>
            </>
          )}
          {screen === 'circuit' && (
            <NetworkSetup
              key={design.z0 + '-' + study.sourceX}
              design={design}
              back={() => go('bands')}
              next={() => go('search')}
            />
          )}
          {design.realize.enabled && screen !== 'bands' && (
            <div className="aw-warning" role="alert">
              Realize rounds component values separately. Turn it off to check and optimize the
              exact listed parts.
              <div>
                <Button
                  size="sm"
                  onClick={() => useDesignStore.getState().setRealize({ enabled: false })}
                >
                  Turn off Realize
                </Button>
              </div>
            </div>
          )}
          {!design.realize.enabled && screen === 'search' && (
            <>
              <div className="aw-stage" hidden={!!proposed}>
                <h3>Optimize across {bands.length === 1 ? 'the band' : bands.length + ' bands'}</h3>
                <label className="aw-choice">
                  Objective
                  <select
                    aria-label="Antenna objective"
                    value={goal}
                    disabled={busy}
                    onChange={(e) =>
                      change({ ...study, goal: e.target.value === 'power' ? 'power' : 'vswr' })
                    }
                  >
                    <option value="vswr">Minimize worst VSWR</option>
                    <option value="power">Maximize minimum port power</option>
                  </select>
                </label>
                {goal === 'power' && (
                  <p>
                    Power at the antenna terminals includes network loss. Radiation efficiency is
                    unknown.
                  </p>
                )}
                {summary && (
                  <p>
                    Current {labelGoal} <b>{metric(summary.at, goal)}</b> at{' '}
                    {fmtFrequency(summary.at.frequency)}.
                  </p>
                )}
                <StockSearch
                  busy={busy || !summary}
                  band={band!}
                  onRun={run}
                  onEdit={() => {
                    setOffer(null);
                    setNotice(null);
                  }}
                  offered={!!proposed}
                />
                {progress && (
                  <>
                    <Progress ariaLabel="Antenna optimization" {...progress} label={label} />
                    <Button onClick={stop}>Stop</Button>
                  </>
                )}
              </div>
              {proposed && resultBands && (
                <>
                  <h3>Proposed network</h3>
                  <p className="aw-note">
                    The colored curves preview the selected bands. Build to update the schematic.
                  </p>
                  <Bill elements={proposed.elements} />
                  <p>
                    {stockRun ? 'Best of ' + proposed.count + ' combinations' : 'Continuous search'}{' '}
                    · {proposed.tolerance ? 'Nominal, current to proposed' : 'Current to proposed'}{' '}
                    {proposed.text}
                  </p>
                  {proposed.worse && (
                    <p className="aw-warning" role="alert">
                      {proposed.tolerance
                        ? 'At nominal values this pick performs worse than the current network.'
                        : 'These stock values perform worse than your current network.'}
                    </p>
                  )}
                  {proposed.tolerance && (
                    <StockToleranceResult
                      report={proposed.tolerance}
                      goal={goal}
                      elements={proposed.elements}
                      preview={corner}
                      select={previewCorner}
                    />
                  )}
                  <Scores reports={reports} goal={goal} />
                  <div className="aw-actions">
                    <Button onClick={() => setOffer(null)}>Discard</Button>
                    <Button variant="primary" onClick={() => apply(proposed)}>
                      Build network
                    </Button>
                  </div>
                  <Performance reports={reports} study={study} preview />
                </>
              )}
            </>
          )}
          {!design.realize.enabled && screen === 'results' && (
            <>
              {last?.applied && (
                <div className="antenna-line">
                  {undone ? 'Build undone' : 'Network applied'}
                  <Button size="sm" onClick={undone ? redo : undo}>
                    {undone ? 'Redo' : 'Undo'}
                  </Button>
                </div>
              )}
              <AntennaVerification
                design={design}
                reports={reports}
                actions={
                  <div className="aw-actions">
                    <Button disabled={busy} onClick={() => go('search')}>
                      Reoptimize
                    </Button>
                    {fileButton('Compare build S1P', !conditions.some((c) => c.built && c.enabled))}
                  </div>
                }
              />
              {conditions.some((c) => c.built) && (
                <details className="aw-result-list">
                  <summary>
                    Manage measured builds ({conditions.filter((c) => c.built).length})
                  </summary>
                  <TraceList study={study} built busy={busy} onChange={changeStudy} />
                </details>
              )}
            </>
          )}
          {check?.error && screen !== 'bands' && (
            <p className="aw-warning" role="alert">
              {check.error}
            </p>
          )}
          {study.sourceX !== undefined && study.sourceX !== 0 && screen !== 'circuit' && (
            <p>
              Scores use power waves at {fmtComplex({ re: design.z0, im: study.sourceX })} Ω. The
              Smith chart uses {design.z0} Ω.
            </p>
          )}
        </>
      )}
      {last && !last.applied && (
        <p className={last.error ? 'aw-warning' : 'aw-info'} role={last.error ? 'alert' : 'status'}>
          {last.text}
        </p>
      )}
    </div>
  );
}
