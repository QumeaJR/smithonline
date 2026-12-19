import type { Ref } from 'react';
import type { MatchStep } from '../lib/antennaWorkflow';

const stages = {
  bands: 'Bands',
  circuit: 'Network',
  search: 'Optimize',
  results: 'Verify',
} as const;

export function AntennaSteps({
  body,
  screen,
  busy = false,
  proposed = false,
  commitBands,
  go,
}: {
  body?: Ref<HTMLDivElement>;
  screen: MatchStep;
  busy?: boolean;
  proposed?: boolean;
  commitBands: () => void;
  go?: (s: MatchStep) => void;
}) {
  return (
    <div ref={body} className="aw-steps" role="group" aria-label="Antenna matching steps">
      {(Object.keys(stages) as MatchStep[]).map((s, i) => (
        <button
          key={s}
          type={screen === 'circuit' && s === 'search' ? 'submit' : 'button'}
          form={screen === 'circuit' && s === 'search' ? 'antenna-source' : undefined}
          disabled={
            busy ||
            s === screen ||
            (screen === 'bands' && s !== 'circuit') ||
            (screen === 'circuit' && s === 'results') ||
            (proposed && s === 'results')
          }
          aria-current={s === screen ? 'step' : undefined}
          onClick={
            screen === 'bands'
              ? commitBands
              : screen === 'circuit' && s === 'search'
                ? undefined
                : () => go?.(s)
          }
        >
          <span>{i + 1}</span> {stages[s]}
        </button>
      ))}
    </div>
  );
}
