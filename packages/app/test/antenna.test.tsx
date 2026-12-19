// @vitest-environment jsdom
import {
  antennaCost,
  searchAntennaStock,
  antennaGrid,
  assessAntennas,
  optimizeBand,
  type OptimizeResult,
} from '@smithonline/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { addTraces, compareBands } from '../src/lib/antennaWorkflow';
import { readRawAntenna } from '@smithonline/core';
import { AntennaImport } from '../src/components/AntennaImport';
import { openImportText, useImported } from '../src/lib/importDialog';
import { BandOptimizer } from '../src/components/BandOptimizer';
import { antennaDemo, pcbLadder } from '../src/lib/antenna';
import { linkAntenna } from '../src/lib/antennaLink';
import { emptyDesign, identify } from '../src/lib/design';
import { startOptimizer } from '../src/lib/optimizer';
import { effectiveElements } from '../src/lib/realize';
import { designFileText, designFromJsonFile, decodeDesign, encodeDesign } from '../src/lib/share';
import { useDesignStore } from '../src/store/useDesignStore';
import type { OptimizeRequest } from '../src/workers/optimize.worker';

vi.mock('../src/lib/optimizer', () => ({
  startOptimizer: vi.fn(({ ladder, frequencies, options, antennas, stock }: OptimizeRequest) => ({
    result: Promise.resolve(
      stock
        ? searchAntennaStock(ladder, antennas!, stock, options!.indices!)
        : optimizeBand(ladder, frequencies, {
            ...options,
            restarts: 0,
            iterations: 50,
            cost: antennaCost(antennaGrid(antennas!), ladder.z0, antennas!.goal, antennas!.sourceX),
          }),
    ),
    cancel: () => undefined,
  })),
}));
const state = useDesignStore.getState;
const demo = () => antennaDemo(emptyDesign());
const button = (name: string) => screen.getByRole('button', { name });
const choose = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
function prepare() {
  fireEvent.click(button('Next · Network'));
  fireEvent.click(button('Next · Optimize'));
  choose('Stock source', 'continuous');
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each(['vswr', 'power'] as const)(
  'keeps the exact middle part, inherited Q and original load through %s, undo and redo',
  async (goal) => {
    const d = emptyDesign();
    state().init({ ...d, losses: { ...d.losses, enabled: true, inductorQ: 45, capacitorQ: 120 } });
    render(<BandOptimizer />);
    fireEvent.click(screen.getByRole('tab', { name: 'Antenna matching' }));
    fireEvent.click(button('Try three conditions'));
    prepare();
    choose('Antenna objective', goal);
    const initial = state().design;
    const study = initial.antennas!;
    const baseline = assessAntennas(effectiveElements(initial), 50, study);
    fireEvent.click(button('Optimize match'));
    const request = vi.mocked(startOptimizer).mock.calls[0]![0];
    expect(request.options?.indices).toEqual([0, 2]);
    expect(request.ladder.elements[1]).toMatchObject({ q: 120 });
    expect(request.antennas?.goal).toBe(goal);
    expect(request.antennas?.conditions).toHaveLength(3);
    await screen.findByText('Build network');
    expect(state().design).toBe(initial);
    fireEvent.click(button('Build network'));
    const after = state().design;
    expect(assessAntennas(effectiveElements(after), 50, study).cost).toBeLessThan(baseline.cost);
    expect(after.load).toEqual(initial.load);
    expect(after.sweep).toEqual(initial.sweep);
    expect(after.elements[1]).toBe(initial.elements[1]);
    expect(after.elements[0]).not.toHaveProperty('q');
    expect(after.elements[0]).not.toEqual(initial.elements[0]);
    expect(after.elements[2]).not.toEqual(initial.elements[2]);
    fireEvent.click(button('Undo'));
    expect(state().design).toEqual(initial);
    fireEvent.click(button('Redo'));
    expect(state().design).toEqual(after);
  },
);

it('tracks only enabled loads, keeps one primary and disables searches without variables', () => {
  state().init(demo());
  const overlay = vi.fn();
  render(<BandOptimizer onOverlay={overlay} />);
  fireEvent.click(button('Next · Network'));
  fireEvent.click(button('Back'));
  fireEvent.click(screen.getByLabelText('Include Hand loaded'));
  expect(overlay.mock.lastCall![0].traces.map((t: { name: string }) => t.name)).toEqual([
    'Bare board',
    'Enclosure',
  ]);
  fireEvent.click(screen.getByLabelText('Include Bare board'));
  expect((screen.getByLabelText('Include Enclosure') as HTMLInputElement).disabled).toBe(true);
  expect(state().design.sweep.loadsName).toBe('Enclosure');
  prepare();
  fireEvent.click(screen.getByText(/Fix values/));
  fireEvent.click(button('Fix all'));
  const run = button('Optimize match') as HTMLButtonElement;
  expect(run.disabled).toBe(true);
  fireEvent.click(button('Release all'));
  expect(run.disabled).toBe(false);
});

it.each(['unchanged', 'stale', 'cancelled'] as const)(
  'does not overwrite the ladder for an %s response',
  async (mode) => {
    const d = demo();
    state().init(d);
    const cancel = vi.fn();
    let resolve!: (raw: OptimizeResult) => void;
    vi.mocked(startOptimizer).mockReturnValueOnce({
      cancel,
      result: new Promise((r) => {
        resolve = r;
      }),
    });
    render(<BandOptimizer />);
    prepare();
    fireEvent.click(button('Optimize match'));
    if (mode === 'stale')
      act(() => state().step('Edit', (d) => ({ ...d, z0: 75 }), { undo: true }));
    if (mode === 'cancelled') fireEvent.click(button('Stop'));
    const before = state().design;
    const raw = optimizeBand(d, [950e6, 1050e6], { indices: [] });
    // A misleading worker score must never bypass verification of the actual values.
    await act(async () => resolve({ ...raw, before: 1, after: 0 }));
    expect(state().design).toBe(before);
    if (mode === 'cancelled') expect(cancel).toHaveBeenCalled();
    if (mode === 'unchanged') expect(screen.getByText(/No improvement/)).toBeTruthy();
    if (mode === 'stale') expect(screen.getByText(/design changed/)).toBeTruthy();
  },
);

it('round-trips all measurements, sub-band and toggles in files but omits them from compact links', () => {
  const d = demo();
  const study = {
    goal: 'power' as const,
    band: { start: 960123456.789, stop: 1.04e9 },
    conditions: d.antennas!.conditions.map((c, i) => ({ ...c, enabled: i !== 1 })),
  };
  const design = { ...d, antennas: study };
  const read = designFromJsonFile(designFileText(design));
  if (!('value' in read)) throw Error(read.problem);
  expect(read.value.antennas).toEqual(study);
  const shared = decodeDesign(encodeDesign(design));
  expect(shared?.elements[1]).toEqual(d.elements[1]);
  expect(shared?.antennas).toBeUndefined();
  const broken = {
    ...study,
    conditions: study.conditions.map((c, i) => (i === 1 ? { ...c, z0: -50 } : c)),
  };
  expect(designFromJsonFile(designFileText({ ...d, antennas: broken }))).toHaveProperty('problem');
});

const sweep = '# MHz S RI R 50\n2000 1.1 0\n2400 -.3 .1\n2450 -.5 .2\n2483.5 -.3 0\n3000 1.11 0';
it('routes user S1P files to the wizard without changing the row import lesson', () => {
  const name = 'antenna-2g4-synthetic.s1p';
  try {
    openImportText(name, sweep, 'lesson');
    expect(useImported.getState().imported?.file).not.toHaveProperty('onePortText');
    openImportText(name, sweep);
    expect(useImported.getState().imported?.file).toMatchObject({ onePortText: sweep });
  } finally {
    useImported.setState({ imported: null });
  }
});

it('opens the full S1P, proposes Wi-Fi, previews stock and compares a build without a second ladder', async () => {
  state().init(emptyDesign());
  const onAntenna = vi.fn();
  const imported = render(
    <AntennaImport
      name="bare.S1P"
      text={sweep}
      onAntenna={onAntenna}
      onOther={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(button('Next · Network'));
  expect(onAntenna).toHaveBeenCalledWith('circuit');
  expect(state().design.sweep).toMatchObject({ start: 2e9, stop: 3e9, points: 5 });
  expect(state().design.frequency).toBe(2441.75e6);
  imported.unmount();
  render(<BandOptimizer initialStep="circuit" />);
  choose('Chip package', '0402');
  choose('Source resistance in ohms', '45');
  choose('Source reactance in ohms', '12');
  fireEvent.click(button('Next · Optimize'));
  expect(state().design.target).toEqual({ re: 45, im: -12 });
  expect(state().design.elements).toMatchObject([
    { orientation: 'shunt', kind: 'C', package: '0402' },
    { orientation: 'series', kind: 'L', package: '0402' },
  ]);
  fireEvent.click(screen.getByText('Edit available values'));
  choose('Stock L in nH', '1 2');
  choose('Stock C in pF', '1 2 3');
  const old = state().design;
  fireEvent.click(button('Optimize match'));
  await screen.findByText(/Best of 6 combinations/);
  expect(state().design).toBe(old);
  fireEvent.click(button('Build network'));
  expect(state().design.elements).not.toEqual(old.elements);
  fireEvent.change(screen.getByLabelText('Measured build S1P'), {
    target: { files: [{ name: 'result.s1p', size: 120, text: async () => sweep }] },
  });
  await screen.findByLabelText('Include result.s1p');
  const measured = () => screen.getByText(/Build · result/).closest('tr')!.textContent;
  const raw = measured();
  expect(state().design.load).toEqual(old.load);
  expect(state().design.sweep.loadsName).toBe('bare.S1P');
  const file = designFromJsonFile(designFileText(state().design));
  if (!('value' in file)) throw Error(file.problem);
  expect(file.value.antennas?.conditions[1]?.built).toBe(true);
  expect(file.value.antennas?.conditions[1]?.points).toHaveLength(5);
  act(() =>
    state().step('Edit network', (d) => ({ ...d, elements: old.elements }), { undo: true }),
  );
  expect(measured()).toBe(raw);
  expect(file.value.antennaInventory).toMatchObject({ inductors: '1 2', capacitors: '1 2 3' });
  expect(decodeDesign(encodeDesign(state().design))?.antennaInventory).toBeUndefined();
  fireEvent.click(button('Reoptimize'));
  expect(screen.getByLabelText<HTMLInputElement>('Stock L in nH').value).toBe('1 2');
  expect(screen.getByLabelText<HTMLInputElement>('Stock C in pF').value).toBe('1 2 3');
});
it('shows two separate in-band overlays and scores both sides of a skipped invalid span', async () => {
  const raw =
    '# MHz S RI R 50\n800 .8 0\n850 .4 0\n860 .2 0\n870 .4 0\n950 1.01 0\n1000 .4 0\n1020 .2 0\n1050 .4 0\n1100 .9 0';
  state().init(emptyDesign());
  const imported = render(
    <AntennaImport
      name="dual.s1p"
      text={raw}
      onAntenna={vi.fn()}
      onOther={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(button('Next · Network'));
  imported.unmount();
  const overlay = vi.fn();
  render(<BandOptimizer onOverlay={overlay} />);
  expect(overlay.mock.lastCall![0].traces).toHaveLength(2);
  fireEvent.click(button('Next · Optimize'));
  choose('Stock L in nH', '2');
  choose('Stock C in pF', '1 2');
  fireEvent.click(button('Optimize match'));
  await screen.findByText('Build network');
  expect(vi.mocked(startOptimizer).mock.calls[0]![0].antennas?.bands).toHaveLength(2);
  const before = state().design;
  choose('Inspect band', '1');
  expect(state().design).toBe(before);
  expect(button('Build network')).toBeTruthy();
  fireEvent.click(button('Build network'));
  choose('Inspect band', '1');
  expect(state().design.frequency).toBe(1025e6);
  expect(state().design.sweep.points).toBe(9);
  const build = readRawAntenna('upper.s1p', '# MHz S RI R 50\n1000 .1 .1\n1050 .2 .1');
  const study = state().design.antennas!;
  expect(() => addTraces(study, [build], false)).toThrow();
  const both = addTraces(study, [build], true);
  const reports = compareBands(state().design, both);
  expect(reports[0]?.omitted).toEqual(['upper.s1p']);
  expect(reports[1]?.traces.at(-1)?.built).toBe(true);
});
it('commits edits through the numbered steps and guards the exact BOM against rounding', () => {
  state().init(demo());
  render(<BandOptimizer />);
  const start = screen.getByLabelText<HTMLInputElement>('Band 1 start in MHz');
  fireEvent.change(start, { target: { value: '974' } });
  fireEvent.blur(start);
  fireEvent.click(screen.getByRole('button', { name: /2 Network/ }));
  expect(state().design.antennas?.bands?.[0]?.start).toBe(974e6);
  choose('Source resistance in ohms', '75');
  fireEvent.click(screen.getByRole('button', { name: /3 Optimize/ }));
  expect(state().design.z0).toBe(75);
  act(() => state().setRealize({ enabled: true }));
  expect(screen.queryByRole('button', { name: 'Optimize match' })).toBeNull();
  fireEvent.click(button('Turn off Realize'));
  expect(button('Optimize match')).toBeTruthy();
});

it('constructs the opposite L orientation, pi and tee from the radio side', () => {
  const d = emptyDesign();
  for (const [name, expected] of [
    ['CL', 'series,shunt'],
    ['pi', 'shunt,series,shunt'],
    ['tee', 'series,shunt,series'],
  ] as const) {
    const pcb = pcbLadder(d, 2.4e9, name, '0402');
    expect(pcb.elements.map((e) => ('orientation' in e ? e.orientation : '')).join(',')).toEqual(
      expected,
    );
    expect(pcbLadder(pcb, 2.4e9, 'LC', 'ideal')).toBe(pcb);
  }
});

it('previews a limiting stock case, builds nominal values and retains the limits in the project only', async () => {
  const d = linkAntenna(
    {
      ...emptyDesign(),
      elements: identify([{ kind: 'L', orientation: 'series', value: 10e-9 }]),
    },
    {
      conditions: [readRawAntenna('matched.s1p', '# MHz S RI R 50\n900 0 0\n1100 0 0')],
      bands: [
        { start: 900e6, stop: 950e6 },
        { start: 1050e6, stop: 1100e6 },
      ],
      goal: 'vswr',
      sourceX: -20 * Math.PI,
    },
  );
  state().init(d);
  const overlay = vi.fn();
  render(<BandOptimizer onOverlay={overlay} />);
  fireEvent.click(button('Reoptimize'));
  choose('Stock L in nH', '9.6 10');
  fireEvent.click(screen.getByLabelText('Optimize for tolerances'));
  fireEvent.click(button('Optimize match'));
  expect(screen.getByText(/Enter a tolerance for at least one part/)).toBeTruthy();
  const tolerance = 'Stock tolerance #1 Series L';
  choose('Stock tolerance unit #1 Series L', '%');
  choose(tolerance, '100');
  fireEvent.click(button('Optimize match'));
  expect(screen.getByText(/Check the tolerance for/)).toBeTruthy();
  expect(startOptimizer).not.toHaveBeenCalled();
  choose(tolerance, '20');
  const before = state().design;
  fireEvent.click(button('Optimize match'));
  const report = await screen.findByLabelText('Tolerance comparison');
  expect(report.textContent).toMatch(/Lower worst-case VSWR/);
  expect(report.textContent).toContain('3 cases per network');
  expect(report.textContent).toContain('7.68 nH');
  expect(report.textContent).toContain('11.52 nH');
  const nominal = overlay.mock.lastCall![0].traces;
  choose('Tolerance preview', '0');
  const lower = overlay.mock.lastCall![0].traces;
  expect(lower).not.toEqual(nominal);
  choose('Tolerance preview', '1');
  expect(overlay.mock.lastCall![0].traces).not.toEqual(lower);
  expect(state().design).toBe(before);
  fireEvent.click(button('Build network'));
  const built = state().design;
  expect(built.elements[0]).toMatchObject({ value: 9.6e-9 });
  const file = designFromJsonFile(designFileText(built));
  if (!('value' in file)) throw Error(file.problem);
  expect(file.value.antennaInventory?.spreads).toEqual([
    { id: built.elements[0]!.id, kind: 'L', unit: '%', limit: 20 },
  ]);
  expect(decodeDesign(encodeDesign(built))?.antennaInventory).toBeUndefined();
  fireEvent.click(button('Reoptimize'));
  expect(screen.getByLabelText<HTMLInputElement>('Optimize for tolerances').checked).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>(tolerance).value).toBe('20');
  act(() => state().undo());
  expect(state().design.elements).toEqual(before.elements);
  expect(state().design.antennaInventory).toBeUndefined();
});
