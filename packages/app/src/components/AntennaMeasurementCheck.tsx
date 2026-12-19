import { useEffect, useMemo, useState } from 'react';
import type {
  AntennaBand,
  AntennaCondition,
  MeasurementCheck,
  MeasurementCheckRequest,
  SavedAntennaCheck,
} from '@smithonline/core';
import { useDesignStore } from '../store/useDesignStore';
import { compatibleCheck } from '../lib/antennaChecks';
import type { Design } from '../lib/design';
import { antennaNetwork } from '../lib/antenna';
import { resolveFitted } from '../lib/antennaBench';
import { bandName, buildBands, problem } from '../lib/antennaWorkflow';
import { fmtFrequency, fmtNum, fmtSig } from '../lib/format';
import type { CheckReply } from '../workers/antennaCheck.worker';
import { MeasuredChange, FittedChange } from './AntennaBuildChange';
import { Button } from './ui/Button';

interface Props {
  design: Design;
  build: AntennaCondition;
}
interface Draft {
  shared: readonly number[];
  field: string;
  badInput?: boolean;
}

const none: readonly number[] = [];
export function AntennaMeasurementCheck({
  design,
  build,
  close,
  checks,
  name,
  select,
}: Props & {
  checks: readonly SavedAntennaCheck[] | undefined;
  close: () => void;
  name: string;
  select: (name: string) => void;
}) {
  const others = design.antennas!.conditions.filter((c) => c.enabled && c.name !== build.name);
  const references = others.filter((c) => !c.built || c.fitted);
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const reference =
    references.find((c) => c.name === name) ??
    references.filter((c) => c.built).at(-1) ??
    references[0]!;
  const saved = checks?.find((c) => c.build === build.name && c.reference === reference.name);
  const draft = drafts.get(reference.name) ?? {
    shared: saved?.sharedIndices ?? none,
    field: saved?.limit === undefined ? '' : String(saved.limit),
  };
  function change(next: Draft) {
    setDrafts((prev) => new Map(prev).set(reference.name, next));
  }
  function commit(check?: SavedAntennaCheck) {
    const store = useDesignStore.getState();
    const study = store.design.antennas;
    if (!study || study.conditions !== design.antennas?.conditions || study.checks !== checks)
      return;
    const next = (checks ?? []).filter((c) => c !== saved);
    if (check) next.splice(saved && checks ? checks.indexOf(saved) : next.length, 0, check);
    store.step(
      check
        ? saved
          ? 'Updated measurement check'
          : 'Saved measurement check'
        : 'Removed saved check',
      (d) => ({ ...d, antennas: { ...study, checks: next } }),
      { undo: true },
    );
    setDrafts((prev) => {
      const copy = new Map(prev);
      copy.delete(reference.name);
      return copy;
    });
  }
  return (
    <section className="bench-swap bench-check">
      <div className="antenna-line">
        <b>Measurement check</b>
        <Button size="sm" onClick={close}>
          Close check
        </Button>
      </div>
      <label className="aw-choice">
        Predict {build.name} from
        <select
          value={reference.name}
          aria-label="Reference measurement"
          title={reference.name}
          onChange={(e) => select(e.target.value)}
        >
          {references.map((c) => (
            <option key={c.name} value={c.name}>
              {c.built ? 'Fitted' : 'Bare'} · {c.name}
            </option>
          ))}
        </select>
      </label>
      <small>
        Use the same antenna and housing.{' '}
        {reference.built
          ? 'Both scans should start at the network input.'
          : 'The bare scan should start at the antenna pads.'}
      </small>
      {others.length !== references.length && (
        <small>
          To include another board, select it under Measured build, confirm the parts and run this
          check.
        </small>
      )}
      <Comparison
        key={reference.name}
        design={design}
        build={build}
        reference={reference}
        saved={saved}
        draft={draft}
        change={change}
        commit={commit}
      />
    </section>
  );
}

