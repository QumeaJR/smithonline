import { useMemo } from 'react';
import {
  measuredBuildPeaks,
  sharedPartOptions,
  type AntennaCondition,
  type AntennaBand,
  type MeasurementCheckRequest,
} from '@smithonline/core';
import { partText, slotName } from '../lib/antennaBench';
import { bandName, buildBands, problem } from '../lib/antennaWorkflow';
import { fmtNum, fmtFrequency } from '../lib/format';

interface Props {
  build: AntennaCondition;
  reference: AntennaCondition;
  bands: readonly AntennaBand[];
}

/** This is a direct comparison of the two measurements. No schematic or fitted
 * values are needed, even if inversion fails or the board has no free slots. */
export function MeasuredChange({ build, reference, bands }: Props) {
  const result = useMemo(() => {
    try {
      const common = buildBands(reference, buildBands(build, bands));
      return { peaks: measuredBuildPeaks(reference, build, common) };
    } catch (e) {
      return { error: problem(e) };
    }
  }, [build, reference, bands]);
  if (!result.peaks) return <p className="aw-warning">No common complete band. {result.error}</p>;
  return (
    <div className="bench-measured">
      <div className="antenna-line">
        <b>Measured peak VSWR</b>
        <span>{build.z0} Ω</span>
      </div>
      {result.peaks.map(({ band, reference: a, build: b }) => {
        const difference = b.vswr - a.vswr;
        return (
          <div key={band.start}>
            {bands.length > 1 && <small>{bandName(band)}</small>}
            <div className="bench-measured-grid">
              <div>
                Reference<b>{fmtNum(a.vswr, 3)}</b>
                {fmtFrequency(a.frequency)}
              </div>
              <div>
                Selected<b>{fmtNum(b.vswr, 3)}</b>
                {fmtFrequency(b.frequency)}
              </div>
              <div>
                Change
                <b>
                  {difference >= 0.0005 ? '+' : ''}
                  {fmtNum(difference, 3)}
                </b>
                {Math.abs(difference) < 0.0005
                  ? 'Under 0.0005'
                  : difference < 0
                    ? 'Lower peak'
                    : 'Higher peak'}
              </div>
            </div>
          </div>
        );
      })}
      {reference.z0 !== build.z0 && (
        <small>
          Reference converted from {reference.z0} Ω to {build.z0} Ω.
        </small>
      )}
      {result.peaks.length < bands.length && (
        <small>
          Only {result.peaks.length} of {bands.length} complete bands in common.
        </small>
      )}
    </div>
  );
}

export function FittedChange({
  request,
  onLink,
}: {
  request: MeasurementCheckRequest;
  onLink: (index: number, linked: boolean) => void;
}) {
  const { referenceNetwork: before, network: after, sharedIndices = [] } = request;
  if (!request.reference.built) return null;
  if (before.length !== after.length) {
    return <small>Different network lengths. Fitted values vary independently.</small>;
  }
  const options = sharedPartOptions(request);
  return (
    <>
      <ul className="bench-changes">
        {after
          .map((el, index) => ({ el, index }))
          .reverse()
          .map(({ el, index }) => {
            const prev = before[index]!;
            const option = options.find((o) => o.index === index);
            const name = slotName(el, index);
            const sameSlot = slotName(prev, index) === name;
            const same = sameSlot && partText(prev) === partText(el);
            return (
              <li key={index}>
                <span>{sameSlot ? name : slotName(prev, index) + ' → ' + name}</span>
                <b>{same ? partText(el) : partText(prev) + ' → ' + partText(el)}</b>
                {option &&
                  (option.conflict ? (
                    <small>
                      Fitted tolerances differ. Reconcile them before linking this position.
                    </small>
                  ) : (
                    <label className="bench-shared">
                      <input
                        type="checkbox"
                        aria-label={'Same part ' + name}
                        checked={sharedIndices.includes(index)}
                        onChange={(e) => onLink(index, e.target.checked)}
                      />
                      Same part · ±{option.limit.fitted} {option.limit.unit}
                    </label>
                  ))}
              </li>
            );
          })}
      </ul>
      {options.some((o) => !o.conflict) && (
        <small>
          Select only parts left soldered in place. Both scans use the indicated tolerance for each
          linked part. Closing the check clears these links.
        </small>
      )}
    </>
  );
}
