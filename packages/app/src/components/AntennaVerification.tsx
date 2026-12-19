import { useMemo, useState, useEffect, useRef, type ReactNode } from 'react';
import {
  activeLoads,
  partKey,
  type LibraryPart,
  type AntennaCondition,
  type BenchRequest,
} from '@smithonline/core';
import { shallow } from 'zustand/shallow';
import { compatibleCheck } from '../lib/antennaChecks';
import { useLayout } from '../lib/layout';
import { useShell } from '../store/useShell';
import { useDesignStore } from '../store/useDesignStore';
import { usePartLibrary } from '../store/usePartLibrary';
import { type Design } from '../lib/design';
import { ANTENNA_COLORS, antennaNetwork, EXAMPLE_L, EXAMPLE_C } from '../lib/antenna';
import {
  asFitted,
  benchRequest,
  compareBoard,
  nominalSwap,
  partText,
  readTolerances,
  resolveFitted,
  slotName,
  unit,
  valueText,
  type Inventory,
} from '../lib/antennaBench';
import { bandName, problem, type BandReport } from '../lib/antennaWorkflow';
import { fmtFrequency, fmtNum } from '../lib/format';
import type { BenchReply } from '../workers/antennaBench.worker';
import { AntennaPlot, type ColoredTrace } from './AntennaPlot';
import { Bill, Performance, Scores } from './AntennaResults';
import { MeasuredChange } from './AntennaBuildChange';
import { AntennaMeasurementCheck } from './AntennaMeasurementCheck';
import { AntennaTolerances } from './AntennaTolerances';
import { SwapSummary } from './AntennaSwap';
import { Button } from './ui/Button';
import { Segmented } from './ui/Segmented';
import { AntennaHistory } from './AntennaHistory';
import './antenna-bench.css';

interface Props {
  design: Design;
  reports: readonly BandReport[];
  actions: ReactNode;
}
interface OpenCheck {
  design: Design;
  reference: string;
  sequence: number;
}

// Only check settings may change without invalidating a running job or its result.
function sameBench(before: Design | null, next: Design) {
  return (
    before === next ||
    (!!before &&
      shallow({ ...before, antennas: undefined }, { ...next, antennas: undefined }) &&
      shallow({ ...before.antennas, checks: undefined }, { ...next.antennas, checks: undefined }))
  );
}

