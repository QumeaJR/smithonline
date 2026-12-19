// @vitest-environment jsdom
/**
 * iPhone pass after 0.2.0: on the phone the Response readout table (Cursor,
 * the markers, f, |S21|, |S11|, VSWR, R, X, phase, group delay) was drawn
 * over the next plot card: the page of plots shrank to the screen while its
 * 180 px rows overflowed it, and the table followed the shrunk box. It is now
 * a flow element under the last plot, the page scrolls for it, and nothing in
 * index.css positions it over a plot. jsdom has no layout, so the test reads
 * the DOM order and the rules that make the flow.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDesign, identify } from '../src/lib/design';
import { useDesignStore } from '../src/store/useDesignStore';
import { useShell } from '../src/store/useShell';

const css = readFileSync(resolve(__dirname, '../src/index.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** The declarations of every rule whose selector list contains `selector` exactly. */
function rule(selector: string): string {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    if (selectors.includes(selector)) out.push(m[2]!);
  }
  return out.join(';').replace(/\s+/g, ' ');
}

beforeAll(() => {
  const ctx: Record<string | symbol, unknown> = new Proxy(
    {},
    {
      get: (_t, key) =>
        key === 'measureText'
          ? () => ({ width: 0 })
          : key === 'canvas'
            ? document.createElement('canvas')
            : () => undefined,
      set: () => true,
    },
  );
  vi.stubGlobal(
    'Path2D',
    class {
      moveTo(): void {}
      lineTo(): void {}
      rect(): void {}
      arc(): void {}
      closePath(): void {}
      bezierCurveTo(): void {}
      addPath(): void {}
    },
  );
  HTMLCanvasElement.prototype.getContext = (() =>
    ctx) as unknown as HTMLCanvasElement['getContext'];
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});

function setWidth(width: number, height = 844): void {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
  window.dispatchEvent(new Event('resize'));
}

beforeEach(() => {
  localStorage.clear();
  useShell.setState({ pane: 'network', detent: 'half', held: null, guideClosed: true });
  const d = emptyDesign();
  useDesignStore.getState().init({
    ...d,
    load: { re: 20, im: -12 },
    elements: identify([{ kind: 'C', orientation: 'shunt', value: 4.7e-12 }]),
    sweep: { ...d.sweep, enabled: true, start: 0.5e9, stop: 2e9, points: 51 },
  });
});
afterEach(() => {
  cleanup();
  useDesignStore.getState().setView('chart');
  setWidth(1024, 768);
});

describe('the Response readout on the phone', () => {
  it('is a flow element under the last plot card, not inside or over the plots', async () => {
    setWidth(375, 812);
    const { App } = await import('../src/App');
    const { container } = render(<App />);
    act(() => useDesignStore.getState().setView('response'));
    const page = container.querySelector('main.phone-page') as HTMLElement;
    const response = page.querySelector('.response') as HTMLElement;
    const plots = response.querySelector(':scope > .plots') as HTMLElement;
    const table = response.querySelector(':scope > .readout-table') as HTMLElement;
    expect(plots.querySelectorAll('.panel')).toHaveLength(4);
    expect(table).not.toBeNull();
    // After the plots in the same column, never one of the plot cards' children.
    expect(plots.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(table.closest('.panel')).toBeNull();
    // Each plot's touch readout row stays inside its own card.
    for (const panel of plots.querySelectorAll('.panel')) {
      const row = panel.querySelector('.plot-readout');
      if (row) expect(row.closest('.panel')).toBe(panel);
    }
  });

  it('the page takes the height of its plots and table: the plots keep their rows in the flow', () => {
    expect(rule('.layout-phone .response')).toMatch(/height: auto/);
    const plots = rule('.layout-phone .response .plots');
    expect(plots).toMatch(/flex: none/);
    // 280 px since the docs/10 QA round: a plotting area of about 160 px under the 44 px head.
    expect(plots).toMatch(/grid-template-rows: repeat\(4, 280px\)/);
    // The page scrolls under the top bar.
    expect(rule('.layout-phone .chart-area.phone-page')).toMatch(/overflow-y: auto/);
  });

  it('nothing positions the readout table or a plot readout over a plot', () => {
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = m[1]!;
      if (!/readout-table|plot-readout/.test(selectors)) continue;
      expect(m[2], selectors.trim()).not.toMatch(/position:\s*(absolute|fixed)/);
    }
  });
});

