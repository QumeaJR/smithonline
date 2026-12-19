// @vitest-environment jsdom
import { usePartLibrary } from '../src/store/usePartLibrary';
import { partKey, SYNTHETIC_PARTS, syntheticPart } from '@smithonline/core';
import {
  checkAntennaMeasurements,
  type MeasurementCheckRequest,
  type SavedAntennaCheck,
  complex,
  suggestAntennaSwaps,
  zToGamma,
  type BenchRequest,
} from '@smithonline/core';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BandOptimizer } from '../src/components/BandOptimizer';
import { withBands, addTraces } from '../src/lib/antennaWorkflow';
import { linkAntenna } from '../src/lib/antennaLink';
import { emptyDesign, identify } from '../src/lib/design';
import { designFileText, designFromJsonFile, decodeDesign, encodeDesign } from '../src/lib/share';
import { useDesignStore } from '../src/store/useDesignStore';

const state = useDesignStore.getState;
function design() {
  function scan(name: string, built: boolean, delta: number) {
    return {
      name,
      enabled: true,
      z0: 50,
      built,
      points: [950e6, 1e9, 1050e6].map((frequency) => ({
        frequency,
        gamma: zToGamma(complex(50, 2 * Math.PI * frequency * delta * 1e-9), 50),
      })),
    };
  }
  const prior = {
    ...scan('first.s1p', true, -5),
    fitted: identify([{ kind: 'L', orientation: 'series', value: 7e-9 }]),
  };
  return linkAntenna(
    {
      ...emptyDesign(),
      elements: identify([{ kind: 'L', orientation: 'series', value: 3e-9 }]),
      antennaInventory: { source: 'values', filter: '', inductors: '2 4 6', capacitors: '' },
    },
    {
      conditions: [scan('bare.s1p', false, -2), prior, scan('second.s1p', true, 2)],
      goal: 'vswr',
      bands: [{ start: 950e6, stop: 1050e6 }],
    },
  );
}
const suggest = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: 'Suggest component changes' });
const confirm = () => fireEvent.click(screen.getByLabelText(/I confirm these parts/));
const fitted = () => screen.getByLabelText<HTMLInputElement>('Fitted #1 Series L in nH');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function useBenchWorker() {
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (e: unknown) => void;
      postMessage(data: BenchRequest) {
        queueMicrotask(() => this.onmessage?.({ data: { result: suggestAntennaSwaps(data) } }));
      }
      terminate() {}
    },
  );
}

it('selects the latest measurement and saves its actual parts without changing the circuit until copied', async () => {
  useBenchWorker();
  const d = design();
  state().init(d);
  render(<BandOptimizer />);
  const select = screen.getByLabelText<HTMLSelectElement>('Measured build');
  expect(select.value).toBe('second.s1p');
  expect(screen.getByText('Peak |ΔΓ|')).toBeTruthy();
  expect(suggest().disabled).toBe(true);
  expect(fitted().value).toBe('3');
  fireEvent.change(fitted(), { target: { value: '4' } });
  confirm();
  fireEvent.click(suggest());
  await screen.findByText('Next bench test');
  expect(screen.getByText('4 nH → 2 nH')).toBeTruthy();
  expect(screen.getByText('Low confidence · test only')).toBeTruthy();
  const saved = state().design;
  expect(saved.elements).toEqual(d.elements);
  expect(saved.antennas!.conditions[2]!.fitted).toMatchObject([{ value: 4e-9 }]);
  expect(saved.antennas!.conditions[2]!.points).toEqual(d.antennas!.conditions[2]!.points);
  const parsed = designFromJsonFile(designFileText(saved));
  if (!('value' in parsed)) throw Error(parsed.problem);
  expect(parsed.value.antennas!.conditions[2]!.fitted).toMatchObject([{ value: 4e-9 }]);
  expect(decodeDesign(encodeDesign(saved))?.antennas).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: 'Copy values to schematic' }));
  expect(state().design.elements).toMatchObject([{ value: 2e-9 }]);
  expect(state().design.load).toEqual(d.load);
  expect(state().design.antennas).toEqual(saved.antennas);
  expect(screen.queryByText('Next bench test')).toBeNull();
  expect(fitted().value).toBe('4');
  act(() => state().undo());
  expect(state().design.elements).toEqual(d.elements);
  fireEvent.change(select, { target: { value: 'first.s1p' } });
  expect(fitted().value).toBe('7');
  expect(suggest().disabled).toBe(true);
});