export function AntennaVerification(props: Props) {
  const { design, reports, actions } = props;
  const study = design.antennas!;
  const builds = study.conditions.filter((c) => c.enabled && c.built);
  const last = builds.at(-1);
  const phone = useLayout() === 'phone';
  const [selection, select] = useState<{
    name: string;
    latest: AntennaCondition['points'];
    open?: OpenCheck;
  } | null>(null);
  const checks = study.checks ?? [];
  const hasChecks = checks.length > 0;
  const hasHistory = study.conditions.filter((c) => c.built).length > 1;
  const [view, show] = useState<'build' | 'history'>('build');
  const history = hasHistory && view === 'history';
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phone && (hasChecks || hasHistory)) useShell.getState().setDetent('full');
  }, [phone, hasChecks, hasHistory]);
  const enabled = new Set(study.conditions.filter((c) => c.enabled).map((c) => c.name));
  const available = checks.map((c) => enabled.has(c.build) && enabled.has(c.reference));
  if (!last)
    return (
      <>
        <div className="bench-wait">
          <b>Waiting for a measured build</b>
          <p>
            Fit the parts and measure at the radio side of the network. Add the new S1P to compare
            it with this prediction.
          </p>
          {actions}
        </div>
        <h3>Simulation only</h3>
        {reports.length > 0 && <Scores reports={reports} goal={study.goal} />}
        <Bill elements={design.elements} />
        {reports.length > 0 && <Performance reports={reports} study={study} />}
      </>
    );
  const build =
    (selection?.latest === last.points && builds.find((c) => c.name === selection.name)) || last;
  const open =
    selection?.latest === last.points && selection.name === build.name ? selection.open : undefined;
  function reopen(index: number) {
    const check = checks[index];
    if (!check || !last || !available[index]) return;
    if (phone) useShell.getState().setDetent('full');
    select({
      latest: last.points,
      name: check.build,
      open: { design, reference: check.reference, sequence: (open?.sequence ?? 0) + 1 },
    });
  }
  return (
    <>
      {hasHistory && (
        <div className="bench-tabs" ref={tabs}>
          <Segmented
            size="sm"
            ariaLabel="Verify measurements"
            value={view}
            onChange={(next) => {
              show(next);
              if (phone && next === 'history') tabs.current?.scrollIntoView?.({ block: 'start' });
            }}
            options={[
              { value: 'build', label: 'Inspect build' },
              { value: 'history', label: 'Tuning history' },
            ]}
          />
        </div>
      )}
      {history && (
        <>
          <AntennaHistory
            study={study}
            z0={design.z0}
            inspect={(c) => {
              if (c !== build) select({ latest: last.points, name: c.name });
              show('build');
              tabs.current?.scrollIntoView?.({ block: 'start' });
            }}
          />
          {actions}
        </>
      )}
      <div hidden={history}>
        {hasChecks && (
          <div className="bench-saved">
            {checks.length === 1 ? (
              <>
                <Button size="sm" disabled={!available[0]} onClick={() => reopen(0)}>
                  Open saved check
                </Button>
                <small>
                  {checks[0]!.reference} → {checks[0]!.build}
                </small>
              </>
            ) : (
              <label className="aw-choice">
                <select
                  aria-label="Open saved check"
                  value=""
                  onChange={(e) => reopen(Number(e.target.value))}
                >
                  <option value="" disabled>
                    Open saved check ({checks.length})
                  </option>
                  {checks.map((c, i) => (
                    <option key={i} disabled={!available[i]} value={i}>
                      {c.reference} → {c.build}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {available.includes(false) && <small>Enable both scans to reopen a check.</small>}
          </div>
        )}
        <div className="antenna-line bench-heading">
          <h3>Measured build</h3>
          <span>{builds.length} loaded</span>
        </div>
        <label className="aw-choice">
          <select
            aria-label="Measured build"
            value={build.name}
            onChange={(e) => select({ latest: last.points, name: e.target.value })}
          >
            {builds.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <Bench
          key={JSON.stringify([build.name, open?.sequence])}
          {...props}
          actions={history ? null : actions}
          build={build}
          open={open}
        />
      </div>
    </>
  );
}

interface Job {
  design: Design;
  request: BenchRequest;
}
function useSwapJob(design: Design) {
  const [job, submit] = useState<Job | null>(null);
  const [response, setResponse] = useState<{ job: Job; reply: BenchReply } | null>(null);
  const current = job && sameBench(job.design, design) ? job : null;
  useEffect(() => {
    if (!current) return;
    let live = true;
    let worker: Worker | undefined;
    const finish = (reply: BenchReply) => {
      worker?.terminate();
      if (live) setResponse({ job: current, reply });
    };
    try {
      worker = new Worker(new URL('../workers/antennaBench.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = ({ data }: MessageEvent<BenchReply>) => finish(data);
      worker.onerror = () =>
        finish({ error: 'Swap search failed to load. Refresh and try again.' });
      worker.postMessage(current.request);
    } catch (e) {
      queueMicrotask(() => finish({ error: problem(e) }));
    }
    return () => {
      live = false;
      worker?.terminate();
    };
  }, [current]);
  const reply = response?.job === current ? response.reply : null;
  return { submit, current, reply, pending: !!current && !reply };
}

function Bench({
  design,
  reports,
  actions,
  build,
  open,
}: Props & { build: AntennaCondition; open: OpenCheck | undefined }) {
  const study = design.antennas!;
  const phone = useLayout() === 'phone';
  const bands = study.bands!;
  const primary = activeLoads(study.conditions)[0]!;
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      reports.findIndex((r) => r.traces.some((t) => t.built && t.name === build.name)),
    ),
  );
  const bandIndex = bands[index] ? index : 0;
  const band = bands[bandIndex]!;
  const report = reports[bandIndex];
  const [fields, setFields] = useState<Record<number, string>>({});
  const [fixed, setFixed] = useState<number[]>([]);
  const [inventory, setInventory] = useState<Inventory>(() => ({
    source:
      design.antennaInventory?.source === 'library' ||
      (!design.antennaInventory && design.elements.some((el) => el.kind === 'part'))
        ? 'library'
        : 'values',
    ...(design.antennaInventory?.spreads ? { spreads: design.antennaInventory.spreads } : {}),
    filter: design.antennaInventory?.filter ?? '',
    inductors: design.antennaInventory?.inductors ?? EXAMPLE_L,
    capacitors: design.antennaInventory?.capacitors ?? EXAMPLE_C,
  }));
  const [comparison, compare] = useState<Design | null>(open?.design ?? null);
  const checking = sameBench(comparison, design);
  const [against, setAgainst] = useState(open?.reference ?? '');
  const otherBuilds = study.conditions.filter((c) => c.enabled && c.built && c.name !== build.name);
  const previous = otherBuilds.find((c) => c.name === against) ?? otherBuilds.at(-1);
  const [confirmed, confirm] = useState(false);
  const [models, setModels] = useState<Record<number, LibraryPart | undefined>>({});
  const stock = usePartLibrary((s) => s.parts);
  const [error, setError] = useState('');
  const [which, choose] = useState<'one' | 'two'>('one');
  const [plot, setPlot] = useState<'vswr' | 'power'>('vswr');
  const { submit, current, reply, pending } = useSwapJob(design);
  const result = reply && 'result' in reply ? reply.result : null;
  const [nominal, setNominal] = useState(false);
  const checked = result?.checked;
  const picks = !nominal && (checked?.one || checked?.two) ? checked : result;
  const choice = picks?.[which] ?? picks?.one ?? picks?.two;
  const receipt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reply || error || checking) receipt.current?.scrollIntoView?.({ block: 'start' });
  }, [reply, error, checking]);
  const base = useMemo(() => resolveFitted(design, build), [design, build]);
  const model = useMemo(() => {
    try {
      const parts = asFitted(base, fields, models);
      const network = antennaNetwork({ ...design, elements: parts });
      const comparison = compareBoard(design, build, network, band);
      return { parts, ...comparison };
    } catch (e) {
      return { parts: undefined, values: undefined, prediction: undefined, error: problem(e) };
    }
  }, [design, build, base, fields, models, band]);
  const measured = report?.traces.find((t) => t.built && t.name === build.name);
  const allCovered =
    reports.length === bands.length &&
    reports.every((r) => r.traces.some((t) => t.built && t.name === build.name));
  const values = model.values;
  const details: ColoredTrace[] = [];
  if (report) {
    for (const t of report.traces) {
      if (
        !t.built &&
        !t.reference &&
        (t.name === 'Network' || t.name === primary.name) &&
        model.prediction
      ) {
        details.push({ ...model.prediction, name: 'Model', color: t.color });
      } else details.push(t);
    }
  }
  if (choice?.traces[bandIndex])
    details.push({ ...choice.traces[bandIndex]!, name: 'Next test', color: '#1b9d70' });
  function invalidate() {
    compare(null);
    submit(null);
    setError('');
    choose('one');
    setNominal(false);
  }
  function find(form: HTMLFormElement, checkOnly = false) {
    if (!confirmed || (!checkOnly && !allCovered) || !model.parts || pending) return;
    try {
      invalidate();
      const parts = model.parts;
      const library = usePartLibrary.getState().parts.map((record) => record.part);
      const tolerances = readTolerances(form, parts);
      const recorded: AntennaCondition = { ...build, fitted: parts, tolerances };
      const request = checkOnly
        ? null
        : benchRequest(design, recorded, parts, fixed, inventory, library);
      const conditions = study.conditions.map((c) => (c === build ? recorded : c));
      const checks = study.checks?.filter((c) => compatibleCheck(c, conditions));
      const removed = checks?.length !== study.checks?.length;
      useDesignStore.getState().step(
        removed
          ? 'Recorded fitted parts and removed incompatible saved checks'
          : 'Recorded fitted parts for this build',
        (d) => ({
          ...d,
          ...(checkOnly ? {} : { antennaInventory: inventory }),
          antennas: { ...study, conditions, ...(checks ? { checks } : {}) },
        }),
        { undo: true },
      );
      const saved = useDesignStore.getState().design;
      if (saved.antennas?.conditions !== conditions)
        throw new Error('Unable to save the fitted parts.');
      if (phone) useShell.getState().setDetent('full');
      if (request) {
        submit({ design: saved, request });
        confirm(false);
      } else compare(saved);
      setModels({});
      setFields({});
      setPlot('vswr');
    } catch (e) {
      setError(problem(e));
    }
  }
  function copy() {
    if (!choice || !model.parts || design !== useDesignStore.getState().design) return;
    try {
      const parts = nominalSwap(model.parts, choice);
      if (
        parts.length !== design.elements.length ||
        design.elements.some(
          (el, i) =>
            el.id !== parts[i]?.id ||
            (el.fixedForOptimization && partText(el) !== partText(parts[i]!)),
        )
      )
        throw new Error(
          'The schematic or fixed values have changed. Keep this as a bench suggestion.',
        );
      for (const [i, el] of design.elements.entries()) {
        if (el.fixedForOptimization) parts[i] = el;
      }
      useDesignStore
        .getState()
        .step(
          'Copied bench values to the original load model',
          (d) => ({ ...d, elements: parts }),
          { undo: true },
        );
      setFields({});
      submit(null);
      confirm(false);
    } catch (e) {
      setError(problem(e));
    }
  }
  const f = values?.frequency;
  const delta = values ? values.measured - values.atMeasuredPeak : 0;
  const color = ANTENNA_COLORS[study.conditions.indexOf(build)]!;
  return (
    <>
      {bands.length > 1 && (
        <label className="aw-choice">
          Inspect band
          <select value={bandIndex} onChange={(e) => setIndex(+e.target.value)}>
            {bands.map((b, i) => (
              <option value={i} key={b.start}>
                {bandName(b)}
              </option>
            ))}
          </select>
        </label>
      )}
      {previous && !checking && (
        <section className="bench-delta">
          {otherBuilds.length > 1 ? (
            <label className="aw-choice">
              Compare with
              <select value={previous.name} onChange={(e) => setAgainst(e.target.value)}>
                {otherBuilds.map((c) => (
                  <option key={c.name}>{c.name}</option>
                ))}
              </select>
            </label>
          ) : (
            <small>Reference · {previous.name}</small>
          )}
          <MeasuredChange build={build} reference={previous} bands={bands} />
        </section>
      )}
      {measured && values && f !== undefined ? (
        <div className="bench-reading" role="status">
          <div className="antenna-line">
            <b>
              <span className="antenna-dot" style={{ background: color }} /> Worst VSWR
            </b>
            <span>{fmtFrequency(f)}</span>
          </div>
          <div className="bench-numbers">
            <div>
              Measured<strong>{fmtNum(values.measured, 3)}</strong>
            </div>
            <div>
              Model here<strong>{fmtNum(values.atMeasuredPeak, 3)}</strong>
            </div>
            <div>
              Difference
              <strong>
                {delta > 0 ? '+' : ''}
                {fmtNum(delta, 3)}
              </strong>
            </div>
          </div>
          <div className="antenna-line">
            <span>Model peak in band</span>
            <b>{fmtNum(values.predicted, 3)}</b>
          </div>
          <div className="antenna-line">
            <span title="Largest distance between measured and predicted complex reflection coefficients at the same frequency">
              Peak |ΔΓ|
            </span>
            <b>
              {fmtNum(values.maxError, 3)} · {fmtFrequency(values.errorFrequency)}
            </b>
          </div>
          <small>
            Model uses {primary.name} and {build.fitted ? 'the fitted values' : 'the values below'}.
            Compare at the same plane and in the same enclosure.
          </small>
        </div>
      ) : (
        <p className="aw-warning" role="alert">
          {model.error ?? 'This scan cannot be compared in the selected band.'}
        </p>
      )}
      <div ref={receipt} className="bench-receipt">
        {checking && (
          <AntennaMeasurementCheck
            name={against || previous?.name || ''}
            select={setAgainst}
            design={comparison!}
            checks={study.checks}
            build={build}
            close={() => compare(null)}
          />
        )}
        {result && current && (
          <SwapSummary
            design={design}
            req={current.request}
            result={result}
            choice={choice}
            onChoice={choose}
            nominal={nominal}
            onNominal={(show) => {
              setNominal(show);
              choose('one');
            }}
            onApply={copy}
          />
        )}
        {reply && 'error' in reply && (
          <p role="alert" className="aw-warning">
            {reply.error}
          </p>
        )}
        {error && (
          <p role="alert" className="aw-warning">
            {error}
          </p>
        )}
      </div>
      {!result ? (
        <form
          className="bench-fit"
          onSubmit={(e) => {
            e.preventDefault();
            find(e.currentTarget);
          }}
          onChange={invalidate}
        >
          <h3>What did you fit?</h3>
          <p className="aw-note">
            {build.fitted ? 'Saved parts for this scan.' : 'Starts with the schematic values.'}{' '}
            Check the order from radio to antenna. Hold any position to keep its value.
          </p>
          {base
            .map((el, i) => ({ el, i }))
            .reverse()
            .map(({ el, i }) => {
              const name = slotName(el, i);
              const numeric = el.kind === 'L' || el.kind === 'C';
              const kind = el.kind === 'part' ? el.part.type : el.kind;
              const available = stock.filter((s) => s.part.data && s.part.type === kind);
              const selected = models[i];
              return (
                <div className="bench-row" key={i}>
                  <label>
                    {name}
                    {numeric && !selected && el.package && <small>{el.package} · typical</small>}
                  </label>
                  {selected ? (
                    <b>{selected.partNumber}</b>
                  ) : numeric ? (
                    <label className="bench-value">
                      <input
                        type="number"
                        step="any"
                        min="0"
                        aria-label={'Fitted ' + name + ' in ' + unit(el)}
                        value={fields[i] ?? valueText(el)}
                        onChange={(e) => {
                          confirm(false);
                          setFields({ ...fields, [i]: e.target.value });
                        }}
                      />
                      {unit(el)}
                    </label>
                  ) : (
                    <b>{partText(el)}</b>
                  )}
                  {numeric || el.kind === 'part' ? (
                    <label className="bench-lock">
                      <input
                        type="checkbox"
                        aria-label={'Hold ' + name}
                        checked={!!el.fixedForOptimization || fixed.includes(i)}
                        disabled={!!el.fixedForOptimization}
                        onChange={(e) =>
                          setFixed(e.target.checked ? [...fixed, i] : fixed.filter((j) => i !== j))
                        }
                      />
                      Hold
                    </label>
                  ) : (
                    <small>Fixed</small>
                  )}
                  {(available.length > 0 || selected) && (numeric || el.kind === 'part') && (
                    <label className="aw-choice bench-model">
                      <select
                        aria-label={'Fitted model for ' + name}
                        value={selected ? partKey(selected) : ''}
                        onChange={(e) => {
                          const part = available.find((s) => s.key === e.target.value)?.part;
                          setModels({ ...models, [i]: part });
                          if (part) setInventory({ ...inventory, source: 'library' });
                          confirm(false);
                        }}
                      >
                        <option value="">
                          {numeric ? 'Use value above' : 'Saved · ' + partText(el)}
                        </option>
                        {available.map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.part.manufacturer} {s.part.partNumber} · S2P
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              );
            })}
          <AntennaTolerances
            key={JSON.stringify(build.tolerances)}
            parts={model.parts ?? base}
            saved={build.tolerances}
            held={fixed}
            library={inventory.source === 'library'}
          />
          <details className="bench-stock">
            <summary>
              {inventory.source === 'library' ? 'S2P library' : 'Available L and C values'} · edit
            </summary>
            <label className="aw-choice">
              Replacement source
              <select
                value={inventory.source}
                onChange={(e) =>
                  setInventory({
                    ...inventory,
                    source: e.target.value === 'library' ? 'library' : 'values',
                  })
                }
              >
                <option value="values">Value lists</option>
                <option value="library">S2P part library</option>
              </select>
            </label>
            {inventory.source === 'library' ? (
              <>
                <Button size="sm" onClick={() => usePartLibrary.getState().setOpen(true)}>
                  Import or manage S2P
                </Button>
                <label className="aw-choice">
                  Manufacturer or part number
                  <input
                    value={inventory.filter}
                    onChange={(e) => setInventory({ ...inventory, filter: e.target.value })}
                  />
                </label>
                <p>Check footprint and fixture. S2P replaces a generic package.</p>
              </>
            ) : (
              <>
                <label className="aw-choice">
                  L (nH)
                  <textarea
                    aria-label="Swap L in nH"
                    rows={2}
                    value={inventory.inductors}
                    onChange={(e) => setInventory({ ...inventory, inductors: e.target.value })}
                  />
                </label>
                <label className="aw-choice">
                  C (pF)
                  <textarea
                    aria-label="Swap C in pF"
                    rows={2}
                    value={inventory.capacitors}
                    onChange={(e) => setInventory({ ...inventory, capacitors: e.target.value })}
                  />
                </label>
                <p>
                  Use stocked values. The model keeps configured Q, package and board effects. S2P
                  positions need library alternatives.
                </p>
              </>
            )}
          </details>
          {!allCovered && (
            <p className="aw-warning">
              Retuning needs one scan covering all selected bands. Check coverage and calibration.
            </p>
          )}
          <label className="bench-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => confirm(e.target.checked)}
            />
            I confirm these parts and a radio-side measurement at the network input.
          </label>
          {pending ? (
            <Button onClick={() => submit(null)}>Cancel search</Button>
          ) : (
            <>
              {!checking && (
                <Button
                  disabled={!confirmed || !model.parts}
                  onClick={(e) => {
                    const form = e.currentTarget.form;
                    if (form?.reportValidity()) find(form, true);
                  }}
                >
                  Check measurements
                </Button>
              )}
              {allCovered && (
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!confirmed || !model.parts || !values}
                >
                  Suggest component changes
                </Button>
              )}
            </>
          )}
        </form>
      ) : (
        <div className="bench-switch">
          {!checking && (
            <Button size="sm" onClick={() => compare(design)}>
              Check measurements
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => {
              invalidate();
              confirm(false);
            }}
          >
            Edit fitted parts or stock
          </Button>
        </div>
      )}
      {report && (
        <>
          <div className="antenna-line">
            <b>{plot === 'vswr' ? 'VSWR' : 'Antenna port power'}</b>
            <button
              className="antenna-reset"
              type="button"
              onClick={() => setPlot(plot === 'vswr' ? 'power' : 'vswr')}
            >
              {plot === 'vswr' ? 'Show port power' : 'Show VSWR'}
            </button>
          </div>
          <AntennaPlot
            key={band.start + '-' + band.stop}
            traces={details}
            goal={plot}
            band={band}
          />
        </>
      )}
      {actions}
      <details>
        <summary>Original simulation</summary>
        <Bill elements={design.elements} />
        {reports.length > 0 && <Scores reports={reports} goal={study.goal} />}
        <p>
          Reoptimize uses the enabled bare loads. The swap search uses only the selected board and
          its confirmed parts.
        </p>
      </details>
    </>
  );
}
