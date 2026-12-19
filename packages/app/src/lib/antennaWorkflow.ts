import {
  activeLoads,
  antennaBands,
  antennaGrid,
  antennaOverlap,
  assessAntennas,
  suggestAntennaBands,
  type AntennaBand,
  type AntennaStudy,
  type AntennaCondition,
  type AntennaTrace,
  type Element,
  type AntennaGoal,
  MAX_ANTENNAS,
} from '@smithonline/core';
import { compatibleCheck } from './antennaChecks';
import { ANTENNA_COLORS, antennaNetwork, limitingPoint } from './antenna';
import type { Design } from './design';
import { fmtFrequency } from './format';

export type MatchStep = 'bands' | 'circuit' | 'search' | 'results';

export const bandName = (b: AntennaBand) => fmtFrequency(b.start) + ' to ' + fmtFrequency(b.stop);
export const problem = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function selectedBands(study: AntennaStudy): readonly AntennaBand[] {
  if (study.bands?.length) return study.bands;
  const overlap = study.band ?? antennaOverlap(study.conditions);
  return overlap ? [overlap] : [];
}

export function firstBands(c: AntennaCondition): readonly AntennaBand[] {
  const suggested = suggestAntennaBands(c);
  return suggested.length
    ? suggested
    : [{ start: c.points[0]!.frequency, stop: c.points.at(-1)!.frequency }];
}

/** Validation is local to the selected intervals. The displayed sweep keeps the full file. */
export function withBands(study: AntennaStudy, bands: readonly AntennaBand[]): AntennaStudy {
  if (!bands.length) throw new Error('Select at least one operating band.');
  const checks = study.checks?.filter((c) => compatibleCheck(c, study.conditions));
  const next: AntennaStudy = {
    ...(checks?.length ? { checks } : {}),
    conditions: study.conditions,
    goal: study.goal,
    sourceX: study.sourceX ?? 0,
    bands,
  };
  return { ...next, bands: antennaBands(next) };
}

// A verification sweep can cover just one band of a multiband design.
// A load used to choose parts must cover every one.
export function buildBands(file: AntennaCondition, bands: readonly AntennaBand[]) {
  const usable = bands.filter((b) => {
    try {
      antennaBands({
        goal: 'vswr',
        conditions: [{ ...file, built: false, enabled: true }],
        bands: [b],
      });
      return true;
    } catch {
      return false;
    }
  });
  if (!usable.length)
    throw new Error(
      'A measured build needs passive data across at least one complete operating band.',
    );
  return usable;
}

export function addTraces(
  study: AntennaStudy,
  files: readonly AntennaCondition[],
  built: boolean,
): AntennaStudy {
  const list = [...study.conditions];
  if (list.length + files.length > MAX_ANTENNAS)
    throw new Error('Up to ' + MAX_ANTENNAS + ' traces fit in a project.');
  const bands = selectedBands(study);
  for (const file of files) {
    let name = file.name;
    for (let n = 2; list.some((c) => c.name === name); n++)
      name = file.name.slice(0, 245) + ' (' + n + ')';
    // Measured builds
    // never flow through a second ladder, even in complex-source mode.
    if (built) buildBands(file, bands);
    else
      antennaGrid({ conditions: [{ ...file, enabled: true, built: false }], bands, goal: 'vswr' });
    list.push({ ...file, name, built, enabled: true });
  }
  return withBands({ ...study, conditions: list }, bands);
}

export interface ComparisonTrace extends AntennaTrace {
  color: string;
  built?: boolean;
  reference?: boolean;
}
export interface BandReport {
  band: AntennaBand;
  traces: ComparisonTrace[];
  omitted: string[];
  barePower: number;
  networkPower: number;
  before: AntennaTrace;
  after: AntennaTrace;
}
function reportBand(
  d: Design,
  study: AntennaStudy,
  band: AntennaBand,
  network: readonly Element[],
): BandReport {
  const span = { ...study, bands: [band] };
  const grid = antennaGrid(span, true);
  const bare = assessAntennas([], d.z0, span, grid);
  const result = assessAntennas(network, d.z0, span, grid);
  const inputs = activeLoads(study.conditions);
  const traces: ComparisonTrace[] = result.traces.map((t, i) => ({
    ...t,
    name: inputs.length === 1 ? 'Network' : inputs[i]!.name,
    color: ANTENNA_COLORS[study.conditions.indexOf(inputs[i]!)]!,
  }));
  const omitted: string[] = [];
  if (inputs.length === 1)
    traces.unshift({
      ...bare.worst,
      name: 'Bare',
      color: 'var(--text-secondary)',
      reference: true,
    });
  for (const [i, c] of study.conditions.entries()) {
    if (!c.built || !c.enabled) continue;
    try {
      const b = assessAntennas([], d.z0, {
        ...span,
        goal: 'vswr',
        conditions: [{ ...c, built: false }],
      }).worst;
      traces.push({ ...b, color: ANTENNA_COLORS[i]!, built: true });
    } catch {
      omitted.push(c.name);
    }
  }
  return {
    band,
    traces,
    omitted,
    before: bare.worst,
    after: result.worst,
    barePower: Math.min(...bare.traces.map((t) => t.leastPower.power)),
    networkPower: Math.min(...result.traces.map((t) => t.leastPower.power)),
  };
}
export function compareBands(d: Design, study: AntennaStudy) {
  const network = antennaNetwork(d);
  return antennaBands(study).map((b) => reportBand(d, study, b, network));
}

export function worstPoint(
  reports: readonly BandReport[],
  side: 'before' | 'after',
  goal: AntennaGoal,
) {
  const points = reports.map((r) => limitingPoint(r[side], goal));
  return points.reduce((a, b) =>
    (goal === 'power' ? a.power < b.power : a.vswr > b.vswr) ? a : b,
  );
}