describe('the Response sweep', () => {
  const store = useDesignStore.getState;
  const preset = () => screen.queryByRole('button', { name: 'Sweep 0.5 f to 2 f' });
  it('flags an off-screen match, offers one undoable range change and keeps chart visibility independent', async () => {
    setWidth(390);
    const { App } = await import('../src/App');
    store().setSweep({ enabled: false });
    store().setFrequency(2.45e9);
    const before = store().design.sweep;
    render(<App />);
    act(() => store().setView('response'));
    expect(screen.getByText(/2.45 GHz is outside the sweep/)).toBeTruthy();
    expect(screen.queryByText(/dotted line marks/)).toBeNull();
    fireEvent.click(preset()!);
    expect(store().design.sweep).toEqual({ ...before, start: 1.225e9, stop: 4.9e9 });
    expect(screen.getByText(/dotted line marks 2.45 GHz/)).toBeTruthy();
    expect(preset()).toBeNull();
    act(() => store().undo());
    expect(store().design.sweep).toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: /Sweep 500 MHz to 2 GHz/ }));
    const input = screen.getByLabelText('Response sweep stop');
    fireEvent.change(input, { target: { value: '2.5G' } });
    fireEvent.blur(input);
    expect(store().design.sweep.stop).toBe(2.5e9);
    const range = screen.getByRole('group', { name: 'Response sweep' });
    expect(range.textContent).toContain('1.225 GHz to 4.9 GHz, 201 linear points');
    fireEvent.click(within(range).getByRole('switch', { name: 'Use sweep for chart and exports' }));
    expect(range.textContent).toContain('500 MHz to 2.5 GHz, 51 linear points');
    expect(store().design.sweep.enabled).toBe(true);
    act(() => store().undo());
    expect(store().design.sweep.enabled).toBe(false);
    expect(preset()).toBeNull();
    expect(screen.getByText(/Transmission and reflection, dB/)).toBeTruthy();
  });

  it('retains a marker outside a new range without borrowing a value from the band edge', async () => {
    setWidth(1440);
    const { App } = await import('../src/App');
    store().setResponse({ markers: [1e9] });
    const { container } = render(<App />);
    act(() => store().setView('response'));
    const cell = (i: number) =>
      container.querySelectorAll('.response .readout-table tbody tr')[i]?.lastElementChild
        ?.textContent;
    expect(cell(0)).toBe('1.01 GHz');
    act(() => store().setSweep({ start: 1.9e9 }));
    expect(cell(0)).toBe('1 GHz (outside sweep)');
    expect(cell(1)).toBe('·');
    act(() => store().undo());
    expect(cell(0)).toBe('1.01 GHz');
    act(() => store().setResponse({ markers: [] }));
  });

  it('keeps the measured band read-only when the design frequency is outside the file', async () => {
    setWidth(1440);
    const { App } = await import('../src/App');
    store().setSweep({
      mode: 'datapoints',
      loads: [
        { frequency: 2.4e9, z: { re: 25, im: 0 } },
        { frequency: 2.5e9, z: { re: 40, im: 0 } },
      ],
      loadsName: 'sample.s1p',
    });
    const before = store().design.sweep;
    render(<App />);
    act(() => store().setView('response'));
    expect(screen.getByText('Measured 2.4 GHz to 2.5 GHz')).toBeTruthy();
    expect(screen.getByText(/outside the measured band/)).toBeTruthy();
    expect(preset()).toBeNull();
    expect(screen.queryByLabelText('Response sweep stop')).toBeNull();
    expect(store().design.sweep).toBe(before);
  });
});
