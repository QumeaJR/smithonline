// @vitest-environment jsdom
import {
  complex,
  optimizeBand,
  scoringFrequencies,
  sweepPoints,
  worstVswr,
  type Ladder,
} from '@smithonline/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BandOptimizer } from '../src/components/BandOptimizer';
import { emptyDesign, identify, type Design } from '../src/lib/design';
import { fmtDb } from '../src/lib/format';
import { startOptimizer } from '../src/lib/optimizer';
import { effectiveElements } from '../src/lib/realize';
import { designFileText, designFromJsonFile, decodeDesign, encodeDesign } from '../src/lib/share';
import { useDesignStore } from '../src/store/useDesignStore';

vi.mock('../src/lib/optimizer', () => ({
  startOptimizer: vi.fn(({ ladder, frequencies }: { ladder: Ladder; frequencies: number[] }) => ({
    result: Promise.resolve(optimizeBand(ladder, frequencies, { restarts: 1 })),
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