function Comparison({
  design,
  build,
  reference,
  saved,
  draft,
  change,
  commit,
}: Props & {
  reference: AntennaCondition;
  saved: SavedAntennaCheck | undefined;
  draft: Draft;
  change: (draft: Draft) => void;
  commit: (check?: SavedAntennaCheck) => void;
}) {
  const { shared, field, badInput } = draft;
  const limit = field.trim() ? Number(field) : undefined;
  const valid = !badInput && (limit === undefined || (limit >= 0 && limit <= 2));
  const dirty =
    !saved ||
    saved.limit !== limit ||
    !valid ||
    saved.sharedIndices.length !== shared.length ||
    shared.some((i) => !saved.sharedIndices.includes(i));
  const candidate = {
    build: build.name,
    reference: reference.name,
    sharedIndices: shared,
    ...(limit === undefined ? {} : { limit }),
  };
  const compatible = compatibleCheck(candidate, design.antennas!.conditions);
  function onLink(index: number, linked: boolean) {
    change({ ...draft, shared: linked ? [...shared, index] : shared.filter((i) => i !== index) });
  }
  const remove = saved && (
    <Button size="sm" variant="destructive" onClick={() => commit()}>
      Remove saved check
    </Button>
  );
  const selected = design.antennas!.bands!;
  const prepared = useMemo(() => {
    try {
      const bands = buildBands(reference, buildBands(build, selected));
      const resolve = (c: AntennaCondition) =>
        antennaNetwork({ ...design, elements: resolveFitted(design, c) });
      const request: MeasurementCheckRequest = {
        reference,
        build,
        network: resolve(build),
        referenceNetwork: reference.built ? resolve(reference) : [],
        bands,
        sharedIndices: shared,
      };
      return { request, bands };
    } catch (e) {
      return { error: problem(e) };
    }
  }, [design, build, reference, selected, shared]);
  if (!prepared.request)
    return (
      <>
        <p role="alert" className="aw-warning">
          {prepared.error}
        </p>
        {remove}
      </>
    );
  return (
    <>
      {prepared.bands.length < selected.length && (
        <p className="aw-warning">
          Partial comparison · {prepared.bands.length} of {selected.length} bands have complete,
          usable data in both scans.
        </p>
      )}
      {reference.built && (
        <MeasuredChange build={build} reference={reference} bands={prepared.bands} />
      )}
      <FittedChange request={prepared.request} onLink={onLink} />
      <ModelCheck
        key={shared.join(',')}
        request={prepared.request}
        field={field}
        edit={(field, badInput) => change({ ...draft, field, badInput })}
      />
      <div className="bench-check-actions">
        {dirty ? (
          <Button size="sm" disabled={!valid || !compatible} onClick={() => commit(candidate)}>
            {saved ? 'Update check' : 'Save check'}
          </Button>
        ) : (
          <b role="status">Check saved</b>
        )}
        {remove}
      </div>
      {!compatible ? (
        <small className="aw-warning">
          Only matching recorded part models can be linked in a saved check.
        </small>
      ) : (
        <small>
          {dirty
            ? 'Keep the links and limit for this pair of scans.'
            : 'Reopening uses the current bands and recorded parts.'}{' '}
          Use File → Save to export the project.
        </small>
      )}
    </>
  );
}

