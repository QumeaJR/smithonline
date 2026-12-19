import {
  sharedPartOptions,
  type AntennaCondition,
  type SavedAntennaCheck,
} from '@smithonline/core';

/** Validate links against the recorded parts, even on disabled scans. The
 * worker also checks the effective RF models before scoring the pair. */
export function compatibleCheck(check: SavedAntennaCheck, conditions: readonly AntennaCondition[]) {
  const build = conditions.find((c) => c.name === check.build);
  const reference = conditions.find((c) => c.name === check.reference);
  if (
    !build?.built ||
    !build.fitted?.length ||
    !reference ||
    reference === build ||
    (reference.built && !reference.fitted?.length)
  )
    return false;
  const indices = check.sharedIndices;
  if (
    !Array.isArray(indices) ||
    indices.length > build.fitted.length ||
    new Set(indices).size !== indices.length
  )
    return false;
  if (!indices.length) return true;
  const options = sharedPartOptions({
    build,
    reference,
    network: build.fitted,
    referenceNetwork: reference.fitted ?? [],
    bands: [],
  });
  return indices.every((i) => options.some((o) => o.index === i && !o.conflict));
}

export function checksOf(
  raw: unknown,
  conditions: readonly AntennaCondition[],
): SavedAntennaCheck[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > conditions.length * (conditions.length - 1)) return null;
  const checks: SavedAntennaCheck[] = [];
  for (const check of raw as SavedAntennaCheck[]) {
    if (!check || !compatibleCheck(check, conditions)) return null;
    const { build, reference, limit, sharedIndices } = check;
    if (limit !== undefined && (!Number.isFinite(limit) || limit < 0 || limit > 2)) return null;
    if (checks.some((c) => c.build === build && c.reference === reference)) return null;
    checks.push({
      build,
      reference,
      sharedIndices: [...sharedIndices],
      ...(limit === undefined ? {} : { limit }),
    });
  }
  return checks;
}
