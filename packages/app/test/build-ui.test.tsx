// @vitest-environment jsdom
/**
 * docs/09b in the interface: the Build tool beside the chart (every edit one
 * named undo step, the chart staying on screen), the network row's summaries
 * with Edit…, Settings holding app preferences only, and the buildable
 * workflow's board step as an ordinary design change (no browser-wide flag).
 */
import {
  limitStatus,
  syntheticPart,
  SYNTHETIC_PARTS,
  complex,
  DEFAULT_BOARD,
  DEFAULT_PACKAGES,
  STACKUP_PRESETS,
} from '@smithonline/core';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('uplot', () => {
  class FakePlot {
    static pxRatio = 1;
    over = document.createElement('div');
    cursor = {};
    setCursor(): void {}
    posToIdx(): number {
      return 0;
    }
    setData(): void {}
    setSize(): void {}
    redraw(): void {}
    destroy(): void {}
  }
  return { default: FakePlot };
});
vi.mock('uplot/dist/uPlot.min.css', () => ({}));

import { BuildPanel } from '../src/components/BuildPanel';
import { SettingsDialog } from '../src/components/SettingsDialog';
import { emptyDesign, identify, type Design } from '../src/lib/design';
import { designBuild } from '../src/lib/designBuild';
import { WORKFLOWS } from '../src/lib/workflows';
import { isShipped, shippedSteps } from '../src/lib/workflowKit';
import { useBoard } from '../src/store/useBoard';
import { useDesignStore } from '../src/store/useDesignStore';
import { useHelp } from '../src/store/useHelp';
import { usePartLibrary } from '../src/store/usePartLibrary';
import { usePackages } from '../src/store/usePackages';
import { useSettings } from '../src/store/useSettings';
import { useShell } from '../src/store/useShell';
import { useTourStore } from '../src/store/useTourStore';

const D = () => useDesignStore.getState();
const T = () => useTourStore.getState();
const RO4350 = STACKUP_PRESETS.find((p) => p.id === 'ro4350b-0.762')!.stackup;

function stubs(width = 1440, height = 900): void {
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
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
}

async function renderApp(width = 1440, height = 900): Promise<void> {
  stubs(width, height);
  const { App } = await import('../src/App');
  render(<App />);
}

/** Shunt C and series L in 0402 on a 25 - j15 Ω load. */
function packaged(): Design {
  return {
    ...emptyDesign(),
    name: 'Mine',
    load: complex(25, -15),
    elements: identify([
      { kind: 'C', orientation: 'shunt', value: 3.3e-12, package: '0402' },
      { kind: 'L', orientation: 'series', value: 6.8e-9, package: '0402' },
    ]),
  };
}

/** Type into a field and press Enter, as the user commits it. */
function typeEnter(box: HTMLElement, text: string): void {
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
}

beforeEach(() => {
  localStorage.clear();
  useBoard.getState().reset();
  usePackages.getState().reset();
  useSettings.getState().reset();
  useShell.setState({
    guideClosed: true,
    guideShown: false,
    settings: null,
    tool: null,
    buildSection: null,
    pane: 'network',
  });
  useHelp.getState().closeHelp();
  T().close();
  D().init(packaged());
  D().setView('chart');
  D().setMessage(null);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  T().close();
  cleanup();
  vi.unstubAllGlobals();
});

