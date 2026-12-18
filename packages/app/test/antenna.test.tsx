// @vitest-environment jsdom
import {
  antennaCost,
  antennaGrid,
  assessAntennas,
  optimizeBand,
  type OptimizeResult,
} from '@smithonline/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BandOptimizer } from '../src/components/BandOptimizer';
import { antennaDemo } from '../src/lib/antenna';
import { emptyDesign } from '../src/lib/design';
import { startOptimizer } from '../src/lib/optimizer';
import { effectiveElements } from '../src/lib/realize';
import { designFileText, designFromJsonFile, decodeDesign, encodeDesign } from '../src/lib/share';
import { useDesignStore } from '../src/store/useDesignStore';
import type { OptimizeRequest } from '../src/workers/optimize.worker';

vi.mock('../src/lib/optimizer', () => ({
  startOptimizer: vi.fn(({ ladder, frequencies, options, antennas }: OptimizeRequest) => ({
    result: Promise.resolve(
      optimizeBand(ladder, frequencies, {
        ...options,
        restarts: 0,
        iterations: 50,
        cost: antennaCost(antennaGrid(antennas!), ladder.z0, antennas!.goal),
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
