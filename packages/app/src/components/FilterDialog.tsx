import { useMemo, useState } from 'react';
import {
  designLcFilter,
  hasTwoEdges,
  MAX_FILTER_ORDER,
  parseFieldValue,
  type LcSpec,
  type LcFilter,
  type LcShape,
} from '@smithonline/core';
import { emptyDesign, identify, type Design } from '../lib/design';
import { BUILT_IN_BUILD, storedBuild } from '../lib/designBuild';
import { elementSummary, elementName } from '../lib/elements';
import { fmtFrequency, fmtSig } from '../lib/format';
import { useDesignStore } from '../store/useDesignStore';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { FilterPlots } from './FilterPlots';
import './filter.css';

const SHAPES = {
  lowpass: 'Low-pass',
  highpass: 'High-pass',
  bandpass: 'Band-pass',
  bandstop: 'Band-stop',
} as const;
const family = (s: LcSpec) => (s.response === 'butterworth' ? 'Butterworth' : 'Chebyshev I');

function network(filter: LcFilter): Design {
  const { ladder, spec, span } = filter;
  const band = hasTwoEdges(spec.shape)
    ? `${fmtFrequency(spec.edge)} to ${fmtFrequency(spec.upperEdge!)}`
    : fmtFrequency(spec.edge);
  // Include the notch or cutoff in the 601-point linear sweep. For a
  // band-pass preserve the edges at one and two thirds of the usual span.
  let stop = span[1];
  if (spec.shape !== 'bandpass') {
    const bin = Math.floor(((ladder.frequency - span[0]) / (stop - span[0])) * 600);
    if (bin >= 1) stop = span[0] + ((ladder.frequency - span[0]) * 600) / bin;
  }
  return {
    ...emptyDesign({ z0: spec.z0, frequency: ladder.frequency }),
    name: `${family(spec)} ${SHAPES[spec.shape]} N${spec.order} ${band}`,
    elements: identify(ladder.elements),
    build: storedBuild(BUILT_IN_BUILD),
    sweep: { enabled: true, start: span[0], stop, points: 601 },
  };
}

// The unit beside the field applies to bare numbers. Also accept explicit Hz, kHz, MHz or GHz.
function hz(text: string): number {
  if (!/[a-z]/i.test(text.replace(/[eE][+-]?\d+$/, '')))
    return Number(text.trim().replace(',', '.')) * 1e6;
  const v = parseFieldValue(text, ['Hz']);
  return v.ok ? v.value : NaN;
}

function Controls({
  label,
  input,
  change,
  unit,
}: {
  readonly label: string;
  readonly input: string;
  readonly change: (s: string) => void;
  readonly unit: string;
}) {
  return (
    <label>
      <span>{label}</span>
      <span className="lc-value">
        <input
          aria-label={label}
          inputMode="decimal"
          autoComplete="off"
          value={input}
          onChange={(e) => change(e.target.value)}
        />
        <span>{unit}</span>
      </span>
    </label>
  );
}

function Parts({ filter }: { readonly filter: LcFilter }) {
  const { ladder } = filter;
  return (
    <div className="lc-parts">
      <div className="lc-caption">
        <strong>LC ladder</strong> <span>Load → source</span>
      </div>
      <ol>
        {ladder.elements.map((el, i) => (
          <li key={i}>
            <span>
              {i + 1} ·{' '}
              {el.kind === 'RLC'
                ? `${el.orientation === 'series' ? 'Series' : 'Shunt'} LC (${el.connection})`
                : elementName(el)}
            </span>
            <strong>{elementSummary(el)}</strong>
          </li>
        ))}
      </ol>
    </div>
  );
}

interface Props {
  readonly onClose: () => void;
  readonly onCreate: (design: Design, build: boolean) => void;
}
// Reopen the last synthesized prototype in this session. Ladder edits stay independent.
let last: { name: string; spec: LcSpec } | null = null;

