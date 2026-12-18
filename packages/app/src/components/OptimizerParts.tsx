import { primaryValueOf } from '@smithonline/core';
import { optimizationIndices } from '../lib/design';
import { elementName, elementSummary } from '../lib/elements';
import { useDesignStore } from '../store/useDesignStore';
import { Button } from './ui/Button';

export function OptimizerParts({ busy, compact = false }: { busy: boolean; compact?: boolean }) {
  const design = useDesignStore((s) => s.design);
  const adjustable = design.elements.flatMap((el, i) =>
    primaryValueOf(el) === null ? [] : [{ el, i }],
  );
  const varied = optimizationIndices(design.elements);
  const fixedCount = adjustable.length - varied.length;
  const { setOptimizerFixed } = useDesignStore.getState();
  const bounds =
    'Lumped parts stay between Z0 / 25 and 10 Z0 of reactance at band centre, lines and stubs between 10° and 170°.';
  return (
    <>
      {adjustable.length === 0 ? (
        <div className="row">
          Add a tunable element to optimize. RLC blocks and library parts stay fixed.
        </div>
      ) : (
        <>
          <details className="optimizer-fixed row">
            <summary>
              Fix values · {fixedCount} of {adjustable.length} fixed
            </summary>
            <div className="actions">
              <Button
                size="sm"
                disabled={busy || !varied.length}
                onClick={() => setOptimizerFixed('all', true)}
              >
                Fix all
              </Button>
              <Button
                size="sm"
                disabled={busy || !fixedCount}
                onClick={() => setOptimizerFixed('all', false)}
              >
                Release all
              </Button>
            </div>
            <div className="optimizer-parts">
              {adjustable.map(({ el, i }) => (
                <label key={el.id}>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={!!el.fixedForOptimization}
                    onChange={(e) => setOptimizerFixed(i, e.target.checked)}
                  />
                  <span>
                    {i + 1} · {elementName(el)}
                  </span>
                  <span className="mono">{elementSummary(el)}</span>
                </label>
              ))}
            </div>
            <div>
              Checked values stay in the network at their current settings. Tolerance and Realize
              are unchanged. {compact && bounds}
            </div>
          </details>
          {(!compact || !varied.length) && (
            <div className="row">
              {varied.length === 0
                ? 'All tunable values are fixed. Release at least one to optimize.'
                : `Varies ${varied.length} of ${design.elements.length} elements. ${bounds}`}
            </div>
          )}
        </>
      )}
    </>
  );
}
