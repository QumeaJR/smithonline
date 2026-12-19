import {
  antennaZAt,
  gammaToZ,
  validateAntenna,
  type AntennaCondition,
  type AntennaStudy,
  type MeasuredLoad,
  type MeasuredLoadInfo,
  type SweepLoad,
} from '@smithonline/core';
import type { Design } from './design';

/**
 * The imported rows are a projection of an immutable one-port measurement.
 * Keep their model with the rows so consumers that only see a list of Z
 * values also interpolate S11 in its original reference. Rebuilt on restore.
 */
const rows = new WeakMap<AntennaCondition, readonly SweepLoad[]>();
const models = new WeakMap<readonly SweepLoad[], MeasuredLoad>();
const antennaInfo = new WeakSet<MeasuredLoadInfo>();

export function isAntennaModel(info: MeasuredLoadInfo): boolean {
  return antennaInfo.has(info);
}

export function antennaLoadModel(points: readonly SweepLoad[]) {
  return models.get(points);
}

function nativeRows(c: AntennaCondition): readonly SweepLoad[] {
  const hit = rows.get(c);
  if (hit) return hit;
  validateAntenna(c);
  const loads = c.points.map(({ frequency, gamma }) => ({
    frequency,
    z: gammaToZ(gamma, c.z0),
  }));
  if (loads.some(({ z }) => !Number.isFinite(z.re) || !Number.isFinite(z.im)))
    throw new Error('The antenna file contains an unrepresentable impedance.');
  const lo = loads[0]!.frequency;
  const hi = loads[loads.length - 1]!.frequency;
  // A band tool requesting an unknown frequency must never score a guessed
  // endpoint. The UI refuses out-of-range marker edits before they commit.
  const interpolate = (f: number) => (f >= lo && f <= hi ? antennaZAt(c, f) : { re: NaN, im: NaN });
  // The usable-band search and response plots must also know the file
  // boundaries. The fit is disabled because we interpolate in S11 directly.
  const measured: MeasuredLoadInfo = {
    mode: 'linear',
    reason: 'disabled',
    points: loads.length,
    band: [lo, hi],
    range: [lo, hi],
    z0: c.z0,
    fit: null,
  };
  antennaInfo.add(measured);
  models.set(loads, Object.assign(interpolate, { measured }));
  rows.set(c, loads);
  return loads;
}

/**
 * Apply the first enabled bare antenna to DP1 and the full chart sweep.
 * The optimization bands restrict scoring only. A board measured after
 * assembly is never loaded through the ladder a second time.
 */
export function linkAntenna(d: Design, study: AntennaStudy, frequency?: number): Design {
  const primary = study.conditions.find((c) => c.enabled && !c.built);
  const band = study.bands?.[0];
  if (!primary || !band) throw new Error('Select an antenna and an optimization band.');
  const loads = nativeRows(primary);
  const start = loads[0]!.frequency;
  const stop = loads[loads.length - 1]!.frequency;
  const f = frequency ?? band.start + (band.stop - band.start) / 2;
  const load = antennaZAt(primary, f);
  const x = study.sourceX ?? 0;
  const { startSlot, privateMarker, ...rest } = d;
  void startSlot;
  void privateMarker;
  return {
    ...rest,
    antennas: study,
    frequency: f,
    load,
    target: x === 0 ? null : { re: d.z0, im: -x },
    sweep: {
      enabled: true,
      mode: 'datapoints',
      start,
      stop,
      points: loads.length,
      loads,
      loadsName: primary.name,
    },
  };
}

/** Leave a single fixed load at the selected frequency. The study and its
 * full measurement remain available in Undo. */
export function unlinkAntenna(d: Design): Design {
  if (!d.antennas?.bands?.length) return d;
  const { antennas, antennaInventory, ...rest } = d;
  void antennaInventory;
  void antennas;
  const { start, stop, points } = d.sweep;
  return {
    ...rest,
    privateMarker: true,
    sweep: { enabled: false, mode: 'frequency', start, stop, points },
  };
}

/**
 * Keep ordinary editor actions consistent with the measurement. A wizard
 * update passes a new study through linkAntenna. Editing the frequency or
 * source in the header must do the same without resetting the sweep switch.
 */
export function syncAntennaEdit(before: Design, next: Design): Design {
  if (
    before.privateMarker &&
    next.privateMarker &&
    before.load !== next.load &&
    !before.datapoints?.length &&
    !next.datapoints?.length &&
    (before.load.re !== next.load.re || before.load.im !== next.load.im)
  ) {
    const { privateMarker, ...manual } = next;
    void privateMarker;
    return manual;
  }
  const study = next.antennas;
  if (!study?.bands?.length || study !== before.antennas) return next;
  const sweep = next.sweep;
  const previous = before.sweep;
  if (
    sweep.loads !== previous.loads ||
    sweep.mode !== previous.mode ||
    sweep.start !== previous.start ||
    sweep.stop !== previous.stop ||
    sweep.points !== previous.points ||
    (next.startSlot ?? 0) !== 0 ||
    (next.frequency === before.frequency &&
      (next.load.re !== before.load.re || next.load.im !== before.load.im))
  )
    throw new Error(
      'DP1 and the sweep follow the S1P file. Change the measurement in Antenna matching.',
    );

  const editTarget = next.target !== before.target;
  if (next.frequency === before.frequency && next.z0 === before.z0 && !editTarget) return next;
  if (!(next.frequency >= sweep.start && next.frequency <= sweep.stop))
    throw new Error(
      'Choose a frequency inside the antenna measurement. Extrapolation is disabled.',
    );
  if (next.target && !(Number.isFinite(next.target.im) && next.target.re > 0))
    throw new Error('Choose a positive source resistance and a finite reactance.');
  const z0 = editTarget && next.target ? next.target.re : next.z0;
  const x = next.target?.im;
  const source = editTarget ? { ...study, sourceX: x ? -x : 0 } : study;
  const linked = linkAntenna({ ...next, z0 }, source, next.frequency);
  return { ...linked, sweep };
}