function ModelCheck({
  request,
  field,
  edit,
}: {
  request: MeasurementCheckRequest;
  field: string;
  edit: (value: string, badInput: boolean) => void;
}) {
  const [reply, setReply] = useState<CheckReply | null>(null);
  useEffect(() => {
    let worker: Worker | undefined;
    let live = true;
    const finish = (message: CheckReply) => {
      worker?.terminate();
      if (live) setReply(message);
    };
    try {
      worker = new Worker(new URL('../workers/antennaCheck.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = ({ data }: MessageEvent<CheckReply>) => finish(data);
      worker.onerror = () =>
        finish({ error: 'Measurement check failed to load. Refresh and try again.' });
      worker.postMessage(request);
    } catch (e) {
      queueMicrotask(() => finish({ error: problem(e) }));
    }
    return () => {
      live = false;
      worker?.terminate();
    };
  }, [request]);
  if (!reply) return <p role="status">Comparing measurements…</p>;
  if ('error' in reply)
    return (
      <p className="aw-warning" role="alert">
        {reply.error}
      </p>
    );
  return (
    <CheckReadout
      bands={request.bands}
      result={reply.result}
      z0={request.build.z0}
      field={field}
      edit={edit}
    />
  );
}

function values(rows: MeasurementCheck['best']['buildValues']) {
  return rows
    .map(
      ({ index, kind, value }) =>
        '#' +
        (index + 1) +
        ' ' +
        fmtSig(value * (kind === 'L' ? 1e9 : 1e12), 5) +
        (kind === 'L' ? ' nH' : ' pF'),
    )
    .join(' · ');
}

function CheckReadout({
  result,
  bands,
  z0,
  field,
  edit,
}: {
  field: string;
  edit: (value: string, badInput: boolean) => void;
  result: MeasurementCheck;
  bands: readonly AntennaBand[];
  z0: number;
}) {
  const { best, nominal, cases, magnitudeFloor } = result;
  const [index, choose] = useState(() =>
    bands.findIndex((b) => best.frequency >= b.start && best.frequency <= b.stop),
  );
  const limit = field.trim() ? Number(field) : null;
  const valid = limit !== null && limit >= 0 && limit <= 2;
  const fails = valid && best.peak > limit + 1e-12;
  const varied = cases > 1;
  return (
    <>
      <div className="bench-numbers" role="status">
        <div>
          Peak |ΔΓ|<strong>{fmtNum(nominal.peak, 4)}</strong>Nominal
        </div>
        <div>
          Lowest peak<strong>{fmtNum(best.peak, 4)}</strong>
          {cases} {varied ? 'cases' : 'case'}
        </div>
        <div>
          Magnitude gap<strong>{fmtNum(magnitudeFloor, 4)}</strong>Lower bound
        </div>
      </div>
      <small>
        Complex S11 error at {fmtSig(z0)} Ω.{' '}
        {varied
          ? 'Each case uses one set of values across all compared bands.'
          : 'Nominal values only. Enter fitted tolerances to test variations.'}
      </small>
      {varied && (
        <details>
          <summary>Closest tested values</summary>
          {best.referenceValues.length > 0 && <div>Reference · {values(best.referenceValues)}</div>}
          {best.buildValues.length > 0 && <div>Selected build · {values(best.buildValues)}</div>}
          <small>
            Linked positions use the same value in both scans. Other fitted tolerances vary
            independently. The actual parts may differ.
          </small>
        </details>
      )}
      {bands.length > 1 && (
        <label className="aw-choice">
          Compare band
          <select value={index} onChange={(e) => choose(Number(e.target.value))}>
            {bands.map((b, i) => (
              <option key={b.start} value={i}>
                {bandName(b)}
              </option>
            ))}
          </select>
        </label>
      )}
      <ErrorPlot key={index} result={result} band={bands[index]!} limit={valid ? limit : null} />
      <label className="bench-limit">
        Allowed peak |ΔΓ|
        <input
          type="number"
          min="0"
          max="2"
          step="any"
          placeholder="Optional"
          value={field}
          onChange={(e) => edit(e.target.value, e.target.validity.badInput)}
        />
      </label>
      {limit === null ? (
        <small>
          Set a limit from your repeatability and model uncertainty. Leave blank to inspect without
          a verdict.
        </small>
      ) : !valid ? (
        <p className="aw-warning">Enter a reflection difference from 0 to 2.</p>
      ) : (
        <p role="status" className={fails ? 'aw-warning' : 'aw-note'}>
          <b>
            {fails
              ? 'No tested case meets your limit.'
              : nominal.peak <= limit + 1e-12
                ? 'Nominal parts meet your limit.'
                : 'A tested tolerance case meets your limit.'}
          </b>{' '}
          {fails
            ? (magnitudeFloor > limit + 1e-12
                ? 'A lossless port extension alone cannot close the gap at this input. '
                : 'Check phase and the reference plane. ') +
              'Verify part models and remeasure the bare antenna in the same housing before swapping parts.'
            : 'Confirm the result with a repeat sweep before changing parts.'}
        </p>
      )}
      <details>
        <summary>What can port extension fix?</summary>
        <small>
          With the reference scan fixed, a matched lossless extension at the selected radio input
          rotates S11 without changing its magnitude. Even with perfect phase alignment, the
          smallest peak magnitude gap across the tested cases is {fmtNum(magnitudeFloor, 4)}. It can
          occur at different part values from the lowest complex error. No correction was applied.
        </small>
      </details>
    </>
  );
}

function ErrorPlot({
  result,
  band,
  limit,
}: {
  result: MeasurementCheck;
  band: AntennaBand;
  limit: number | null;
}) {
  const { start, stop } = band;
  const { frequencies, nominal, best } = result;
  const from = frequencies.indexOf(start),
    to = frequencies.indexOf(stop);
  const indices = frequencies.slice(from, to + 1).map((_, i) => from + i);
  const peak = indices.reduce((a, b) => (best.errors[b]! > best.errors[a]! ? b : a));
  const [cursor, move] = useState(peak);
  const f = frequencies[cursor]!;
  const ceiling = Math.max(
    0.001,
    ...indices.map((i) => Math.max(nominal.errors[i]!, best.errors[i]!)),
  );
  const x = (i: number) => (100 * (frequencies[i]! - start)) / (stop - start);
  const y = (v: number) => 64 - (60 * v) / ceiling;
  function inspect(value: number) {
    move(
      indices.reduce((a, b) =>
        Math.abs(frequencies[b]! - value) < Math.abs(frequencies[a]! - value) ? b : a,
      ),
    );
  }
  const line = (errors: number[]) =>
    indices.map((i) => x(i).toFixed(4) + ',' + y(errors[i]!).toFixed(4)).join(' ');
  const showBoth = result.cases > 1;
  return (
    <div className="bench-error-plot">
      <div className="antenna-line">
        <b>{fmtFrequency(f)}</b>
        <button type="button" className="antenna-reset" onClick={() => move(peak)}>
          Go to peak
        </button>
      </div>
      <div className="antenna-plot">
        <div className="antenna-axis mono">
          <span>{fmtSig(ceiling, 3)}</span>
          <span>0</span>
        </div>
        <div className="antenna-lines">
          <svg
            role="img"
            aria-label="Complex S11 error by frequency"
            viewBox="0 0 100 68"
            preserveAspectRatio="none"
          >
            {[4, 34, 64].map((y) => (
              <line
                key={y}
                x1={0}
                x2={100}
                y1={y}
                y2={y}
                stroke="var(--border-strong)"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {showBoth && (
              <polyline
                points={line(nominal.errors)}
                fill="none"
                stroke="var(--text-secondary)"
                strokeDasharray="4 2"
                strokeWidth={1.7}
                vectorEffect="non-scaling-stroke"
              />
            )}
            <polyline
              points={line(best.errors)}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
            {limit !== null && limit <= ceiling && (
              <line
                x1={0}
                x2={100}
                y1={y(limit)}
                y2={y(limit)}
                stroke="var(--warning)"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <line
              x1={x(cursor)}
              x2={x(cursor)}
              y1={0}
              y2={68}
              stroke="var(--text-primary)"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <input
            type="range"
            aria-label="Inspect S11 error"
            aria-valuetext={fmtFrequency(f) + ' · ' + fmtNum(best.errors[cursor]!, 4)}
            min={start}
            max={stop}
            step="any"
            value={f}
            onChange={(e) => inspect(Number(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(Math.min(to, cursor + 1));
              }
              if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                e.preventDefault();
                move(Math.max(from, cursor - 1));
              }
            }}
            onPointerMove={(e) => {
              if (e.pointerType !== 'mouse') return;
              const rect = e.currentTarget.getBoundingClientRect();
              inspect(start + ((stop - start) * (e.clientX - rect.left)) / rect.width);
            }}
          />
        </div>
      </div>
      <div className="antenna-scale">
        <span>{fmtFrequency(start)}</span>
        <span>{fmtFrequency(stop)}</span>
      </div>
      <div className="antenna-line">
        {showBoth && <span>Dashed · nominal {fmtNum(nominal.errors[cursor]!, 4)}</span>}
        <b style={{ color: 'var(--accent)' }}>
          {showBoth ? 'Closest' : 'Nominal'} {fmtNum(best.errors[cursor]!, 4)}
        </b>
      </div>
    </div>
  );
}
