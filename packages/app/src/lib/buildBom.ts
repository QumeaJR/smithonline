import {
  bomCsv,
  bomRows,
  hasBoardOrPackages,
  layoutAssumptions,
  type Realization,
} from '@smithonline/core';
import { useDesignStore } from '../store/useDesignStore';
import { track } from './analytics/track';
import type { Design } from './design';
import { designBuild } from './designBuild';
import { elementName } from './elements';
import { exportText } from './export';
import { noteBomExported } from './nextSteps';
import { activeLimits, designStress, stressSettings } from './stress';
import { emitTourEvent } from './tourEvents';

/** The layout assumptions the BOM lists: when a part names a package or the board is in the network. */
function bomLayoutNotes(design: Design, realization: Realization): string[] {
  const elements = realization.ladder.elements;
  // The design's own build: the same notes on any machine (docs/09b).
  const { board, table } = designBuild(design);
  if (!hasBoardOrPackages(elements, board)) return [];
  return layoutAssumptions(elements, table, board, {
    z0: design.z0,
    frequency: design.frequency,
  });
}

/** Build and both CSV entry points share the same rows, including rating flags. */
export function designBomRows(design: Design, realization: Realization) {
  const stress = designStress(design, design.elements, realization);
  return bomRows(
    realization,
    elementName,
    stress ? { elements: stress, limits: activeLimits(stressSettings(design)) } : undefined,
  );
}

export function downloadBuildBom(design: Design, realization: Realization): void {
  const safeName = design.name.replace(/[^\w.-]+/g, '_') || 'design';
  const name = `${safeName}_bom.csv`;
  exportText(
    name,
    bomCsv(designBomRows(design, realization), bomLayoutNotes(design, realization)),
    'text/csv',
  );
  useDesignStore.getState().setMessage(`Exported ${name}`);
  track('export', 'bom');
  emitTourEvent('export-bom');
  noteBomExported();
}