describe('Parts and BOM', () => {
  it('opens from File, previews towards the design target and applies without overwriting original values', async () => {
    D().init({
      ...emptyDesign({ frequency: 1e9 }),
      target: complex(49, 0),
      load: complex(25, 0),
      elements: identify([{ kind: 'R', orientation: 'series', value: 24 }]),
    });
    await renderApp();
    const original = D().design;
    fireEvent.click(screen.getByRole('button', { name: /^File/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Bill of materials/ }));
    expect(useShell.getState().tool).toBe('build');
    expect(D().design).toBe(original);
    const panel = within(screen.getByRole('region', { name: 'Realization' }));
    const apply = panel.getByRole('switch', { name: 'Apply to network' }) as HTMLInputElement;
    const csv = panel.getByRole('button', { name: 'Export BOM (CSV)' }) as HTMLButtonElement;
    const scores = () =>
      Array.from(document.querySelectorAll('.bom-metrics dd'), (n) => n.textContent);
    // A 25 Ω load plus 24 Ω matches 49 Ω exactly. E6 selects 22 Ω, giving VSWR 49/47.
    expect(scores()).toEqual(['1.000', '1.000']);
    expect(apply.checked).toBe(false);
    expect(csv.disabled).toBe(true);
    const series = panel.getByRole('combobox', { name: 'Value series in Build' });
    fireEvent.change(series, { target: { value: 'E6' } });
    expect(scores()).toEqual(['1.000', '1.043']);
    expect(panel.getByText('22 Ω')).toBeTruthy();
    expect(D().design.realize.enabled).toBe(false);
    fireEvent.click(apply);
    expect(csv.disabled).toBe(false);
    expect((screen.getByRole('switch', { name: 'Realize' }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(D().design.elements).toEqual(original.elements);
    act(() => D().undo());
    expect(csv.disabled).toBe(true);
    expect(D().design.realize.series).toBe('E6');
  });

  it('shows the package calculation, locks, scope, missing stock and rating flags in the same preview', () => {
    D().init({ ...packaged(), stress: { power: 1, unit: 'W', limits: { L: { iRms: 0.00001 } } } });
    D().setRealize({ series: 'stock', stockText: '10 nH' });
    render(<BuildPanel />);
    expect(screen.getByText('As built')).toBeTruthy();
    expect(screen.getByText(/No stock value/)).toBeTruthy();
    expect(screen.getByRole('cell', { name: '10 nH' })).toBeTruthy();
    expect(screen.getByText(/I limit exceeded/)).toBeTruthy();
    act(() => D().setOptimizerFixed(1, true));
    expect(screen.getByText(/Fixed for optimization only/)).toBeTruthy();
    act(() => D().setRealize({ scope: 'L' }));
    expect(screen.queryByText(/No stock value/)).toBeNull();
    act(() => D().toggleLock(1));
    expect(screen.getByText(/Locked · 0402/)).toBeTruthy();
    expect(screen.queryByText(/Fixed for optimization only/)).toBeNull();
    expect(screen.queryByRole('cell', { name: '10 nH' })).toBeNull();
    expect(D().design.realize.enabled).toBe(false);
  });

  it('updates the preview when a measured part arrives, separating order and effective values', () => {
    D().init({ ...packaged(), frequency: 1e9 });
    D().setRealize({ series: 'library' });
    const original = usePartLibrary.getState().parts;
    try {
      usePartLibrary.setState({ parts: [] });
      render(<BuildPanel />);
      expect(screen.getAllByText(/No library part/)).toHaveLength(2);
      const part = syntheticPart(SYNTHETIC_PARTS[0]!);
      act(() =>
        usePartLibrary.setState({
          parts: [{ part, fileName: 'sample.s2p', key: 'sample', added: 0 }],
        }),
      );
      const table = screen.getByRole('table', { name: /Bill of materials/ });
      expect(within(table).getByText('1 pF')).toBeTruthy();
      expect(table.textContent).toContain(part.partNumber);
      expect(table.textContent).toMatch(/Effective 1\.01\d+ pF/);
      expect(screen.getAllByText(/No library part/)).toHaveLength(1);
      expect(D().design.realize.enabled).toBe(false);
    } finally {
      act(() => usePartLibrary.setState({ parts: original }));
    }
  });
});

describe('the Build tool beside the chart', () => {
  it('opens from the header next to Tolerance; the chart stays on screen', async () => {
    await renderApp();
    const tools = screen.getByRole('group', { name: 'Design tools' });
    const names = within(tools)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(names).toEqual(['Auto match', 'Optimize', 'Filter', 'Tolerance', 'Build']);
    const build = within(tools).getByRole('button', { name: 'Build' });
    expect(build.getAttribute('title')).toMatch(/Saved with the design/);
    fireEvent.click(build);
    expect(useShell.getState().tool).toBe('build');
    expect(document.querySelector('.build-panel')).not.toBeNull();
    expect(document.querySelector('svg.smith-chart, .chart-area svg')).not.toBeNull();
    for (const caption of ['Parts and BOM', 'Losses', 'Packages', 'Board', 'Part ratings']) {
      expect(screen.getByRole('heading', { name: caption })).toBeTruthy();
    }
    expect(screen.getByText('Saved with this design.')).toBeTruthy();
  });

  it('every Build edit is one named undo step, and Undo brings the build back exactly', () => {
    render(<BuildPanel />);
    const start = D().design;
    fireEvent.click(screen.getByRole('switch', { name: /Include the board/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Stackup preset' }), {
      target: { value: 'ro4350b-0.762' },
    });
    typeEnter(screen.getByRole('textbox', { name: 'Trace length between parts' }), '1 mm');
    typeEnter(screen.getByRole('textbox', { name: '0402 chip Land l' }), '0.6 mm');
    expect(D().past.length).toBe(4);
    const b = designBuild(D().design);
    expect(b.board).toMatchObject({ enabled: true, traceLength: 1e-3 });
    expect(b.board.stackup.name).toBe('RO4350B, 0.762 mm');
    expect(b.table.find((r) => r.id === '0402')?.padLength).toBe(0.6e-3);
    expect(D().design.build?.packages).toEqual([{ id: '0402', padLength: 0.6e-3 }]);
    // The browser's defaults for new designs are not touched.
    expect(useBoard.getState().board).toEqual(DEFAULT_BOARD);
    expect(usePackages.getState().table).toEqual(DEFAULT_PACKAGES);
    const said: string[] = [];
    for (let i = 0; i < 4; i++) {
      act(() => D().undo());
      said.push(D().message ?? '');
    }
    expect(said).toEqual([
      'Undo: Changed 0402: Land l to 600 µm',
      'Undo: Changed the trace between parts to 1 mm',
      'Undo: Changed the stackup to RO4350B, 0.762 mm',
      'Undo: Board on',
    ]);
    expect(D().design).toBe(start);
  });

  it('packages: the ones in use, a tag and Reset when changed, Use 0402 for all, Show all', () => {
    D().init({
      ...packaged(),
      elements: identify([
        { kind: 'C', orientation: 'shunt', value: 3.3e-12, package: '0603' },
        { kind: 'L', orientation: 'series', value: 6.8e-9 },
      ]),
    });
    render(<BuildPanel />);
    const cards = () => [...document.querySelectorAll('.build-package > summary')];
    expect(cards().map((c) => c.textContent)).toEqual(['0603 chip · 1 part']);
    typeEnter(screen.getByRole('textbox', { name: '0603 chip ESL' }), '0.7 nH');
    expect(cards()[0]?.textContent).toBe('0603 chip · 1 part · changed for this design');
    fireEvent.click(screen.getByRole('button', { name: 'Reset 0603 chip to the built-in values' }));
    expect(D().design.build?.packages).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Use 0402 for all parts' }));
    expect(D().design.elements.map((e) => ('package' in e ? e.package : null))).toEqual([
      '0402',
      '0402',
    ]);
    expect(D().message).toBe('Package 0402 for every L and C');
    fireEvent.click(screen.getByRole('button', { name: 'Show all packages' }));
    expect(cards()).toHaveLength(DEFAULT_PACKAGES.length);
  });

  it('Use as default and Reset to defaults', () => {
    render(<BuildPanel />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Stackup preset' }), {
      target: { value: 'ro4350b-0.762' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use as default for new designs' }));
    expect(useBoard.getState().board.stackup).toEqual(RO4350);
    expect(localStorage.getItem('smithonline.board.v1')).toContain('RO4350B');
    fireEvent.change(screen.getByRole('combobox', { name: 'Stackup preset' }), {
      target: { value: 'fr4-0.8' },
    });
    const steps = D().past.length;
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(D().past.length).toBe(steps + 1);
    expect(designBuild(D().design).board.stackup).toEqual(RO4350);
  });

  it('part ratings say they need a source power', () => {
    render(<BuildPanel />);
    expect(screen.getByText(/Needs a source power P in the design strip/)).toBeTruthy();
  });

  it('Save as my laminate puts it in the list of laminates', () => {
    render(<BuildPanel />);
    typeEnter(screen.getByRole('textbox', { name: 'Substrate height' }), '1.2 mm');
    fireEvent.click(screen.getByRole('button', { name: 'Save as my laminate' }));
    const name = screen.getByRole('textbox', { name: 'Name of the laminate' });
    fireEvent.change(name, { target: { value: 'Shop FR-4 1.2' } });
    fireEvent.submit(name.closest('form') as HTMLFormElement);
    const select = screen.getByRole('combobox', { name: 'Stackup preset' }) as HTMLSelectElement;
    expect(select.selectedOptions[0]?.textContent).toBe('Shop FR-4 1.2');
    expect(localStorage.getItem('smithonline.laminates.v1')).toContain('Shop FR-4 1.2');
  });
});

describe('the network row: summaries with Edit…', () => {
  it('Losses and Board summarise and open Build at their section', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('switch', { name: 'Losses' }));
    const losses = screen.getByRole('group', { name: 'Losses' });
    expect(losses.textContent).toMatch(/Q 50 \(L\), 500 \(C\)/);
    fireEvent.click(within(losses).getByRole('button', { name: 'Edit losses…' }));
    expect(useShell.getState().tool).toBe('build');
    expect(useShell.getState().buildSection?.section).toBe('losses');
    fireEvent.click(screen.getByRole('switch', { name: 'Board' }));
    const board = screen.getByRole('group', { name: 'Board' });
    expect(board.textContent).toMatch(/FR-4, 1\.6 mm, 1 via per shunt part, traces 0 mm/);
    expect(
      screen.getByRole('switch', { name: 'Board' }).closest('label')?.getAttribute('title'),
    ).toMatch(/Saved with this design/);
    // The Build switch mirrors the network row's.
    expect(
      (screen.getByRole('switch', { name: /Include the board/ }) as HTMLInputElement).checked,
    ).toBe(true);
    // Stress limits are no longer in the network panel.
    expect(document.querySelectorAll('.stress-controls')).toHaveLength(1);
    expect(document.querySelector('.build-panel .stress-controls')).not.toBeNull();
  });
});

describe('Settings: app preferences only', () => {
  it('six sections, no board or package table, "for this browser"', () => {
    render(<SettingsDialog onClose={() => undefined} theme="auto" onTheme={() => undefined} />);
    expect(screen.getByText('for this browser')).toBeTruthy();
    const heads = [...document.querySelectorAll('.settings h3')].map((h) => h.textContent);
    expect(heads).toEqual([
      'Appearance',
      'Schematic',
      'New designs',
      'Behaviour',
      'Libraries',
      'Data in this browser',
    ]);
    expect(screen.queryByRole('textbox', { name: 'Via drill diameter' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /0402 chip/ })).toBeNull();
    expect(screen.getByRole('tablist', { name: 'Theme' })).toBeTruthy();
  });

  it('New designs: Take from the open design, and the summary says it', () => {
    D().init({
      ...packaged(),
      build: { board: { ...DEFAULT_BOARD, enabled: true, stackup: RO4350 }, packages: [] },
    });
    render(<SettingsDialog onClose={() => undefined} />);
    const summary = screen.getByTestId('defaults-summary');
    expect(summary.textContent).toBe(
      'FR-4, 1.6 mm, board off, default packages, Q 50 and 500, E24',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Take from the open design' }));
    expect(summary.textContent).toBe(
      'RO4350B, 0.762 mm, board on, default packages, Q 50 and 500, E24',
    );
  });

  it('Chart at start is kept and applied; Reset all leaves the build and the defaults', () => {
    useBoard.getState().setBoard({ enabled: true });
    D().init({ ...packaged(), build: { board: { ...DEFAULT_BOARD, traceLength: 2e-3 } } });
    render(<SettingsDialog onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Admittance (Y) grid' }));
    expect(useSettings.getState().settings.chart.yGrid).toBe(true);
    expect(D().chart.yGrid).toBe(true);
    expect(localStorage.getItem('smithonline.settings.v1')).toContain('"yGrid":true');
    fireEvent.click(screen.getByRole('button', { name: 'Reset all…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset all' }));
    expect(useSettings.getState().settings.chart.yGrid).toBe(false);
    expect(useBoard.getState().board.enabled).toBe(true);
    expect(D().design.build?.board?.traceLength).toBe(2e-3);
  });
});

describe('the buildable workflow changes the design, not the browser', () => {
  it('its board step turns on the board of the design, an ordinary undoable step', async () => {
    await renderApp();
    const steps = WORKFLOWS.find((w) => w.id === 'buildable')!.steps.map((s) => s.id);
    expect(steps).toEqual([
      'build-open',
      'series',
      'realize',
      'package',
      'packages',
      'board',
      'stackup',
      'default',
      'legend',
      'response',
      'bom',
      'report',
      'done',
    ]);
    act(() => T().startWorkflow('buildable', { keep: true, at: 'board' }));
    expect(useShell.getState().tool).toBe('build');
    const before = D().past.length;
    fireEvent.click(screen.getByRole('button', { name: 'Include the board' }));
    expect(D().design.build?.board?.enabled).toBe(true);
    expect(useBoard.getState().board.enabled).toBe(false);
    expect(D().past.length).toBe(before + 1);
    act(() => T().close());
    act(() => D().undo());
    expect(D().message).toBe('Undo: Board on');
    expect(designBuild(D().design).board.enabled).toBe(false);
  });

  it('every build.* anchor of the workflows is on screen with Build open', async () => {
    await renderApp();
    act(() => D().init({ ...packaged(), realize: { ...packaged().realize, enabled: true } }));
    act(() => T().startWorkflow('buildable', { keep: true, at: 'build-open' }));
    // The D6 anchors (fit, drift table, retune, apply) need a measured board and a fit: the
    // workflow walk (qa-wf-walk) and d6-measure-retune.test.tsx find them.
    const anchors = new Set(
      WORKFLOWS.filter((w) => isShipped(w) && w.id !== 'measure-retune')
        .flatMap((w) => shippedSteps(w))
        .map((s) => s.anchor)
        .filter((a): a is string => a !== undefined && a.startsWith('build.')),
    );
    expect([...anchors].sort()).toEqual([
      'build.apply',
      'build.board',
      'build.bom',
      'build.default',
      'build.packages',
      'build.packages.all',
      'build.partLibrary',
      'build.realization.series',
      'build.stackup',
    ]);
    for (const a of anchors) {
      expect(document.querySelector(`[data-tour~="${a}"]`), a).not.toBeNull();
    }
    act(() => T().close());
  });
});
describe('Filter designer', () => {
  it('previews without replacing the design, validates both edges, then creates an undoable matched-port ladder', async () => {
    await renderApp();
    const before = D().design;
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    const modal = within(await screen.findByRole('dialog', { name: 'LC filter design' }));
    const click = (name: string) => fireEvent.click(modal.getByRole('button', { name }));
    const enter = (name: string, value: string) =>
      fireEvent.change(modal.getByLabelText(name), { target: { value } });
    expect(modal.getByText('S21 -3.010 dB')).toBeTruthy();
    click('Band-pass');
    enter('Response family', 'chebyshev');
    enter('Prototype order', '4');
    enter('Lower edge', '2.4 GHz');
    enter('Upper edge', '2390');
    expect(modal.getByRole('alert').textContent).toContain('upper edge');
    expect(
      (modal.getByRole('button', { name: 'Create network' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    enter('Upper edge', '2483.5');
    enter('Passband ripple', '0.2');
    enter('Both ports', '75');
    click('Upper');
    expect(modal.getByText('S21 -0.200 dB')).toBeTruthy();
    expect(modal.getByText(/Even-order Chebyshev requires/)).toBeTruthy();
    click('Poles & zeros');
    expect(modal.getByText(/8 poles/)).toBeTruthy();
    click('Zoom');
    click('Next root');
    expect(D().design).toBe(before);
    click('Create & build');
    const d = D().design;
    expect(d.elements).toHaveLength(9);
    expect(d.elements[0]?.kind).toBe('transformer');
    expect(d.load).toEqual(complex(75, 0));
    expect(d.z0).toBe(75);
    expect(d.frequency / 1e9).toBeCloseTo(Math.sqrt(2.4 * 2.4835), 10);
    expect(d.sweep.enabled).toBe(true);
    expect(d.sweep.start).toBeLessThan(2.4e9);
    expect(d.sweep.stop).toBeGreaterThan(2.4835e9);
    expect(d.realize.enabled).toBe(false);
    expect(useShell.getState().tool).toBe('build');
    expect(screen.getByRole('table', { name: /Bill of materials/ })).toBeTruthy();
    act(() => D().undo());
    expect(D().design).toBe(before);
  });

  it('keeps the existing network on cancel and opens a new ideal design on request', async () => {
    await renderApp();
    const before = D().design;
    const launch = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
      return within(await screen.findByRole('dialog', { name: 'LC filter design' }));
    };
    const first = await launch();
    fireEvent.click(first.getByRole('button', { name: 'High-pass' }));
    fireEvent.click(first.getByRole('button', { name: 'Close filter design' }));
    expect(D().design).toBe(before);
    const second = await launch();
    fireEvent.click(second.getByRole('button', { name: 'Band-stop' }));
    fireEvent.click(second.getByRole('button', { name: 'Create network' }));
    expect(D().design.elements.every((e) => e.kind === 'RLC' && e.l && e.c && !e.r)).toBe(true);
    expect(D().design.elements).toHaveLength(5);
    expect(D().view).toBe('chart');
    expect(useShell.getState().tool).toBeNull();
  });

  it('sizes from limits, carries natural cutoffs into manual editing and rechecks S21 at the requested frequencies', async () => {
    await renderApp();
    const initial = D().design;
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    const modal = within(await screen.findByRole('dialog', { name: 'LC filter design' }));
    const click = (name: string) => fireEvent.click(modal.getByRole('button', { name }));
    const set = (name: string, value: string) =>
      fireEvent.change(modal.getByLabelText(name), { target: { value } });
    click('By limits');
    set('Passband edge', '1000');
    set('Stopband edge', '1100');
    expect(modal.getByRole('alert').textContent).toContain('Requires prototype order 60');
    expect(
      (modal.getByRole('button', { name: 'Create network' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    set('Stopband edge', '2000');
    expect(modal.getByRole('status').textContent).toContain('N = 9');
    click('By order');
    expect(Number((modal.getByLabelText('Cutoff') as HTMLInputElement).value)).toBeCloseTo(
      1123.96849,
      4,
    );
    click('By limits');
    expect((modal.getByLabelText('Passband edge') as HTMLInputElement).value).toBe('1000');
    click('Band-pass');
    set('Passband low', '2.4 GHz');
    set('Passband high', '2483.5');
    set('Stopband low', '2320');
    set('Stopband high', '2570');
    set('Response family', 'chebyshev');
    click('Stop 1');
    expect(modal.getByText('S21 -45.887 dB')).toBeTruthy();
    expect(modal.getByText(/Even-order Chebyshev/)).toBeTruthy();
    fireEvent.click(modal.getByLabelText('LC only'));
    expect(modal.getByRole('status').textContent).toContain('N = 5');
    expect(D().design).toBe(initial);
    click('Create network');
    const d = D().design;
    expect(d.elements).toHaveLength(10);
    expect(d.limits?.map((a) => [a.kind, a.value])).toEqual([
      ['max', -40],
      ['min', -0.5],
      ['max', -40],
    ]);
    const { useDesignDerived } = await import('../src/useDesignDerived');
    for (const logX of [false, true]) {
      const hook = renderHook(() =>
        useDesignDerived(d, { view: 'response', logX, measuredLoad: false }),
      );
      const response = hook.result.current.response!;
      for (const a of d.limits!) {
        expect(response.frequency).toContain(a.f1);
        expect(response.frequency).toContain(a.f2);
        const status = limitStatus(a, response)!;
        expect(status.incomplete).toBeUndefined();
        expect(status.worst).toBeLessThanOrEqual(0);
      }
      hook.unmount();
    }
    act(() => D().undo());
    expect(D().design).toBe(initial);
  });
});