it('keeps held positions out of retuning and refuses partial multiband data', () => {
  const d = design();
  state().init(d);
  render(<BandOptimizer />);
  const initial = state().design;
  fireEvent.click(screen.getByLabelText('Hold #1 Series L'));
  confirm();
  fireEvent.click(suggest());
  expect(screen.getByText(/No free L or C/)).toBeTruthy();
  expect(state().design).toBe(initial);
  cleanup();
  const study = d.antennas!;
  const conditions = study.conditions.map((c) =>
    c.name === 'second.s1p' ? { ...c, points: c.points.slice(0, 2) } : c,
  );
  state().init(
    linkAntenna(d, {
      ...study,
      conditions,
      bands: [
        { start: 950e6, stop: 980e6 },
        { start: 1010e6, stop: 1040e6 },
      ],
    }),
  );
  render(<BandOptimizer />);
  expect(screen.getByText(/Retuning needs one scan/)).toBeTruthy();
  expect(screen.queryByText('Suggest component changes')).toBeNull();
});

it('records a different fitted S2P and requests measured replacements for that component type', async () => {
  const [first, second] = SYNTHETIC_PARTS.map(syntheticPart).filter((p) => p.type === 'L');
  const parts = [first!, second!].map((part) => ({
    key: partKey(part),
    part,
    fileName: part.partNumber,
    added: 1,
  }));
  const saved = usePartLibrary.getState().parts;
  usePartLibrary.setState({ parts });
  const requests: BenchRequest[] = [];
  vi.stubGlobal(
    'Worker',
    class {
      postMessage(data: BenchRequest) {
        requests.push(data);
      }
      terminate() {}
    },
  );
  try {
    state().init(design());
    render(<BandOptimizer />);
    confirm();
    fireEvent.change(screen.getByLabelText('Fitted model for #1 Series L'), {
      target: { value: partKey(second!) },
    });
    expect(suggest().disabled).toBe(true);
    confirm();
    fireEvent.click(suggest());
    expect(requests[0]?.stock.kind).toBe('library');
    expect(requests[0]?.network[0]).toMatchObject({
      kind: 'part',
      part: { partNumber: second!.partNumber },
    });
    const file = designFromJsonFile(designFileText(state().design));
    if (!('value' in file)) throw Error(file.problem);
    const el = file.value.antennas!.conditions[2]!.fitted![0]!;
    expect(el.kind === 'part' && el.part.data).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel search' }));
    expect(screen.queryByText('Next bench test')).toBeNull();
  } finally {
    cleanup();
    usePartLibrary.setState({ parts: saved });
  }
});

