import { useState } from 'react';
import {
  type PackageId,
  type AntennaStock,
  antennaValues,
  inPartRange,
  type AntennaBand,
} from '@smithonline/core';
import { PCB_TOPOLOGIES, pcbLadder, type PcbTopology } from '../lib/antenna';
import { usePartLibrary } from '../store/usePartLibrary';
import { useDesignStore } from '../store/useDesignStore';
import { Button } from './ui/Button';

export function PcbLadder({ frequency, busy }: { frequency: number; busy: boolean }) {
  const [topology, setTopology] = useState<PcbTopology>('LC');
  const [pkg, setPkg] = useState<PackageId | 'ideal'>('ideal');
  return (
    <fieldset className="antenna-settings" disabled={busy}>
      <legend>PCB · radio to antenna</legend>
      <label>
        Topology
        <select
          aria-label="PCB topology"
          value={topology}
          onChange={(e) => setTopology(e.target.value as PcbTopology)}
        >
          {Object.entries(PCB_TOPOLOGIES).map(([k, name]) => (
            <option key={k} value={k}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Package
        <select
          aria-label="Chip package"
          value={pkg}
          onChange={(e) => setPkg(e.target.value as PackageId | 'ideal')}
        >
          <option value="ideal">No package model</option>
          {['0201', '0402', '0603', '0805', '1206'].map((p) => (
            <option key={p} value={p}>
              {p} · typical
            </option>
          ))}
        </select>
      </label>
      <Button
        size="sm"
        onClick={() =>
          useDesignStore
            .getState()
            .step('Added PCB matching network', (d) => pcbLadder(d, frequency, topology, pkg), {
              undo: true,
            })
        }
      >
        Add network
      </Button>
    </fieldset>
  );
}

export function StockSearch({
  busy,
  band,
  onRun,
  onEdit,
}: {
  busy: boolean;
  band: AntennaBand;
  onRun: (s: AntennaStock) => void;
  onEdit: () => void;
}) {
  const records = usePartLibrary((s) => s.parts);
  const [source, setSource] = useState<'values' | 'library'>('values');
  const [filter, setFilter] = useState('');
  const [inductors, setL] = useState('1 1.2 1.5 1.8 2 2.2 2.4 2.7 3.3 3.9 4.7 5.6 6.8 8.2 10');
  const [capacitors, setC] = useState('0.3 0.4 0.5 0.6 0.7 0.8 0.9 1 1.2 1.5 1.8 2.2 2.7 3.3');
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
      onRun(
        source === 'values'
          ? {
              kind: 'values',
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
    <details
      className="row antenna-stock"
      onChange={() => {
        setError('');
        onEdit();
      }}
    >
      <summary>Search available parts · values or S2P</summary>
      <fieldset className="antenna-settings" disabled={busy}>
        <label>
          Source
          <select
            aria-label="Stock source"
            value={source}
            onChange={(e) => setSource(e.target.value as 'values' | 'library')}
          >
            <option value="values">Value lists</option>
            <option value="library">S2P part library</option>
          </select>
        </label>
        {source === 'values' ? (
          <>
            <div className="small">
              Edit the example lists to match your stock. Package and Q estimates apply. Use S2P for
              specific parts.
            </div>
            <label>
              L (nH)
              <textarea
                aria-label="Stock L in nH"
                rows={2}
                value={inductors}
                onChange={(e) => setL(e.target.value)}
              />
            </label>
            <label>
              C (pF)
              <textarea
                aria-label="Stock C in pF"
                rows={2}
                value={capacitors}
                onChange={(e) => setC(e.target.value)}
              />
            </label>
          </>
        ) : (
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
              Filter
              <input
                value={filter}
                placeholder="Part numbers, separated by commas"
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
            <div className="small">
              Inductors {parts.filter((p) => p.type === 'L').length} · Capacitors{' '}
              {parts.filter((p) => p.type === 'C').length} in band. Check footprint and fixture. S2P
              replaces the generic package. A different fixture uses extracted impedance.
            </div>
          </>
        )}
        <Button onClick={search} disabled={source === 'library' && !parts.length}>
          Find best combination
        </Button>
        {error && (
          <div className="danger" role="alert">
            {error}
          </div>
        )}
        <div className="small">
          Exhaustive on the checked band. Only unfixed L and C positions vary. Preview the result
          before applying.
        </div>
      </fieldset>
    </details>
  );
}
