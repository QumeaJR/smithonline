import type { Element, BenchTolerance } from '@smithonline/core';
import { slotName, unit } from '../lib/antennaBench';

export function AntennaTolerances({
  parts,
  saved,
  held,
  library,
}: {
  parts: readonly Element[];
  saved: readonly BenchTolerance[] | undefined;
  held: readonly number[];
  library: boolean;
}) {
  const slots = parts
    .map((el, index) => ({ el, index }))
    .filter(({ el }) => el.kind === 'L' || el.kind === 'C');
  if (!slots.length) return null;
  return (
    <details className="bench-stock bench-tolerances" open={!!saved?.length}>
      <summary>Part tolerances · {saved?.length ? 'saved' : 'optional'}</summary>
      <p>
        Blank means nominal. Test low, nominal and high values across all bands. Parts left in place
        keep the same value.
      </p>
      <div className="bench-limits">
        <span>Position</span>
        <span>Fitted ±</span>
        <span>New ±</span>
        <span>Unit</span>
        {slots.reverse().map(({ el, index }) => {
          const name = slotName(el, index);
          const row = saved?.find((r) => r.index === index);
          const fixed =
            ('fixedForOptimization' in el && el.fixedForOptimization) || held.includes(index);
          return (
            <div key={index}>
              <span>{name}</span>
              <input
                type="number"
                min="0"
                step="any"
                placeholder="0"
                aria-label={'Fitted tolerance ' + name}
                name={'old-' + index}
                defaultValue={row?.fitted || ''}
              />
              {fixed || library ? (
                <span>{fixed ? 'Held' : 'S2P'}</span>
              ) : (
                <input
                  type="number"
                  min="0"
                  step="any"
                  placeholder="0"
                  aria-label={'New tolerance ' + name}
                  name={'new-' + index}
                  defaultValue={row?.replacement || ''}
                />
              )}
              <select
                aria-label={'Tolerance unit ' + name}
                name={'unit-' + index}
                defaultValue={row?.unit ?? unit(el)}
              >
                <option>{unit(el)}</option>
                <option>%</option>
              </select>
            </div>
          );
        })}
      </div>
      <small>
        Use the datasheet limits for each position. New limits apply to all value candidates there.
        S2P models stay fixed.
      </small>
    </details>
  );
}
