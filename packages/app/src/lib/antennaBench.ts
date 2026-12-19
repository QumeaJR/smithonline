import {
  antennaValues,
  benchTolerances,
  compareAntennaBuild,
  assessAntennas,
  activeLoads,
  type AntennaCondition,
  type AntennaBand,
  type BenchChoice,
  type BenchRequest,
  type Element,
  type LibraryPart,
} from '@smithonline/core';
import { identify, type Design, type DesignElement } from './design';
import { antennaNetwork } from './antenna';
import { elementName, elementSummary } from './elements';
import { fmtSig } from './format';
import { isElement } from './elementRule';
import { problem } from './antennaWorkflow';

export type Inventory = NonNullable<Design['antennaInventory']>;
export function unit(el: Element) {
  return el.kind === 'L' ? 'nH' : 'pF';
}
export function valueText(el: Element) {
  return el.kind === 'L' || el.kind === 'C'
    ? fmtSig(el.value * (el.kind === 'L' ? 1e9 : 1e12), 12)
    : elementSummary(el);
}
export function partText(el: Element) {
  if (el.kind === 'part')
    return [el.part.manufacturer, el.part.partNumber].filter(Boolean).join(' ');
  return el.kind === 'L' || el.kind === 'C' ? valueText(el) + ' ' + unit(el) : elementSummary(el);
}
export function slotName(el: Element, i: number) {
  return '#' + (i + 1) + ' ' + elementName(el);
}

export function asFitted(
  elements: Design['elements'],
  edits: Record<number, string>,
  models: Record<number, LibraryPart | undefined> = {},
): DesignElement[] {
  return elements.map((el, i) => {
    const part = models[i];
    if (part && (el.kind === 'L' || el.kind === 'C' || el.kind === 'part')) {
      if (!part.data || part.type !== (el.kind === 'part' ? el.part.type : el.kind))
        throw new Error('Select a measured S2P of the same component type.');
      return {
        kind: 'part' as const,
        part,
        orientation: el.orientation,
        id: el.id,
        color: el.color,
        ...(el.fixedForOptimization ? { fixedForOptimization: true } : {}),
        ...(el.note ? { note: el.note } : {}),
      };
    }
    const text = edits[i];
    if (text === undefined || (el.kind !== 'L' && el.kind !== 'C')) return el;
    if (!text.trim() || !(Number(text) > 0 && Number.isFinite(Number(text))))
      throw new Error('Enter the fitted ' + slotName(el, i) + ' in ' + unit(el) + '.');
    const value = Number(text) * (el.kind === 'L' ? 1e-9 : 1e-12);
    if (!(value > 0)) throw new Error('Check the fitted values.');
    return { ...el, value };
  });
}

export function resolveFitted(design: Design, build: AntennaCondition) {
  const nominal = build.fitted ? identify(build.fitted) : design.elements;
  return nominal.map((el, i) => {
    // Never release a fixed schematic position when reopening a saved build.
    const current = design.elements[i];
    if (current?.id === el.id && !!current.fixedForOptimization !== !!el.fixedForOptimization)
      return { ...el, fixedForOptimization: !!current.fixedForOptimization };
    return el;
  });
}

export function compareBoard(
  d: Design,
  build: AntennaCondition,
  network: readonly Element[],
  band: AntennaBand,
) {
  const primary = activeLoads(d.antennas!.conditions)[0]!;
  try {
    const values = compareAntennaBuild(primary, build, network, band, d.z0, d.antennas!.sourceX);
    const prediction = assessAntennas(network, d.z0, {
      conditions: [primary],
      goal: 'vswr',
      bands: [band],
      sourceX: d.antennas!.sourceX ?? 0,
    }).worst;
    return { values, prediction };
  } catch (e) {
    return { error: problem(e) };
  }
}

export function readTolerances(form: HTMLFormElement, parts: readonly Element[]) {
  const fields = new FormData(form);
  return benchTolerances(
    parts.flatMap((_, index) => {
      const units = fields.get('unit-' + index);
      if (!units) return [];
      return [
        {
          index,
          unit: units,
          fitted: Number(fields.get('old-' + index)),
          replacement: Number(fields.get('new-' + index)),
        },
      ];
    }),
    parts,
  );
}

export function benchRequest(
  d: Design,
  build: AntennaCondition,
  parts: Design['elements'],
  fixed: readonly number[],
  inventory: Inventory,
  library: readonly LibraryPart[],
): BenchRequest {
  const study = d.antennas!;
  const keys = inventory.filter
    .toLowerCase()
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  const indices = parts.flatMap((el, i) =>
    !el.fixedForOptimization &&
    !fixed.includes(i) &&
    (el.kind === 'L' || el.kind === 'C' || (el.kind === 'part' && inventory.source === 'library'))
      ? [i]
      : [],
  );
  if (!indices.length)
    throw new Error('No free L or C position. Release a value or use matching S2P models.');
  const allowed = library.filter(
    (p) =>
      !keys.length ||
      keys.some((k) => (p.manufacturer + ' ' + p.partNumber).toLowerCase().includes(k)),
  );
  const network = antennaNetwork({ ...d, elements: parts });
  return {
    build,
    bands: study.bands!,
    network,
    z0: d.z0,
    sourceX: study.sourceX ?? 0,
    goal: study.goal,
    stock:
      inventory.source === 'library'
        ? { kind: 'library', parts: allowed }
        : {
            kind: 'values',
            L: antennaValues(inventory.inductors, 1e-9),
            C: antennaValues(inventory.capacitors, 1e-12),
          },
    marker: d.frequency,
    indices,
  };
}

/** Go from resolved worker models back to nominal values. Never apply package or board effects twice. */
export function nominalSwap(parts: Design['elements'], choice: BenchChoice): DesignElement[] {
  const applied = parts.slice();
  for (const { index, replacement } of choice.changes) {
    const el = parts[index];
    if (!el || el.fixedForOptimization) throw new Error('A fixed position cannot change.');
    if (replacement.kind === 'part') {
      applied[index] = {
        kind: 'part',
        orientation: replacement.orientation,
        part: replacement.part,
        id: el.id,
        color: el.color,
        ...(el.note ? { note: el.note } : {}),
      };
    } else if ((el.kind === 'L' || el.kind === 'C') && replacement.kind === el.kind) {
      applied[index] = { ...el, value: replacement.value };
    } else throw new Error('Component type mismatch.');
  }
  if (!applied.every(isElement)) throw new Error('Check part data before applying.');
  return applied;
}
