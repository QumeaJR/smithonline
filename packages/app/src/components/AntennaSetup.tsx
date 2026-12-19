import { useState } from 'react';
import {
  type PackageId,
  type AntennaStock,
  antennaValues,
  inPartRange,
  type AntennaBand,
} from '@smithonline/core';
import { EXAMPLE_L, EXAMPLE_C, PCB_TOPOLOGIES, pcbLadder, type PcbTopology } from '../lib/antenna';
import { usePartLibrary } from '../store/usePartLibrary';
import { useDesignStore } from '../store/useDesignStore';
import { type Design, optimizationIndices } from '../lib/design';
import { fmtComplex } from '../lib/format';
import { linkAntenna } from '../lib/antennaLink';
import { Button } from './ui/Button';
import { useStockTolerances } from './useStockTolerances';
import { OptimizerParts } from './OptimizerParts';

type Layout = PcbTopology | 'existing';

function Topology({ elements }: Pick<Design, 'elements'>) {
  const parts = elements.slice().reverse();
  if (parts.length > 4 || parts.some((el) => el.kind !== 'L' && el.kind !== 'C'))
    return <p>Current schematic · {parts.length} positions</p>;
  const span = 200 / parts.length;
  return (
    <svg
      className="aw-circuit"
      viewBox="0 0 300 84"
      role="img"
      aria-label="Network from radio to antenna"
    >
      <g fill="currentColor" fontSize="12" textAnchor="middle">
        <text x="20" y="31">
          Radio
        </text>
        <text x="273" y="31">
          Antenna
        </text>
      </g>
      {parts.map((el, i) => {
        const series = 'orientation' in el && el.orientation === 'series';
        const mid = 145 + (i - (parts.length - 1) / 2) * span;
        return (
          <g
            key={i}
            transform={'translate(' + mid + ' 27)'}
            stroke="currentColor"
            strokeWidth="1.6"
            fill="none"
          >
            <path
              d={
                'M' +
                -span / 2 +
                ' 0H' +
                (series ? -15 : 0) +
                'M' +
                (series ? 15 : 0) +
                ' 0H' +
                span / 2
              }
            />
            {!series && (
              <>
                <circle r="2.8" fill="currentColor" />
                <path d="M0 0V6M0 36V42M-10 42H10M-6 46H6M-3 50H3" />
              </>
            )}
            <g
              transform={series ? '' : 'translate(0 21) rotate(90)'}
              stroke="var(--accent)"
              strokeWidth="2"
            >
              <path
                d={
                  el.kind === 'L'
                    ? 'M-15 0a5 6 0 0 1 10 0a5 6 0 0 1 10 0a5 6 0 0 1 10 0'
                    : 'M-15 0H-3M-3 -9V9M3 -9V9M3 0H15'
                }
              />
            </g>
            <text
              x={series ? 0 : 18}
              y={series ? -11 : 25}
              fill="currentColor"
              stroke="none"
              fontSize="12"
              textAnchor="middle"
            >
              {el.kind}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function NetworkSetup({
  design,
  back,
  next,
}: {
  design: Design;
  back: () => void;
  next: () => void;
}) {
  const study = design.antennas!;
  const [choice, choose] = useState<Layout>(design.elements.length ? 'existing' : 'LC');
  const [pkg, setPkg] = useState<PackageId | 'ideal'>('ideal');
  const [r, setR] = useState(String(design.z0));
  const [x, setX] = useState(String(study.sourceX ?? 0));
  const valid = Number.isFinite(+r) && +r > 0 && x.trim() !== '' && Number.isFinite(+x);
  const current = choice === 'existing' && design.elements.length > 0;
  const layout = choice === 'existing' ? 'LC' : choice;
  const parts = current
    ? design.elements
    : pcbLadder(
        { ...design, z0: valid ? +r : design.z0, elements: [] },
        design.frequency,
        layout,
        pkg,
      ).elements;
  function apply() {
    if (!valid) return;
    const replacement = { ...study, sourceX: +x };
    const store = useDesignStore.getState();
    store.step(
      'Set matching network and radio source',
      (d) => linkAntenna({ ...d, z0: +r, elements: parts }, replacement, d.frequency),
      { undo: true },
    );
    if (useDesignStore.getState().design.antennas === replacement) next();
  }
  return (
    <form
      id="antenna-source"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <h3>What’s on the PCB?</h3>
      <label className="aw-choice">
        Network from radio to antenna
        <select
          aria-label="PCB topology"
          value={current ? 'existing' : layout}
          onChange={(e) => choose(e.target.value as Layout)}
        >
          {design.elements.length > 0 && <option value="existing">Keep the current network</option>}
          {Object.entries(PCB_TOPOLOGIES).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <Topology elements={parts} />
      {!current && (
        <>
          {design.elements.length > 0 && (
            <p className="aw-warning">
              Continuing replaces the existing network, including any fixed parts.
            </p>
          )}
          <label className="aw-choice">
            Chip package
            <select
              aria-label="Chip package"
              value={pkg}
              onChange={(e) => setPkg(e.target.value as PackageId | 'ideal')}
            >
              <option value="ideal">No package model</option>
              {['0201', '0402', '0603', '0805', '1206'].map((p) => (
                <option key={p} value={p}>
                  {p} · typical parasitics
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <h3>Radio source impedance</h3>
      <div className="aw-source">
        <label>
          Resistance (Ω)
          <input
            type="number"
            step="any"
            aria-label="Source resistance in ohms"
            value={r}
            onChange={(e) => setR(e.target.value)}
          />
        </label>
        <label>
          Reactance (Ω)
          <input
            type="number"
            step="any"
            aria-label="Source reactance in ohms"
            value={x}
            onChange={(e) => setX(e.target.value)}
          />
        </label>
      </div>
      {valid ? (
        <p title="The chart reference equals the real part of the source.">
          Input target <b>{fmtComplex({ re: +r, im: -Number(x) })} Ω</b> · source conjugate
        </p>
      ) : (
        <p role="alert">Enter positive resistance and finite reactance.</p>
      )}
      <div className="aw-actions">
        <Button onClick={back}>Back</Button>
        <Button variant="primary" type="submit" disabled={!valid}>
          Next · Optimize
        </Button>
      </div>
    </form>
  );
}

export function StockSearch({
  busy,
  band,
  onRun,
  onEdit,
  offered,
}: {
  busy: boolean;
  band: AntennaBand;
  onRun: (inventory: NonNullable<Design['antennaInventory']>, s?: AntennaStock) => void;
  onEdit: () => void;
  offered: boolean;
}) {
  const design = useDesignStore((s) => s.design);
  const indices = optimizationIndices(design.elements);
  const records = usePartLibrary((s) => s.parts);
  const tolerance = useStockTolerances(design);
  const [source, setSource] = useState<'values' | 'library' | 'continuous'>(
    design.antennaInventory?.source ?? 'values',
  );
  const tunable = indices.some(
    (i) => source === 'continuous' || ['L', 'C'].includes(design.elements[i]!.kind),
  );
  const [filter, setFilter] = useState(design.antennaInventory?.filter ?? '');
  const [inductors, setL] = useState(design.antennaInventory?.inductors ?? EXAMPLE_L);
  const [capacitors, setC] = useState(design.antennaInventory?.capacitors ?? EXAMPLE_C);
  const [error, setError] = useState('');
  const parts = records
    .map((r) => r.part)
    .filter(
      (p) =>
        p.data &&
        inPartRange(p.range, band.start) &&
        inPartRange(p.range, band.stop) &&
        (!filter.trim() ||
          filter
            .toLowerCase()
            .split(',')
            .some(
              (q) =>
                q.trim() && (p.manufacturer + ' ' + p.partNumber).toLowerCase().includes(q.trim()),
            )),
    );
  function search() {
    try {
      setError('');
      const limits = source === 'values' ? tolerance.read() : null;
      const inventory = {
        source,
        filter,
        inductors,
        capacitors,
        ...(limits ? { spreads: limits.saved } : {}),
      };
      if (source === 'continuous') {
        onRun(inventory);
        return;
      }
      onRun(
        inventory,
        source === 'values'
          ? {
              kind: 'values',
              ...(limits ? { tolerances: limits.rows } : {}),
              L: antennaValues(inductors, 1e-9),
              C: antennaValues(capacitors, 1e-12),
            }
          : { kind: 'library', parts },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <fieldset
      className="aw-search"
      disabled={busy}
      onChange={() => {
        setError('');
        onEdit();
      }}
    >
      <label className="aw-choice">
        Component search
        <select
          aria-label="Stock source"
          value={source}
          onChange={(e) => setSource(e.target.value as typeof source)}
        >
          <option value="values">L and C value lists (editable)</option>
          <option value="library">Manufacturer parts from S2P</option>
          <option value="continuous">Continuous values</option>
        </select>
      </label>
      {source === 'values' ? (
        <>
          <details>
            <summary>Edit available values</summary>
            <p>
              These example lists use the circuit’s Q and package settings. Enter values you can
              build or use S2P for specific parts.
            </p>
            <label>
              Inductors (nH)
              <textarea
                aria-label="Stock L in nH"
                rows={2}
                value={inductors}
                onChange={(e) => setL(e.target.value)}
              />
            </label>
            <label>
              Capacitors (pF)
              <textarea
                aria-label="Stock C in pF"
                rows={2}
                value={capacitors}
                onChange={(e) => setC(e.target.value)}
              />
            </label>
          </details>
          {tolerance.controls}
        </>
      ) : source === 'library' ? (
        <>
          <Button
            size="sm"
            onClick={() => {
              onEdit();
              usePartLibrary.getState().setOpen(true);
            }}
          >
            Import or manage S2P
          </Button>
          <label>
            Part number filter
            <input
              value={filter}
              placeholder="Separate names with commas"
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
          <p>
            {parts.filter((p) => p.type === 'L').length} inductors ·{' '}
            {parts.filter((p) => p.type === 'C').length} capacitors cover the bands. Check footprint
            and fixture. S2P replaces the package model.
          </p>
        </>
      ) : (
        <p>Find a numerical starting point. Values may need rounding to real parts.</p>
      )}
      <OptimizerParts busy={busy} compact />
      {!indices.length && design.elements.some((el) => el.kind === 'part') && (
        <p>
          Library parts stay fixed. Choose a topology on the Network step to search those positions
          again.
        </p>
      )}
      {!tunable && indices.length > 0 && (
        <p>Choose continuous search or release an L or C position.</p>
      )}
      {error && (
        <div role="alert" className="aw-warning">
          {error}
        </div>
      )}
      {!busy && !offered && (
        <div className="aw-actions">
          <Button
            variant="primary"
            onClick={search}
            disabled={!tunable || (source === 'library' && !parts.length)}
          >
            Optimize match
          </Button>
        </div>
      )}
    </fieldset>
  );
}