export function FilterDialog({ onClose, onCreate }: Props) {
  const current = useDesignStore((s) => s.design);
  const original = last?.name === current.name ? last.spec : null;
  const [shape, setShape] = useState<LcShape>(original?.shape ?? 'lowpass');
  const [response, setResponse] = useState<LcSpec['response']>(original?.response ?? 'butterworth');
  const [first, setFirst] = useState<LcSpec['first']>(original?.first ?? 'series');
  const [order, setOrder] = useState(original?.order ?? 5);
  const [ripple, setRipple] = useState(String(original?.rippleDb ?? 0.5));
  const [port, setPort] = useState(String(original?.z0 ?? current.z0));
  const [lower, setLower] = useState(fmtSig((original?.edge ?? current.frequency) / 1e6, 12));
  const [upper, setUpper] = useState(
    original?.upperEdge ? fmtSig(original.upperEdge / 1e6, 12) : '',
  );
  const paired = hasTwoEdges(shape);
  const changeShape = (next: LcShape) => {
    if (hasTwoEdges(next) && !paired && !upper) setUpper(fmtSig((hz(lower) * 1.2) / 1e6, 12));
    setShape(next);
  };
  const output = useMemo(() => {
    try {
      if (Number(port.replace(',', '.')) < 0.001)
        return 'Port resistance must be at least 0.001 Ω.';
      if (hz(lower) < 1) return 'Enter a frequency of 1 Hz or more.';
      return designLcFilter({
        shape,
        response,
        first,
        order,
        z0: Number(port.replace(',', '.')),
        edge: hz(lower),
        rippleDb: response === 'chebyshev' ? Number(ripple.replace(',', '.')) : 0.5,
        ...(paired ? { upperEdge: hz(upper) } : {}),
      });
    } catch (err) {
      return err instanceof Error ? err.message : 'Check your filter specifications.';
    }
  }, [shape, response, first, order, port, ripple, lower, paired, upper]);
  const filter = typeof output === 'string' ? null : output;
  const apply = (build: boolean) => {
    if (!filter) return;
    const next = network(filter);
    last = { name: next.name, spec: filter.spec };
    onCreate(next, build);
    onClose();
  };
  return (
    <Dialog
      title="LC filter design"
      subtitle="Ideal, lossless two-port"
      closeLabel="Close filter design"
      doneLabel="Close"
      className="lc-dialog"
      onClose={onClose}
      footer={
        <>
          <span className="muted lc-hint">
            Creates a new design. Undo restores the current network.
          </span>
          <Button disabled={!filter} onClick={() => apply(true)}>
            Create &amp; build
          </Button>
          <Button variant="primary" disabled={!filter} onClick={() => apply(false)}>
            Create network
          </Button>
        </>
      }
    >
      <div className="lc-grid">
        <div className="lc-spec">
          <div className="lc-caption">
            <strong>Specifications</strong>
          </div>
          <div className="lc-shapes" role="group" aria-label="Filter type">
            {(Object.keys(SHAPES) as LcShape[]).map((key) => (
              <Button key={key} pressed={shape === key} onClick={() => changeShape(key)}>
                {SHAPES[key]}
              </Button>
            ))}
          </div>
          <div className="lc-fields">
            <label>
              <span>Response family</span>
              <select
                aria-label="Response family"
                value={response}
                onChange={(e) => setResponse(e.target.value as LcSpec['response'])}
              >
                <option value="butterworth">Butterworth</option>
                <option value="chebyshev">Chebyshev I</option>
              </select>
            </label>
            <label>
              <span>Prototype order</span>
              <select
                aria-label="Prototype order"
                value={order}
                onChange={(e) => setOrder(Number(e.target.value))}
              >
                {Array.from({ length: MAX_FILTER_ORDER }, (_, i) => (
                  <option key={i + 1}>{i + 1}</option>
                ))}
              </select>
            </label>
            <Controls
              label={paired ? 'Lower edge' : 'Cutoff'}
              input={lower}
              change={setLower}
              unit="MHz"
            />
            {paired && <Controls label="Upper edge" input={upper} change={setUpper} unit="MHz" />}
            {response === 'chebyshev' && (
              <Controls label="Passband ripple" input={ripple} change={setRipple} unit="dB" />
            )}
            <Controls label="Both ports" input={port} change={setPort} unit="Ω" />
            <label>
              <span>Source end</span>
              <select
                aria-label="Source end"
                value={first}
                onChange={(e) => setFirst(e.target.value as LcSpec['first'])}
              >
                <option value="series">Series first</option>
                <option value="shunt">Shunt first</option>
              </select>
            </label>
          </div>
          {filter && (
            <div className="lc-notes">
              <p>
                {paired
                  ? `Centre ${fmtFrequency(filter.ladder.frequency)} · order ${order * 2}. `
                  : ''}
                Edge loss {response === 'butterworth' ? '3.010' : fmtSig(filter.spec.rippleDb)} dB.
              </p>
              {filter.turns !== 1 && (
                <p className="lc-alert">
                  Even-order Chebyshev requires an ideal {fmtSig(filter.turns, 5)}:1 transformer at
                  the load for equal ports. Choose an odd order for LC only.
                </p>
              )}
              {shape === 'bandstop' && (
                <p>
                  Band-stop resonators use ideal LC blocks. Package and Q models apply to individual
                  parts only.
                </p>
              )}
            </div>
          )}
        </div>
        {filter ? (
          <FilterPlots filter={filter} />
        ) : (
          <p role="alert" className="lc-alert">
            {String(output)}
          </p>
        )}
      </div>
      {filter && <Parts filter={filter} />}
    </Dialog>
  );
}
