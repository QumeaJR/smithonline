// @vitest-environment jsdom
import { readRawAntenna, type AntennaStudy } from '@smithonline/core';
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { LoadFields } from '../src/components/LoadFields';
import { RightPanel } from '../src/components/RightPanel';
import { linkAntenna } from '../src/lib/antennaLink';
import { emptyDesign, identify, targetOf } from '../src/lib/design';
import {
  designLoadInfo,
  designLoadModel,
  loadAt,
  loadModelText,
  beyondDataText,
} from '../src/lib/measuredLoad';
import {
  decodeDesign,
  designFileText,
  designFromJsonFile,
  encodeDesign,
  readAutosaveObject,
} from '../src/lib/share';
import { useDesignStore } from '../src/store/useDesignStore';
import { useDesignDerived } from '../src/useDesignDerived';

const state = useDesignStore.getState;
const bare = readRawAntenna(
  'private-radiator.s1p',
  '# MHz S RI R 75\n2000 1.01 0\n2400 0 0\n2500 0.5 0\n2600 0.25 0\n2700 -0.2 0\n3000 1 0',
);
const study: AntennaStudy = {
  goal: 'power',
  sourceX: 20,
  bands: [
    { start: 2411.5e6, stop: 2488.5e6 },
    { start: 2585e6, stop: 2670e6 },
  ],
  conditions: [
    { ...bare, name: 'private-board.s1p', z0: 60, built: true },
    { ...bare, name: 'private-other.s1p', z0: 80, enabled: false },
    bare,
  ],
};

function linked() {
  return linkAntenna(
    {
      ...emptyDesign(),
      name: bare.name,
      elements: identify([{ kind: 'L', orientation: 'series', value: 2.4e-9, package: '0402' }]),
    },
    study,
  );
}
afterEach(cleanup);

it('uses the bare file reference for interpolation and keeps the whole native sweep', () => {
  const d = linked();
  expect(d.sweep).toMatchObject({
    enabled: true,
    mode: 'datapoints',
    start: 2e9,
    stop: 3e9,
    points: 6,
    loadsName: bare.name,
  });
  expect(d.frequency).toBe(2450e6);
  // Γ = 0.25 in the 75 ohm file, so R = 75 * 1.25 / .75, not the mean of 75 and 225.
  expect(d.load.re).toBeCloseTo(125);
  expect(d.z0).toBe(50);
  expect(d.target).toEqual({ re: 50, im: -20 });
  expect(d.sweep.loads?.[0]?.z.re).toBeLessThan(0);
  expect(d.sweep.loads?.[5]?.z.re).toBeGreaterThan(1e15);
  const model = designLoadModel(d);
  const info = designLoadInfo(d)!;
  expect(info).toMatchObject({ band: [2e9, 3e9], z0: 75, fit: null });
  expect(loadModelText(info)).toContain('complex S11');
  expect(beyondDataText(info, 1e9, 2.1e9)).toContain('cannot be extrapolated');
  expect(loadAt(model, d.frequency)).toEqual(d.load);
  expect(loadAt(model, 2425e6).re).toBeCloseTo((75 * 9) / 7);
  expect(loadAt(model, 1999e6).re).toBeNaN();
  expect(() => linkAntenna(d, study, 3100e6)).toThrow(/extrapolation/i);
});

it('aligns ideal and packaged responses with their chart markers between rows', () => {
  const d = linked();
  state().init(d);
  const { result } = renderHook(() =>
    useDesignDerived(d, {
      view: 'response',
      logX: true,
      measuredLoad: true,
    }),
  );
  const { response, packagedResponse, packaged, measuredResponse, sweep, packagedSweepPoints } =
    result.current;
  expect(measuredResponse?.frequency).toEqual(bare.points.map((p) => p.frequency));
  expect(sweep).toHaveLength(6);
  expect(packagedSweepPoints).toHaveLength(6);
  const i = response!.frequency.indexOf(d.frequency);
  expect(i).toBeGreaterThan(0);
  for (const b of study.bands!) {
    expect(response!.frequency).toContain(b.start);
    expect(response!.frequency).toContain(b.stop);
  }
  expect(response!.r[i]).toBeCloseTo(result.current.result.zin.re);
  expect(response!.x[i]).toBeCloseTo(result.current.result.zin.im);
  expect(packagedResponse!.r[i]).toBeCloseTo(packaged!.zin.re);
  expect(packagedResponse!.x[i]).toBeCloseTo(packaged!.zin.im);
});

