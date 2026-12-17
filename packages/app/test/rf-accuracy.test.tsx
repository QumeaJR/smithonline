// @vitest-environment jsdom
import {
  complex,
  optimizeBand,
  scoringFrequencies,
  sweepPoints,
  worstVswr,
  limitCost,
} from '@smithonline/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BandOptimizer } from '../src/components/BandOptimizer';
import { emptyDesign, identify, type Design } from '../src/lib/design';
import { fmtDb } from '../src/lib/format';
import type { OptimizeRequest } from '../src/workers/optimize.worker';
import { monteCarloOptions } from '../src/lib/tolerance';
import { startOptimizer } from '../src/lib/optimizer';
import { effectiveElements } from '../src/lib/realize';
import { designFileText, designFromJsonFile, decodeDesign, encodeDesign } from '../src/lib/share';
import { useDesignStore } from '../src/store/useDesignStore';

vi.mock('../src/lib/optimizer', () => ({
  startOptimizer: vi.fn(({ ladder, frequencies, options, limits }: OptimizeRequest) => ({
    result: Promise.resolve(
      optimizeBand(ladder, frequencies, {
        restarts: 1,
        ...options,
        ...(limits ? { cost: limitCost(ladder, limits, frequencies) } : {}),
      }),
    ),
    cancel: () => undefined,
  })),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function circuit(): Design {
  const w = 2 * Math.PI * 1e9;
  return {
    ...emptyDesign(),
    frequency: 1e9,
    load: complex(3.5),
    sweep: { enabled: true, start: 999e6, stop: 1001e6, points: 41 },
    elements: identify([
      { kind: 'L', orientation: 'series', value: 15 / w },
      { kind: 'C', orientation: 'shunt', value: 0.06 / w },
    ]),
    losses: { enabled: true, inductorQ: 10, capacitorQ: 1000 },
  };
}

it('uses inherited losses for the readout, worker and applied network without freezing Q', async () => {
  const d = circuit();
  useDesignStore.getState().init(d);
  render(<BandOptimizer />);
  expect(screen.getByText('1.007')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Optimize' }));
  const request = vi.mocked(startOptimizer).mock.calls[0]![0];
  expect(request.ladder.elements).toMatchObject([{ q: 10 }, { q: 1000 }]);
  await screen.findByText(/applied to the ladder/);
  const applied = useDesignStore.getState().design;
  const dense = scoringFrequencies(sweepPoints(999e6, 1001e6, 41), 2);
  const score = (d: Design) => worstVswr(effectiveElements(d), d.load, d.z0, dense);
  expect(score(d)).toBeCloseTo(1.007219075717453, 10);
  expect(score(applied)).toBeLessThan(score(d));
  expect(applied.elements.map((el) => el.id)).toEqual(d.elements.map((el) => el.id));
  expect(applied.elements.every((el) => !('q' in el))).toBe(true);
});

it('does not apply a lossless improvement that worsens the effective network', async () => {
  const d = circuit();
  const ideal = optimizeBand(d, sweepPoints(999e6, 1001e6, 41));
  expect(ideal.after).toBeLessThan(ideal.before);
  vi.mocked(startOptimizer).mockReturnValueOnce({
    result: Promise.resolve(ideal),
    cancel: () => undefined,
  });
  useDesignStore.getState().init(d);
  render(<BandOptimizer />);
  fireEvent.click(screen.getByRole('button', { name: 'Optimize' }));
  await screen.findByText(/No better values/);
  expect(useDesignStore.getState().design.elements).toEqual(d.elements);
});

it('retains the frequency axis of a 2 kHz sweep at 2.4 GHz and full file precision', () => {
  const start = 2399999000,
    stop = 2400001000;
  const d = {
    ...circuit(),
    frequency: 2400000001,
    sweep: {
      enabled: true,
      start,
      stop,
      points: 41,
      loads: [
        { frequency: start, z: complex(10) },
        { frequency: stop, z: complex(15) },
      ],
    },
  };
  const file = designFromJsonFile(designFileText(d));
  if (!('value' in file)) throw Error(file.problem);
  expect(file.value.elements).toEqual(d.elements);
  for (const restored of [file.value, decodeDesign(encodeDesign(d))]) {
    expect(restored?.sweep).toEqual(d.sweep);
    expect(restored?.frequency).toBe(d.frequency);
  }
});

it('keeps the sign of zero transmission in dB', () => {
  expect(fmtDb(-Infinity)).toBe('-∞');
  expect(fmtDb(Infinity)).toBe('∞');
});

function threeParts(): Design {
  return {
    ...emptyDesign(),
    frequency: 1e9,
    load: complex(25, -10),
    sweep: { enabled: true, start: 0.95e9, stop: 1.05e9, points: 41 },
    limits: [{ id: 'lim', quantity: 'vswr', kind: 'max', f1: 0.95e9, f2: 1.05e9, value: 1.25 }],
    elements: identify([
      { kind: 'L', orientation: 'series', value: 22e-9 },
      { kind: 'C', orientation: 'shunt', value: 2.24987654321e-12 },
      { kind: 'L', orientation: 'series', value: 2e-9 },
    ]),
  };
}

it.each(['vswr', 'limits'])(
  'optimizes both neighbours of a fixed capacitor in %s mode',
  async (mode) => {
    const d = threeParts();
    const state = useDesignStore.getState;
    state().init(d);
    render(<BandOptimizer />);
    fireEvent.click(screen.getByText(/Fix values/));
    fireEvent.click(screen.getByRole('checkbox', { name: /2 · Shunt C/ }));
    const held = state().design.elements[1]!;
    if (mode === 'limits')
      fireEvent.change(screen.getByLabelText('Optimizer cost'), { target: { value: mode } });
    fireEvent.click(screen.getByRole('button', { name: 'Optimize' }));
    const request = vi.mocked(startOptimizer).mock.calls[0]![0];
    expect(request.options?.indices).toEqual([0, 2]);
    expect(request.ladder.elements).toHaveLength(3);
    expect(request.limits).toEqual(mode === 'limits' ? d.limits : undefined);
    await screen.findByText(/applied to the ladder/);
    const after = state().design.elements;
    expect(after[1]).toEqual(held);
    expect(after[0]).not.toEqual(d.elements[0]);
    expect(after[2]).not.toEqual(d.elements[2]);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(state().design.elements).toEqual([d.elements[0], held, d.elements[2]]);
    fireEvent.click(screen.getByRole('button', { name: 'Reapply' }));
    expect(state().design.elements).toEqual(after);
    fireEvent.click(screen.getByRole('button', { name: 'Release all' }));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  },
);

it('fixes all in one step and allows releasing a single component', () => {
  const state = useDesignStore.getState;
  state().init(threeParts());
  render(<BandOptimizer />);
  fireEvent.click(screen.getByText(/Fix values/));
  fireEvent.click(screen.getByRole('button', { name: 'Fix all' }));
  const run = screen.getByRole('button', { name: 'Optimize' }) as HTMLButtonElement;
  expect(run.disabled).toBe(true);
  expect(screen.getByText(/All tunable values are fixed/)).toBeTruthy();
  fireEvent.click(run);
  expect(startOptimizer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', { name: /2 · Shunt C/ }));
  expect(run.disabled).toBe(false);
  expect(state().design.elements.map((el) => !!el.fixedForOptimization)).toEqual([
    true,
    false,
    true,
  ]);
});

it('carries exact fixed values with the component through reorder, file, link and undo', () => {
  const state = useDesignStore.getState;
  state().init(threeParts());
  state().setOptimizerFixed(1, true);
  const held = state().design.elements[1]!;
  state().moveElement(1, 1);
  const moved = state().design;
  expect(moved.elements[2]).toEqual(held);
  expect(monteCarloOptions(moved).exact).toEqual([]);
  const file = designFromJsonFile(designFileText(moved));
  if (!('value' in file)) throw Error(file.problem);
  expect(file.value.elements[2]).toEqual(held);
  expect(decodeDesign(encodeDesign(moved))?.elements[2]).toEqual(held);
  state().undo();
  expect(state().design.elements[1]).toEqual(held);
  state().undo();
  expect(state().design.elements[1]?.fixedForOptimization).toBeUndefined();
});