it('shows a keep recommendation for ties, saves limits per build and supports clearing them', async () => {
  useBenchWorker();
  const d = design();
  state().init(d);
  render(<BandOptimizer />);
  const old = () => screen.getByLabelText<HTMLInputElement>('Fitted tolerance #1 Series L');
  const next = () => screen.getByLabelText<HTMLInputElement>('New tolerance #1 Series L');
  fireEvent.change(fitted(), { target: { value: '4' } });
  fireEvent.change(old(), { target: { value: '1' } });
  fireEvent.change(next(), { target: { value: '1' } });
  confirm();
  fireEvent.click(suggest());
  await screen.findByText(/Keep the fitted parts/);
  expect(screen.getByText('7 of 9 cases improve')).toBeTruthy();
  expect(screen.getByText('2 unchanged · 0 worse')).toBeTruthy();
  const saved = state().design;
  expect(saved.elements).toEqual(d.elements);
  expect(decodeDesign(encodeDesign(saved))?.antennas).toBeUndefined();
  const parsed = designFromJsonFile(designFileText(saved));
  if (!('value' in parsed)) throw Error(parsed.problem);
  expect(parsed.value.antennas!.conditions[1]!.tolerances).toBeUndefined();
  expect(parsed.value.antennas!.conditions[2]!.tolerances).toEqual([
    { index: 0, unit: 'nH', fitted: 1, replacement: 1 },
  ]);
  cleanup();
  state().init(parsed.value);
  render(<BandOptimizer />);
  expect(old().value).toBe('1');
  expect(next().value).toBe('1');
  fireEvent.change(old(), { target: { value: '' } });
  fireEvent.change(next(), { target: { value: '' } });
  confirm();
  fireEvent.click(suggest());
  await screen.findByText('Next bench test');
  expect(screen.queryByText(/cases improve/)).toBeNull();
  expect(state().design.antennas!.conditions[2]!.tolerances).toEqual([]);
});

it('rejects invalid percentages before saving and refuses malformed project limits', () => {
  const d = design();
  state().init(d);
  render(<BandOptimizer />);
  const initial = state().design;
  fireEvent.change(screen.getByLabelText('Tolerance unit #1 Series L'), { target: { value: '%' } });
  fireEvent.change(screen.getByLabelText('Fitted tolerance #1 Series L'), {
    target: { value: '100' },
  });
  confirm();
  fireEvent.click(suggest());
  expect(screen.getByText(/percentages below 100/)).toBeTruthy();
  expect(state().design).toBe(initial);
  const study = d.antennas!;
  const bad = {
    ...d,
    antennas: {
      ...study,
      conditions: study.conditions.map((c, i) =>
        i === 1
          ? { ...c, tolerances: [{ index: 0, unit: 'pF' as const, fitted: 1, replacement: 0 }] }
          : c,
      ),
    },
  };
  expect('value' in designFromJsonFile(designFileText(bad))).toBe(false);
});

function measurementWorker() {
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (e: unknown) => void;
      postMessage(data: MeasurementCheckRequest) {
        const result = checkAntennaMeasurements(data);
        queueMicrotask(() => this.onmessage?.({ data: { result } }));
      }
      terminate() {}
    },
  );
}
const checkButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: 'Check measurements' });

