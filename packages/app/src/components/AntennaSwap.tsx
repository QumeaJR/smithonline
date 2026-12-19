import { useMemo } from 'react';
import {
  checkAntennaSwap,
  type AntennaCondition,
  type BenchRequest,
  type BenchChoice,
  type BenchResult,
  type BenchScore,
} from '@smithonline/core';
import { type Design } from '../lib/design';
import { antennaNetwork, percent } from '../lib/antenna';
import { resolveFitted, slotName, partText, unit } from '../lib/antennaBench';
import { fmtComplex, fmtFrequency, fmtNum, fmtSig } from '../lib/format';
import { problem } from '../lib/antennaWorkflow';
import { Button } from './ui/Button';

export function SwapSummary({
  design,
  req,
  result,
  choice,
  onChoice,
  nominal,
  onNominal,
  onApply,
}: {
  design: Design;
  req: BenchRequest;
  result: BenchResult;
  choice: BenchChoice | undefined;
  onChoice: (id: 'one' | 'two') => void;
  onApply: () => void;
  nominal: boolean;
  onNominal: (show: boolean) => void;
}) {
  const power = req.goal === 'power';
  const metric = (s: BenchScore) => (power ? percent(s.power) : fmtNum(s.vswr, 3));
  const checked = result.checked;
  const safe = checked && (checked.one || checked.two);
  const picks = !nominal && checked && safe ? checked : result;
  const compare = safe && (result.one !== checked?.one || result.two !== checked?.two);
  const others = design.antennas!.conditions.filter(
    (c) => c.enabled && c.built && c.fitted && c.name !== req.build.name,
  );
  return (
    <section className="bench-swap">
      <div className="antenna-line">
        <b>{checked && !safe ? 'Tolerance check' : 'Next bench test'}</b>
        <small>{result.tested} alternatives tested</small>
      </div>
      {checked && choice && !safe && (
        <p role="status" className="aw-warning">
          Keep the fitted parts. No tested swap improves every tolerance case. The nominal result
          below is for comparison.
        </p>
      )}
      {compare && (
        <div className="bench-switch">
          <Button size="sm" pressed={!nominal} onClick={() => onNominal(false)}>
            With tolerances
          </Button>
          <Button size="sm" pressed={nominal} onClick={() => onNominal(true)}>
            Nominal best
          </Button>
        </div>
      )}
      {checked && choice && safe && (
        <small>
          {nominal
            ? 'Best at the printed values.'
            : 'Ranked by the smallest gain across tested cases.'}{' '}
          Scores and plots use nominal values.
        </small>
      )}
      {picks.one && picks.two && (
        <div className="bench-switch">
          <Button size="sm" pressed={choice === picks.one} onClick={() => onChoice('one')}>
            One swap · {metric(picks.one)}
          </Button>
          <Button size="sm" pressed={choice === picks.two} onClick={() => onChoice('two')}>
            Two swaps · {metric(picks.two)}
          </Button>
        </div>
      )}
      {choice ? (
        <>
          <ul className="bench-changes">
            {req.network
              .map((el, i) => ({ el, i }))
              .reverse()
              .map(({ el, i }) => {
                const change = choice.changes.find((c) => c.index === i);
                const limit = req.build.tolerances?.find((r) => r.index === i);
                const tolerance = (v: number | undefined) =>
                  v && limit ? '±' + v + ' ' + limit.unit : 'nominal';
                return (
                  <li key={i} className={change ? 'replace' : 'keep'}>
                    <span>
                      {slotName(el, i)}
                      {checked && (el.kind === 'L' || el.kind === 'C') && (
                        <small>
                          {tolerance(limit?.fitted)}
                          {change &&
                            ' → ' +
                              (change.replacement.kind === 'part'
                                ? 'S2P'
                                : tolerance(limit?.replacement))}
                        </small>
                      )}
                    </span>
                    <b>
                      {change ? (
                        <>
                          {partText(el)} → {partText(change.replacement)}
                        </>
                      ) : (
                        'Keep ' + partText(el)
                      )}
                    </b>
                  </li>
                );
              })}
          </ul>
          <div className="bench-score">
            <span>{power ? 'Est. minimum port power' : 'Worst VSWR · measured → estimate'}</span>
            <strong>
              {metric(result.before)} → {metric(choice)}
            </strong>
          </div>
          <p className="aw-note">
            {power
              ? 'Estimated worst VSWR ' + fmtNum(choice.vswr, 3)
              : 'Estimated minimum port power ' +
                percent(result.before.power) +
                ' → ' +
                percent(choice.power)}
            . Peak VSWR at {fmtFrequency(choice.frequency)}.
          </p>
          {choice.spread && <ToleranceResult req={req} choice={choice} />}
          {choice.power < result.before.power - 1e-6 && (
            <p className="aw-warning">This swap lowers the estimated power floor.</p>
          )}
          {others.map((c) => (
            <CrossCheck
              key={c.name}
              other={c}
              design={design}
              req={req}
              choice={choice}
              before={result.before}
            />
          ))}
          {!others.length && (
            <p className="aw-note">
              Estimate from one build. Confirm the fitted parts of another scan to cross-check it.
              Remeasure before accepting the change.
            </p>
          )}
          <Button size="sm" onClick={onApply}>
            Copy values to schematic
          </Button>
          <small>Only the parts change. The schematic still uses the original bare load.</small>
        </>
      ) : (
        <p role="status">
          Keep the fitted values. No tested swap improves{' '}
          {power ? 'minimum port power' : 'worst VSWR'} across the selected bands.
        </p>
      )}
      {result.pairsSkipped && (
        <p>Only single swaps checked. Narrow the stock lists to test pairs.</p>
      )}
      {result.rejected > 0 && <p>{result.rejected} alternatives failed model checks.</p>}
      <div className="bench-inference">
        <span>Estimated antenna at {fmtFrequency(result.marker)}</span>
        <b>{fmtComplex(result.load)} Ω</b>
      </div>
      <small>
        Inferred by removing the confirmed network from this scan. Maximum local Γ error
        amplification {fmtNum(result.sensitivity, 2)}×. The estimate depends on the model and
        calibration.
      </small>
    </section>
  );
}
function CrossCheck({
  other,
  design,
  req,
  choice,
  before,
}: {
  other: AntennaCondition;
  design: Design;
  req: BenchRequest;
  choice: BenchChoice;
  before: BenchScore;
}) {
  const check = useMemo(() => {
    try {
      const elements = resolveFitted(design, other);
      return {
        result: checkAntennaSwap(req, other, antennaNetwork({ ...design, elements }), choice),
      };
    } catch (e) {
      return { error: problem(e) };
    }
  }, [design, other, req, choice]);
  if (!check.result)
    return (
      <p className="aw-warning">
        Cross-check unavailable for {other.name}. {check.error}
      </p>
    );
  const { discrepancy, baseline, swap } = check.result;
  const gamma = (vswr: number) => 1 - 2 / (1 + vswr);
  const uncertain =
    req.goal === 'power'
      ? swap.power <= Math.max(baseline.power, before.power) ||
        Math.abs(baseline.power - before.power) >= choice.power - before.power
      : swap.vswr >= Math.min(baseline.vswr, before.vswr) ||
        discrepancy >= gamma(before.vswr) - gamma(choice.vswr);
  return (
    <div className={uncertain ? 'aw-warning bench-cross' : 'bench-cross'} role="status">
      <b>{uncertain ? 'Low confidence · test only' : 'Cross-check'}</b>
      <div>
        If both scans use the same antenna and setup, {other.name} predicts{' '}
        {req.goal === 'power'
          ? 'minimum port power ' + percent(baseline.power)
          : 'worst VSWR ' + fmtNum(baseline.vswr, 2)}{' '}
        for the current parts and{' '}
        {req.goal === 'power' ? percent(swap.power) : fmtNum(swap.vswr, 2)} after the swap.
      </div>
      <div>
        Peak |ΔΓ| {fmtNum(discrepancy, 3)}.{' '}
        {uncertain
          ? 'Check the plane and measure the bare antenna in its final housing.'
          : 'Confirm on the VNA.'}
      </div>
    </div>
  );
}
function ToleranceResult({ req, choice }: { req: BenchRequest; choice: BenchChoice }) {
  const spread = choice.spread!;
  const power = req.goal === 'power';
  const format = (n: number) => (power ? percent(n) : fmtNum(n, 3));
  const { cases, improved, tied, low, high, margin, limiting } = spread;
  const failed = cases - improved - tied;
  const range = format(low) === format(high) ? format(low) : format(low) + ' to ' + format(high);
  const slots = limiting.map(({ index, fitted, replacement }) => {
    const el = req.network[index]!;
    const scale = el.kind === 'L' ? 1e9 : 1e12;
    return (
      '#' +
      (index + 1) +
      ' ' +
      fmtSig(fitted * scale, 5) +
      (replacement === undefined ? '' : ' → ' + fmtSig(replacement * scale, 5)) +
      ' ' +
      unit(el)
    );
  });
  if (cases === 1)
    return (
      <p className="aw-note">This change only uses nominal values. No entered tolerance applies.</p>
    );
  return (
    <div className={'bench-spread' + (improved === cases ? '' : ' risk')}>
      <b>
        {improved} of {cases} cases improve
      </b>
      {improved !== cases && (
        <div>
          {tied} unchanged · {failed} worse
        </div>
      )}
      <div>
        {power ? 'Minimum port power' : 'Worst VSWR'} · {range}
      </div>
      <div>
        {failed ? 'Largest setback' : 'Smallest improvement'} ·{' '}
        {fmtSig(!failed && tied ? 0 : Math.abs(margin) * (power ? 100 : 1), 3)}{' '}
        {power ? 'percentage points' : 'VSWR'}
      </div>
      {slots.length > 0 && high - low > 1e-10 && <small>Limiting case · {slots.join(' · ')}</small>}
      <small>Low, nominal and high values. These counts do not predict yield.</small>
    </div>
  );
}