it('tracks frequency, source and target edits atomically and refuses conflicting changes', () => {
  state().init(linked());
  const initial = state().design;
  state().setFrequency(2425e6);
  expect(state().design.load.re).toBeCloseTo((75 * 9) / 7);
  state().undo();
  expect(state().design).toBe(initial);
  state().redo();
  state().setSweep({ enabled: false });
  state().setZ0(60);
  expect(state().design.target).toEqual({ re: 60, im: -20 });
  state().setTarget({ re: 42, im: 15 });
  expect(state().design.z0).toBe(42);
  expect(state().design.antennas?.sourceX).toBe(-15);
  state().setTarget(null);
  expect(targetOf(state().design)).toEqual({ re: 42, im: 0 });
  expect(state().design.antennas?.sourceX).toBe(0);
  expect(state().design.sweep.enabled).toBe(false);
  const before = state().design;
  state().setFrequency(1e9);
  expect(state().message).toMatch(/extrapolation/i);
  state().setLoad({ re: 300, im: 0 });
  state().setSweep({ mode: 'frequency' });
  expect(state().design).toBe(before);
});

it('rebuilds derived state and interpolation on JSON and autosave restore but redacts compact links', () => {
  const d = linked();
  const stale = { ...d, load: { re: 1, im: 1 }, sweep: { ...d.sweep, enabled: false, start: 42 } };
  for (const read of [designFromJsonFile(designFileText(stale)), readAutosaveObject(stale)]) {
    if (!('value' in read)) throw Error(read.problem);
    expect(read.value.antennas).toEqual(study);
    expect(read.value.sweep).toEqual({ ...d.sweep, enabled: false });
    expect(read.value.load).toEqual(d.load);
    expect(loadAt(designLoadModel(read.value), d.frequency)).toEqual(d.load);
  }
  const url = encodeDesign(d);
  const shared = decodeDesign(url)!;
  expect(shared.antennas).toBeUndefined();
  expect(shared.sweep.loads).toBeUndefined();
  expect(shared.load).toEqual({ re: 50, im: 0 });
  expect(shared.elements).toEqual(d.elements);
  expect(Buffer.from(url, 'base64url').toString()).not.toMatch(
    /private-|loadsName|gamma|conditions/,
  );
  const corrupt = { ...study, bands: [{ start: 1.9e9, stop: 2.4e9 }] };
  expect(readAutosaveObject({ ...d, antennas: corrupt })).toHaveProperty('problem');
});

it('identifies the measured load and makes a fixed marker editable with Undo and compact-link privacy', () => {
  const d = linked();
  state().init(d);
  const { result, unmount } = renderHook(() =>
    useDesignDerived(d, {
      view: 'chart',
      logX: false,
      measuredLoad: false,
    }),
  );
  const { result: ladder, sweep } = result.current;
  unmount();
  render(
    <>
      <LoadFields />
      <RightPanel result={ladder} sweep={sweep} realized={null} />
    </>,
  );
  expect(screen.queryByLabelText('Load resistance')).toBeNull();
  expect(screen.queryByText('Use the fixed load')).toBeNull();
  expect(screen.getByText(/complex S11 interpolated/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Unlink S1P' }));
  expect(state().design.antennas).toBeUndefined();
  expect(state().design.sweep.loads).toBeUndefined();
  expect(state().design.load).toEqual(d.load);
  expect(screen.getByLabelText('Load resistance')).toBeTruthy();
  const saved = designFromJsonFile(designFileText(state().design));
  if (!('value' in saved)) throw Error(saved.problem);
  expect(decodeDesign(encodeDesign(saved.value))?.load).toEqual({ re: 50, im: 0 });
  cleanup();
  state().undo();
  expect(state().design.antennas).toEqual(study);
});

it('allows a conventional row import to replace the linked load in one undoable change', () => {
  state().init(linked());
  const original = state().design;
  const load = { re: 24, im: 12 };
  state().updateFollowingDevice((d) => ({ ...d, name: 'import', load, frequency: 9e8 }));
  expect(state().design.load).toEqual(load);
  expect(state().design.sweep.loads).toBeUndefined();
  expect(state().design.antennas).toBeUndefined();
  state().undo();
  expect(state().design).toBe(original);
  state().updateFollowingDevice((d) => ({
    ...d,
    load,
    sweep: { ...d.sweep, loadsName: 'new.s1p', loads: [{ frequency: 9e8, z: load }] },
  }));
  expect(state().design.sweep.loadsName).toBe('new.s1p');
  expect(state().design.antennas).toBeUndefined();
});