it('checks held parts without a swap search, updates the verdict and discards stale comparisons', async () => {
  measurementWorker();
  const d = design();
  state().init(d);
  render(<BandOptimizer />);
  expect(checkButton().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Hold #1 Series L'));
  fireEvent.change(screen.getByLabelText('Fitted tolerance #1 Series L'), {
    target: { value: '0.2' },
  });
  confirm();
  fireEvent.click(checkButton());
  const limit = await screen.findByLabelText<HTMLInputElement>('Allowed peak |ΔΓ|');
  expect(limit.value).toBe('');
  const reference = screen.getByLabelText<HTMLSelectElement>('Reference measurement');
  expect(reference.value).toBe('first.s1p');
  expect(state().design.elements).toEqual(d.elements);
  expect(state().design.antennas!.conditions[2]!.tolerances).toMatchObject([
    { index: 0, fitted: 0.2, replacement: 0 },
  ]);
  fireEvent.change(limit, { target: { value: '0.001' } });
  expect(screen.getByText(/No tested case meets/)).toBeTruthy();
  fireEvent.change(limit, { target: { value: '2' } });
  expect(screen.getByText(/Nominal parts meet/)).toBeTruthy();
  fireEvent.change(limit, { target: { value: '2.1' } });
  expect(screen.getByText(/difference from 0 to 2/)).toBeTruthy();
  fireEvent.change(reference, { target: { value: 'bare.s1p' } });
  const cursor = await screen.findByLabelText<HTMLInputElement>('Inspect S11 error');
  expect(screen.getByText(/The bare scan/)).toBeTruthy();
  const previous = cursor.value;
  fireEvent.keyDown(cursor, { key: 'ArrowLeft' });
  expect(cursor.value).not.toBe(previous);
  fireEvent.click(screen.getByRole('button', { name: 'Go to peak' }));
  expect(cursor.value).toBe(previous);
  fireEvent.change(fitted(), { target: { value: '6' } });
  expect(screen.queryByLabelText('Inspect S11 error')).toBeNull();
  expect(checkButton().disabled).toBe(true);
});

it('allows comparison of a partial measurement but never claims complete coverage', async () => {
  measurementWorker();
  const d = design();
  const study = d.antennas!;
  state().init(
    linkAntenna(d, {
      ...study,
      conditions: study.conditions.map((c) =>
        c.name === 'second.s1p' ? { ...c, points: c.points.slice(0, 2) } : c,
      ),
      bands: [
        { start: 950e6, stop: 980e6 },
        { start: 1010e6, stop: 1040e6 },
      ],
    }),
  );
  render(<BandOptimizer />);
  confirm();
  fireEvent.click(checkButton());
  await screen.findByText(/Partial comparison · 1 of 2/);
  expect(screen.queryByText('Suggest component changes')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close check' }));
  expect(screen.queryByLabelText('Inspect S11 error')).toBeNull();
});

it('compares actual sweeps before confirmation, independent of any fitted values', () => {
  const d = design();
  const study = d.antennas!;
  const other = { ...study.conditions[2]!, name: 'third.s1p' };
  const conditions = [...study.conditions, other];
  state().init(linkAntenna(d, { ...study, conditions }));
  render(<BandOptimizer />);
  expect(checkButton().disabled).toBe(true);
  const reference = screen.getByLabelText<HTMLSelectElement>('Compare with');
  expect(reference.value).toBe('second.s1p');
  expect(screen.getByText('Measured peak VSWR')).toBeTruthy();
  expect(screen.getByText('0.000')).toBeTruthy();
  fireEvent.change(reference, { target: { value: 'first.s1p' } });
  expect(screen.getByText(/Lower peak/)).toBeTruthy();
  fireEvent.change(fitted(), { target: { value: '100' } });
  expect(screen.getByText(/Lower peak/)).toBeTruthy();
  expect(state().design.antennas!.conditions).toEqual(conditions);
});

function pairedDesign() {
  const d = design();
  const study = d.antennas!;
  const conditions = study.conditions.map((c) =>
    c.built
      ? {
          ...c,
          fitted: identify([{ kind: 'L', orientation: 'series', value: 7e-9 }]),
          tolerances: [{ index: 0, unit: 'nH' as const, fitted: 0.5, replacement: 0 }],
        }
      : c,
  );
  return linkAntenna(d, { ...study, conditions });
}

it('links explicitly, keeps the limit on recompute and separates choices by measurement', async () => {
  measurementWorker();
  state().init(pairedDesign());
  render(<BandOptimizer />);
  confirm();
  fireEvent.click(checkButton());
  const saved = state().design;
  await screen.findByText(/9 cases/);
  const limit = () => screen.getByLabelText<HTMLInputElement>('Allowed peak |ΔΓ|');
  fireEvent.change(limit(), { target: { value: '0.005' } });
  const same = () => screen.getByLabelText<HTMLInputElement>('Same part #1 Series L');
  expect(same().checked).toBe(false);
  fireEvent.click(same());
  await screen.findByText(/3 cases/);
  expect(limit().value).toBe('0.005');
  expect(same().checked).toBe(true);
  const reference = screen.getByLabelText<HTMLSelectElement>('Reference measurement');
  fireEvent.change(reference, { target: { value: 'bare.s1p' } });
  await screen.findByText(/3 cases/);
  expect(screen.queryByLabelText('Same part #1 Series L')).toBeNull();
  expect(screen.queryByText('Measured peak VSWR')).toBeNull();
  fireEvent.change(reference, { target: { value: 'first.s1p' } });
  await screen.findByText(/3 cases/);
  expect(same().checked).toBe(true);
  fireEvent.click(same());
  await screen.findByText(/9 cases/);
  expect(state().design).toBe(saved);
});

it('explains conflicting part tolerances instead of allowing a silent override', async () => {
  measurementWorker();
  const d = design();
  const study = d.antennas!;
  const conditions = study.conditions.map((c, i) =>
    c.built
      ? {
          ...c,
          fitted: identify([{ kind: 'L', orientation: 'series', value: 7e-9 }]),
          tolerances: [{ index: 0, unit: '%' as const, fitted: i === 1 ? 2 : 5, replacement: 0 }],
        }
      : c,
  );
  state().init(linkAntenna(d, { ...study, conditions }));
  render(<BandOptimizer />);
  confirm();
  fireEvent.click(checkButton());
  await screen.findByText(/9 cases/);
  expect(screen.getByText(/Fitted tolerances differ/)).toBeTruthy();
  expect(screen.queryByLabelText('Same part #1 Series L')).toBeNull();
});

const pair = { reference: 'first.s1p', build: 'second.s1p', sharedIndices: [0], limit: 0 };
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const limitInput = () => screen.getByLabelText<HTMLInputElement>('Allowed peak |ΔΓ|');
const samePart = () => screen.getByLabelText<HTMLInputElement>('Same part #1 Series L');

it('saves a directional check, restores zero from JSON and supports updates, removal and undo', async () => {
  measurementWorker();
  state().init(pairedDesign());
  render(<BandOptimizer />);
  confirm();
  fireEvent.click(checkButton());
  await screen.findByText(/9 cases/);
  fireEvent.click(samePart());
  await screen.findByText(/3 cases/);
  fireEvent.change(limitInput(), { target: { value: '-0.1' } });
  expect(button('Save check').disabled).toBe(true);
  fireEvent.change(limitInput(), { target: { value: '0' } });
  fireEvent.click(button('Save check'));
  expect(screen.getByText('Check saved')).toBeTruthy();
  expect(samePart().checked).toBe(true);
  const saved = state().design;
  expect(saved.antennas?.checks).toEqual([pair]);
  expect(decodeDesign(encodeDesign(saved))?.antennas).toBeUndefined();
  const parsed = designFromJsonFile(designFileText(saved));
  if (!('value' in parsed)) throw Error(parsed.problem);
  expect(parsed.value.antennas?.checks).toEqual([pair]);
  cleanup();
  state().init(parsed.value);
  render(<BandOptimizer />);
  expect(screen.queryByLabelText('Inspect S11 error')).toBeNull();
  fireEvent.change(screen.getByLabelText('Measured build'), { target: { value: 'first.s1p' } });
  fireEvent.click(button('Open saved check'));
  await screen.findByText(/3 cases/);
  expect(samePart().checked).toBe(true);
  expect(limitInput().value).toBe('0');
  expect(screen.getByLabelText<HTMLSelectElement>('Measured build').value).toBe(pair.build);
  expect(screen.getByLabelText<HTMLSelectElement>('Reference measurement').value).toBe(
    pair.reference,
  );
  fireEvent.change(limitInput(), { target: { value: '0.02' } });
  fireEvent.click(button('Update check'));
  expect(state().design.antennas?.checks).toEqual([{ ...pair, limit: 0.02 }]);
  act(() => state().undo());
  expect(limitInput().value).toBe('0');
  fireEvent.click(button('Remove saved check'));
  await screen.findByText(/9 cases/);
  expect(samePart().checked).toBe(false);
  expect(limitInput().value).toBe('');
  expect(screen.queryByText('Open saved check')).toBeNull();
  act(() => state().undo());
  await screen.findByText(/3 cases/);
  expect(samePart().checked).toBe(true);
});

it('keeps independent settings by direction and drops links made invalid by fitted edits', async () => {
  measurementWorker();
  const d = pairedDesign();
  const reverse = { reference: pair.build, build: pair.reference, sharedIndices: [] };
  state().init({ ...d, antennas: { ...d.antennas!, checks: [pair, reverse] } });
  render(<BandOptimizer />);
  const open = screen.getByLabelText('Open saved check');
  fireEvent.change(open, { target: { value: '1' } });
  await screen.findByText(/9 cases/);
  expect(samePart().checked).toBe(false);
  expect(limitInput().value).toBe('');
  fireEvent.change(open, { target: { value: '0' } });
  await screen.findByText(/3 cases/);
  expect(samePart().checked).toBe(true);
  fireEvent.change(fitted(), { target: { value: '6' } });
  confirm();
  fireEvent.click(checkButton());
  await screen.findByText(/9 cases/);
  expect(screen.queryByLabelText('Same part #1 Series L')).toBeNull();
  expect(state().design.antennas?.checks).toEqual([reverse]);
});

it('retains checks across band edits and disabling but never reuses a deleted filename', () => {
  const d = pairedDesign();
  const study = d.antennas!;
  const conditions = study.conditions.map((c) =>
    c.name === pair.reference ? { ...c, enabled: false } : c,
  );
  const bands = [{ start: 960e6, stop: 1030e6 }];
  const disabled = withBands({ ...study, conditions, checks: [pair] }, bands);
  expect(disabled.checks).toEqual([pair]);
  state().init(linkAntenna(d, disabled));
  render(<BandOptimizer />);
  expect(button('Open saved check').disabled).toBe(true);
  const removed = withBands(
    { ...disabled, conditions: conditions.filter((c) => c.enabled) },
    bands,
  );
  expect(addTraces(removed, [study.conditions[1]!], true).checks).toBeUndefined();
});

it('refuses malformed, ambiguous or impossible saved checks and never reads a stored verdict', () => {
  const d = pairedDesign();
  const parse = (checks: unknown) =>
    designFromJsonFile(
      designFileText({ ...d, antennas: { ...d.antennas!, checks: checks as SavedAntennaCheck[] } }),
    );
  for (const bad of [
    null,
    {},
    [null],
    [pair, pair],
    [{ ...pair, build: pair.reference }],
    [{ ...pair, reference: 'missing' }],
    [{ ...pair, build: 'bare.s1p' }],
    [{ ...pair, reference: 'bare.s1p' }],
    [{ ...pair, limit: 2.1 }],
    [{ ...pair, limit: null }],
    [{ ...pair, limit: '0' }],
    [{ ...pair, sharedIndices: ['0'] }],
    [{ ...pair, sharedIndices: [0, 0] }],
    [{ ...pair, sharedIndices: [1] }],
    [{ ...pair, sharedIndices: null }],
  ])
    expect('value' in parse(bad)).toBe(false);
  const parsed = parse([{ ...pair, passed: true }]);
  if (!('value' in parsed)) throw Error(parsed.problem);
  expect(parsed.value.antennas?.checks).toEqual([pair]);
});

it('keeps the swap suggestion available when saving a bare-reference comparison', async () => {
  useBenchWorker();
  state().init(design());
  render(<BandOptimizer />);
  fireEvent.change(fitted(), { target: { value: '4' } });
  confirm();
  fireEvent.click(suggest());
  await screen.findByText('Next bench test');
  measurementWorker();
  fireEvent.click(checkButton());
  fireEvent.change(screen.getByLabelText('Reference measurement'), {
    target: { value: 'bare.s1p' },
  });
  await screen.findByLabelText('Inspect S11 error');
  fireEvent.click(button('Save check'));
  expect(state().design.antennas?.checks).toEqual([
    { reference: 'bare.s1p', build: pair.build, sharedIndices: [] },
  ]);
  expect(screen.getByText('Check saved')).toBeTruthy();
  fireEvent.click(button('Close check'));
  expect(screen.getByText('4 nH → 2 nH')).toBeTruthy();
  fireEvent.click(button('Copy values to schematic'));
  expect(state().design.elements).toMatchObject([{ value: 2e-9 }]);
  expect(screen.queryByText('Next bench test')).toBeNull();
});

const historyTab = () => screen.getByRole('tab', { name: 'Tuning history' });
const historyPanel = () => within(screen.getByRole('region', { name: 'Tuning history' }));

it('shows real sweeps before confirmation, keeps drafts and opens the requested build', () => {
  state().init(design());
  const original = state().design;
  render(<BandOptimizer />);
  fireEvent.change(fitted(), { target: { value: '5' } });
  fireEvent.click(historyTab());
  const pane = historyPanel();
  expect(pane.getByRole('img').querySelectorAll('polyline')).toHaveLength(2);
  expect(pane.getByText('Fitted parts not recorded')).toBeTruthy();
  expect(pane.queryByText(/5 nH/)).toBeNull();
  expect(pane.queryByText(/bare.s1p/)).toBeNull();
  const input = pane.getByLabelText<HTMLInputElement>('Inspect measured S11');
  expect(input.value).toBe('1050000000');
  fireEvent.keyDown(input, { key: 'ArrowLeft' });
  expect(Number(input.value)).toBeLessThan(1050e6);
  expect(pane.getByText(/Interpolated complex/)).toBeTruthy();
  fireEvent.click(button('Show peak of build 01 in band 1'));
  expect(input.value).toBe('1050000000');
  fireEvent.click(button('Record parts for second.s1p'));
  expect(fitted().value).toBe('5');
  fireEvent.click(historyTab());
  fireEvent.click(button('Inspect first.s1p'));
  expect(fitted().value).toBe('7');
  expect(state().design).toBe(original);
});

it('uses a fixed baseline for parts and unrounded VSWR changes, with per-band coverage', () => {
  const d = pairedDesign();
  const study = d.antennas!;
  const [load, first, second] = study.conditions;
  const middle = {
    ...second!,
    points: second!.points.slice(0, 2),
    fitted: identify([{ kind: 'L', orientation: 'series', value: 4e-9 }]),
  };
  const last = {
    ...second!,
    name: 'third.s1p',
    points: second!.points.map((p) => ({ ...p, gamma: complex(0) })),
    fitted: identify([{ kind: 'L', orientation: 'series', value: 2e-9 }]),
  };
  const conditions = [load!, first!, middle, last];
  state().init(
    linkAntenna(d, {
      ...study,
      conditions,
      bands: [
        { start: 950e6, stop: 980e6 },
        { start: 1010e6, stop: 1040e6 },
      ],
    }),
  );
  render(<BandOptimizer />);
  fireEvent.click(historyTab());
  const pane = historyPanel();
  const third = within(pane.getByRole('article', { name: 'Build 03' }));
  expect(third.getByText('4 nH → 2 nH')).toBeTruthy();
  expect(pane.getByText('No complete passive sweep')).toBeTruthy();
  expect(pane.getByText('-∞ dB')).toBeTruthy();
  expect(pane.getByText(/Plot stops/)).toBeTruthy();
  expect(pane.getByRole('img').innerHTML).not.toMatch(/NaN|Infinity/);
  fireEvent.click(button('Show peak of build 03 in band 2'));
  expect(pane.getByLabelText<HTMLSelectElement>('History band').value).toBe('1');
  expect(pane.getByLabelText<HTMLInputElement>('Inspect measured S11').value).toBe('1010000000');
  expect(pane.getByRole('img').querySelectorAll('polyline')).toHaveLength(2);
  expect(third.getByText('·')).toBeTruthy();
  fireEvent.change(pane.getByLabelText('History baseline'), { target: { value: 'first.s1p' } });
  expect(third.getByText('7 nH → 2 nH')).toBeTruthy();
  expect(third.queryByText('·')).toBeNull();
  const x = 2 * Math.PI * 1040e6 * 5e-9;
  const g = x / Math.hypot(100, x);
  expect(third.getByText((1 - (1 + g) / (1 - g)).toFixed(3))).toBeTruthy();
  expect(state().design.antennas!.conditions).toEqual(conditions);
});
