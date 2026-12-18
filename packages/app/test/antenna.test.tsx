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
import { BandOptimizer } from '../src/components/BandOptimizer';
import { antennaDemo, pcbLadder } from '../src/lib/antenna';
import { emptyDesign } from '../src/lib/design';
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
    if (goal === 'power') fireEvent.click(screen.getByRole('radio', { name: 'Maximize power' }));
    const initial = state().design;
    const study = initial.antennas!;
    const baseline = assessAntennas(effectiveElements(initial), 50, study);
    fireEvent.click(button('Optimize antennas'));
    const request = vi.mocked(startOptimizer).mock.calls[0]![0];
    expect(request.options?.indices).toEqual([0, 2]);
    expect(request.ladder.elements[1]).toMatchObject({ q: 120 });
    expect(request.antennas?.goal).toBe(goal);
    expect(request.antennas?.conditions).toHaveLength(3);
    await screen.findByText(/→/);
    const after = state().design;
    expect(assessAntennas(effectiveElements(after), 50, study).cost).toBeLessThan(baseline.cost);
    expect(after.load).toEqual(d.load);
    expect(after.sweep).toEqual(d.sweep);
    expect(after.elements[1]).toBe(initial.elements[1]);
    expect(after.elements[0]).not.toHaveProperty('q');
    expect(after.elements[0]).not.toEqual(initial.elements[0]);
    expect(after.elements[2]).not.toEqual(initial.elements[2]);
    fireEvent.click(button('Undo'));
    expect(state().design).toEqual(initial);
    fireEvent.click(button('Reapply'));
    expect(state().design).toEqual(after);
  },
);

it('tracks only enabled conditions on the chart and disables a search with no variables or no active loads', () => {
  state().init(demo());
  const overlay = vi.fn();
  render(<BandOptimizer onOverlay={overlay} />);
  fireEvent.click(screen.getByText(/Fix values/));
  fireEvent.click(button('Fix all'));
  const run = button('Optimize antennas') as HTMLButtonElement;
  expect(run.disabled).toBe(true);
  fireEvent.click(button('Release all'));
  expect(run.disabled).toBe(false);
  fireEvent.click(screen.getByLabelText('Include Hand loaded'));
  expect(overlay.mock.lastCall![0].traces.map((t: { name: string }) => t.name)).toEqual([
    'Bare board',
    'Enclosure',
  ]);
  fireEvent.click(screen.getByLabelText('Include Bare board'));
  fireEvent.click(screen.getByLabelText('Include Enclosure'));
  expect(overlay.mock.lastCall![0]).toBeNull();
  expect(run.disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toMatch(/at least one/);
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
    fireEvent.click(button('Optimize antennas'));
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

it('retries a rejected full sweep in the Wi-Fi band and compares a measured build without a second ladder', async () => {
  const d = emptyDesign();
  state().init(d);
  render(<BandOptimizer />);
  fireEvent.click(screen.getByRole('tab', { name: 'Antenna matching' }));
  const importFile = (name: string) =>
    fireEvent.change(screen.getByLabelText('Antenna S1P files'), {
      target: {
        files: [
          {
            name,
            size: 120,
            text: async () =>
              '# MHz S RI R 50\n2000 1.1 0\n2400 -.3 .1\n2450 -.5 .2\n2483.5 -.3 0\n3000 1.11 0',
          },
        ],
      },
    });
  importFile('bare.S1P');
  fireEvent.click(await screen.findByText('Retry Wi-Fi 2.4 GHz'));
  await screen.findByLabelText('Include bare.S1P');
  fireEvent.change(screen.getByLabelText('S1P role'), { target: { value: 'build' } });
  importFile('result.s1p');
  await screen.findByLabelText('Include result.s1p');
  const measured = () => screen.getByText(/Build · result/).closest('tr')!.textContent;
  const raw = measured();
  fireEvent.change(screen.getByLabelText('Chip package'), { target: { value: '0402' } });
  fireEvent.click(button('Add network'));
  expect(state().design.elements).toMatchObject([
    { orientation: 'shunt', kind: 'C', package: '0402' },
    { orientation: 'series', kind: 'L', package: '0402' },
  ]);
  expect(measured()).toBe(raw);
  fireEvent.click(screen.getByText(/^Search available parts/));
  fireEvent.change(screen.getByLabelText('Stock L in nH'), { target: { value: '1 2' } });
  fireEvent.change(screen.getByLabelText('Stock C in pF'), { target: { value: '1 2 3' } });
  const old = state().design;
  fireEvent.click(button('Find best combination'));
  await screen.findByText('Best of 6 combinations');
  expect(state().design).toBe(old);
  fireEvent.click(button('Apply combination'));
  expect(measured()).toBe(raw);
  expect(state().design.elements).not.toEqual(old.elements);
  const file = designFromJsonFile(designFileText(state().design));
  if (!('value' in file)) throw Error(file.problem);
  expect(file.value.antennas).toEqual(old.antennas);
  expect(file.value.antennas?.conditions[1]?.built).toBe(true);
  fireEvent.click(button('Undo'));
  expect(state().design).toEqual(old);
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
