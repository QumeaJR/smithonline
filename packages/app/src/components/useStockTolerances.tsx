import { useState } from 'react';
import type { StockTolerance } from '@smithonline/core';
import type { Design, SavedStockLimit } from '../lib/design';
import { slotName, unit } from '../lib/antennaBench';

interface Field {
  value: string;
  unit: StockTolerance['unit'];
  invalid?: boolean;
}

export function useStockTolerances(design: Design) {
  const saved = design.antennaInventory?.spreads ?? [];
  const slots = design.elements
    .flatMap((el, index) =>
      el.kind === 'L' || el.kind === 'C' ? [{ el, index, key: el.id + '-' + el.kind }] : [],
    )
    .reverse();
  const [enabled, toggle] = useState(() =>
    slots.some(({ el }) => saved.some((r) => r.id === el.id && r.kind === el.kind)),
  );
  const [fields, set] = useState(new Map<string, Field>());
  const controls = slots.map(({ el, index, key }) => {
    const initial = saved.find((r) => r.id === el.id && r.kind === el.kind);
    const field: Field = fields.get(key) ?? {
      unit: initial?.unit ?? unit(el),
      value: initial ? String(initial.limit) : '',
    };
    function edit(next: Field) {
      set((prev) => new Map(prev).set(key, next));
    }
    return { el, index, key, field, edit };
  });
  const count = controls.filter((c) => Number(c.field.value) > 0).length;
  function read() {
    if (!enabled) return null;
    const limits: SavedStockLimit[] = [];
    const rows: StockTolerance[] = [];
    for (const { el, index, field } of controls) {
      const limit = Number(field.value);
      if (
        field.invalid ||
        !Number.isFinite(limit) ||
        limit < 0 ||
        (field.unit === '%' && limit >= 100)
      )
        throw new Error(
          'Check the tolerance for ' +
            slotName(el, index) +
            '. Use a positive limit below 100% or leave it blank.',
        );
      if (!limit) continue;
      limits.push({ id: el.id, kind: el.kind, unit: field.unit, limit });
      rows.push({ index, unit: field.unit, limit });
    }
    if (!rows.length)
      throw new Error(
        'Enter a tolerance for at least one part or turn off tolerance optimization.',
      );
    return { saved: limits, rows };
  }
  return {
    read,
    controls: slots.length > 0 && (
      <div className="stock-limits">
        <label>
          <input type="checkbox" checked={enabled} onChange={(e) => toggle(e.target.checked)} />
          Optimize for tolerances
        </label>
        {enabled ? (
          <>
            <small>
              Use the tolerance of the parts you stock. A fixed value can still vary in production.
            </small>
            {controls.map(({ el, index, key, field, edit }) => {
              const name = slotName(el, index);
              return (
                <div className="stock-position" key={key}>
                  <span>
                    {name}
                    {el.fixedForOptimization && ' · fixed'}
                  </span>
                  <span>±</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={field.value}
                    aria-label={'Stock tolerance ' + name}
                    onChange={(e) =>
                      edit({ ...field, value: e.target.value, invalid: e.target.validity.badInput })
                    }
                  />
                  <select
                    aria-label={'Stock tolerance unit ' + name}
                    value={field.unit}
                    onChange={(e) => edit({ ...field, unit: e.target.value as Field['unit'] })}
                  >
                    <option>{unit(el)}</option>
                    <option>%</option>
                  </select>
                </div>
              );
            })}
            <small>
              {count ? 3 ** count + ' cases per network · ' : ''}Low, nominal and high values in
              every combination. Blank or zero holds a part nominal. Q and package models stay
              fixed.
            </small>
          </>
        ) : (
          <small>Search all listed combinations at nominal values.</small>
        )}
      </div>
    ),
  };
}
