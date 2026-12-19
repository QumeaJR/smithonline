import { MAX_SWEEP_POINTS } from '../lib/datapoints';
import { useDesignStore } from '../store/useDesignStore';
import { Field } from './ui/Field';

/** One range for the Smith chart and Response, regardless of chart trace visibility. */
export function SweepFields({ label = 'Sweep' }: { readonly label?: string }) {
  const sweep = useDesignStore((s) => s.design.sweep);
  const { setSweep } = useDesignStore.getState();
  return (
    <div className="row fields">
      <Field
        label="from"
        value={sweep.start}
        unit="Hz"
        digits={5}
        min={1}
        onCommit={(start) => setSweep({ start })}
        ariaLabel={`${label} start`}
      />
      <Field
        label="to"
        value={sweep.stop}
        unit="Hz"
        digits={5}
        min={1}
        onCommit={(stop) => setSweep({ stop })}
        ariaLabel={`${label} stop`}
      />
      <Field
        label="points"
        value={sweep.points}
        plain
        min={2}
        onCommit={(points) => setSweep({ points: Math.min(MAX_SWEEP_POINTS, Math.round(points)) })}
        ariaLabel={`${label} points`}
      />
    </div>
  );
}
