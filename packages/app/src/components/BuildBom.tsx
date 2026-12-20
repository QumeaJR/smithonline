import {
  evaluateLadder,
  formatEngineering,
  vswrTowards,
  type BomRow,
  type Complex,
  type Realization,
} from '@smithonline/core';
import { useMemo } from 'react';
import { designBomRows, downloadBuildBom } from '../lib/buildBom';
import { targetOf } from '../lib/design';
import { designBuild } from '../lib/designBuild';
import { fmtComplex, fmtFrequency, fmtNum, fmtSig, hasValue } from '../lib/format';
import { effectiveElements, previewRealization } from '../lib/realize';
import { builtNetwork } from '../lib/simexport';
import { tourUi } from '../lib/tourUi';
import { useDesignStore } from '../store/useDesignStore';
import { usePartLibrary } from '../store/usePartLibrary';
import { Button } from './ui/Button';
import { Switch } from './ui/Switch';

function value(v: number, unit: string): string {
  if (!Number.isFinite(v)) return 'Unknown';
  if (!unit || unit === 'λ') return fmtSig(v, 5) + unit;
  return formatEngineering(v, { unit, digits: 5 });
}

function partNotes(row: BomRow, fixed?: boolean): string[] {
  const notes: string[] = [];
  if (row.locked) notes.push('Locked');
  if (row.source === 'no library part') notes.push('No library part, kept design value');
  else if (row.source === 'no stock value') notes.push('No stock value, kept design value');
  else if (row.source === 'exact' && !row.locked && ['L', 'C', 'R'].includes(row.part))
    notes.push('Kept design value');
  if (fixed && !row.locked && row.deviationPercent)
    notes.push('Fixed for optimization only. Lock in Network to keep this value.');
  if (row.pkg) notes.push(row.pkg);
  if (row.width !== undefined) notes.push(`Width ${value(row.width, 'm')}`);
  if (row.manufacturer || row.partNumber)
    notes.push([row.manufacturer, row.partNumber].filter(Boolean).join(' '));
  if (row.effective !== undefined)
    notes.push(
      Number.isFinite(row.effective)
        ? `Effective ${value(row.effective, row.unit)} at f₀`
        : 'No effective value at f₀',
    );
  return notes;
}

/** Preview uses the same realization as the chart. Applying only toggles the overlay. */
export function BuildBom({ active }: { readonly active: Realization | null }) {
  const design = useDesignStore((s) => s.design);
  const library = usePartLibrary((s) => (design.realize.series === 'library' ? s.parts : null));
  const { realize, frequency } = design;
  const preview = useMemo(() => {
    if (!design.elements.length) return null;
    const candidate = active ?? previewRealization(design, effectiveElements(design));
    const { board, table } = designBuild(design);
    const built = builtNetwork(design, table, candidate, board);
    const target = targetOf(design);
    const score = (z: Complex) => (hasValue(z) ? fmtNum(vswrTowards(z, target), 3) : 'No data');
    return {
      candidate,
      target,
      rows: designBomRows(design, candidate),
      designScore: score(candidate.idealResult.zin),
      selectedScore: score(candidate.result.zin),
      builtScore:
        built.board || built.packaged
          ? score(evaluateLadder(built.ladder, { arcSteps: 0 }).zin)
          : null,
    };
    // Library changes must refresh the preview even while Realize is off.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design, active, library]);

  if (!preview)
    return (
      <div className="row">
        <span className="muted small">Add a part to preview the BOM.</span>
        <Button
          size="sm"
          onClick={() => {
            tourUi.closeTool();
            tourUi.show('network');
          }}
        >
          Open network
        </Button>
      </div>
    );
  const { candidate, target, rows, designScore, selectedScore, builtScore } = preview;
  return (
    <div className="build-bom">
      <div className="bom-metrics" role="status">
        <div className="bom-context">
          <strong>{realize.enabled ? 'Applied' : 'Preview'}</strong>
          VSWR at {fmtFrequency(frequency)} · target{' '}
          {target.im ? fmtComplex(target) : fmtSig(target.re)} Ω
        </div>
        <dl>
          <div>
            <dt>Design</dt>
            <dd>{designScore}</dd>
          </div>
          <div>
            <dt>Selected</dt>
            <dd>{selectedScore}</dd>
          </div>
          {builtScore !== null && (
            <div>
              <dt>As built</dt>
              <dd>{builtScore}</dd>
            </div>
          )}
        </dl>
      </div>
      <div className="bom-scroll">
        <table aria-label="Bill of materials, load to source">
          <thead>
            <tr>
              <th>Load → source</th>
              <th>Design</th>
              <th>BOM</th>
            </tr>
          </thead>
          {rows.map((row) => {
            const notes = partNotes(row, design.elements[row.position - 1]?.fixedForOptimization);
            return (
              <tbody key={`${row.position}-${row.part}`}>
                <tr>
                  <th scope="row">
                    {row.position} · {row.element}
                    {design.elements[row.position - 1]?.kind === 'RLC' ? ' ' + row.part : ''}
                  </th>
                  <td>{value(row.ideal, row.unit)}</td>
                  <td>{value(row.realized, row.unit)}</td>
                </tr>
                {(notes.length > 0 || row.overLimit) && (
                  <tr>
                    <td colSpan={3}>
                      {notes.join(' · ')}
                      {row.overLimit && <strong> {row.overLimit} limit exceeded</strong>}
                    </td>
                  </tr>
                )}
              </tbody>
            );
          })}
        </table>
      </div>
      {rows.some((row) => row.effective !== undefined) && (
        <p className="muted small">
          Library nominal values are estimates. Check part numbers before ordering.
        </p>
      )}
      <div className="row bom-actions">
        <Switch
          tour="build.apply"
          checked={realize.enabled}
          onChange={(enabled) => useDesignStore.getState().setRealize({ enabled })}
        >
          Apply to network
        </Switch>
        <Button
          size="sm"
          variant="primary"
          data-tour="build.bom"
          disabled={!realize.enabled}
          onClick={() => downloadBuildBom(design, candidate)}
        >
          Export BOM (CSV)
        </Button>
      </div>
      <p className="muted small">
        {realize.enabled
          ? 'Changes update the chart and BOM. Your design values stay editable.'
          : 'Apply to show selected values on the chart and enable CSV export.'}
      </p>
    </div>
  );
}
