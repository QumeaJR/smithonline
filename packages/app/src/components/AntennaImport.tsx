import { emptyDesign } from '../lib/design';
import { useMemo, useState, useRef, useLayoutEffect } from 'react';
import {
  antennaZAt,
  readRawAntenna,
  type AntennaStudy,
  type AntennaCondition,
} from '@smithonline/core';
import { useDesignStore } from '../store/useDesignStore';
import { useJobs } from '../store/useJobs';
import { linkAntenna } from '../lib/antennaLink';
import { addTraces, buildBands, firstBands, problem, withBands } from '../lib/antennaWorkflow';
import { fmtComplex, fmtFrequency } from '../lib/format';
import { AntennaSteps } from './AntennaSteps';
import { Button } from './ui/Button';
import { AntennaBands, AntennaSurvey } from './AntennaBands';

interface Props {
  name: string;
  text: string;
  onClose: () => void;
  onOther: () => void;
  onAntenna: (step: 'circuit' | 'bands' | 'results') => void;
}
export function AntennaImport(props: Props) {
  const { name, text } = props;
  const raw = useMemo(() => {
    try {
      return { file: readRawAntenna(name, text) };
    } catch (e) {
      return { error: problem(e) };
    }
  }, [name, text]);
  if (!raw.file)
    return (
      <div className="tool-panel antenna antenna-import">
        <div className="aw-warning" role="alert">
          {raw.error}
        </div>
        <Button onClick={props.onOther}>Other import options</Button>
      </div>
    );
  return <BandImport {...props} file={raw.file} />;
}

function BandImport({
  file,
  name,
  onOther,
  onAntenna,
  onClose,
}: Props & { file: AntennaCondition }) {
  const heading = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    const scroll = heading.current?.closest('.side-scroll, .panel-sheet-body');
    if (scroll) scroll.scrollTop = 0;
    else heading.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  const design = useDesignStore((s) => s.design);
  const previous = design.antennas;
  const [keep, keepNetwork] = useState(
    () => design.elements.length > 0 && !/^Example [0-9]+$/i.test(design.name),
  );
  const running = useJobs((s) => !!s.jobs.optimize);
  const [mode, setMode] = useState<'match' | 'build' | 'load'>(
    previous && design.elements.length ? 'build' : 'match',
  );
  const [bands, setBands] = useState(() => firstBands(file));
  const preview = useMemo(() => {
    try {
      const study: AntennaStudy =
        mode === 'match' || !previous
          ? withBands(
              { goal: 'vswr', sourceX: keep ? -(design.target?.im ?? 0) : 0, conditions: [file] },
              bands,
            )
          : addTraces(previous, [file], mode === 'build');
      const visible = mode === 'build' ? buildBands(file, study.bands!) : study.bands!;
      const b = visible[0]!;
      const f = b.start + (b.stop - b.start) / 2;
      const z = antennaZAt(file, f);
      return { study, z, f, visible };
    } catch (e) {
      return { error: problem(e) };
    }
  }, [file, mode, previous, design.target, bands, keep]);
  function open() {
    if (!preview.study || running) return;
    const study = preview.study;
    const step = mode === 'build' ? 'results' : mode === 'load' ? 'bands' : 'circuit';
    useDesignStore.getState().step(
      mode === 'build' ? 'Measured build added' : 'Antenna sweep linked',
      (d) => {
        const fresh = mode === 'match' && !keep;
        const base = fresh ? { ...emptyDesign({ z0: d.z0 }), name: 'Antenna match' } : d;
        return linkAntenna(
          base,
          study,
          mode === 'match' || !d.antennas?.bands?.length ? undefined : d.frequency,
        );
      },
      { undo: true },
    );
    if (useDesignStore.getState().design.antennas !== study) return;
    onClose();
    onAntenna(step);
  }
  return (
    <div className="tool-panel antenna antenna-import" onPointerDown={(e) => e.stopPropagation()}>
      <div className="aw-import-heading" tabIndex={-1} ref={heading} aria-label="Antenna import">
        {mode === 'match' && (
          <AntennaSteps screen="bands" busy={!preview.study || running} commitBands={open} />
        )}
      </div>
      <div className="aw-body">
        <div className="aw-id">
          <b>{name}</b>
          <span>{file.z0} Ω</span>
        </div>
        {previous && (
          <label className="aw-choice">
            Use this file to
            <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="build">Compare a measured build</option>
              <option value="load">Add another bare antenna condition</option>
              <option value="match">Start a new antenna match</option>
            </select>
          </label>
        )}
        {mode === 'match' ? (
          <>
            <h3>Choose operating bands</h3>
            <p>Only the shaded bands are optimized. The full sweep stays visible.</p>
            <AntennaBands condition={file} bands={bands} onChange={setBands} />
            {design.elements.length > 0 && (
              <label className="antenna-line aw-keep">
                <input
                  type="checkbox"
                  checked={keep}
                  onChange={(e) => keepNetwork(e.target.checked)}
                />
                Keep current network ({design.elements.length} parts)
              </label>
            )}
            {previous && (
              <p>Starting a new match replaces this study's measurements. Undo restores them.</p>
            )}
          </>
        ) : (
          previous && (
            <>
              <p>
                {mode === 'build'
                  ? 'The matching parts are already fitted. Compare input S11 with the prediction at the same reference plane.'
                  : 'The same ladder will be optimized across all enabled bare loads.'}
              </p>
              <AntennaSurvey condition={file} bands={preview.visible ?? []} />
            </>
          )
        )}
        {running ? (
          <p role="alert">Finish or stop the running optimization first.</p>
        ) : preview.study ? (
          <div className="aw-info">
            {mode === 'build' ? 'Input' : 'Antenna'} at {fmtFrequency(preview.f)}{' '}
            <b>{fmtComplex(preview.z)} Ω</b>
            {mode === 'build' && preview.visible.length !== preview.study.bands?.length && (
              <div>
                Comparison available in {preview.visible.length} of {preview.study.bands?.length}{' '}
                bands.
              </div>
            )}
            {file.points.some((p) => Math.hypot(p.gamma.re, p.gamma.im) >= 1) && (
              <div>
                Check calibration. Samples at or above 0 dB are outside the shaded bands and
                excluded.
              </div>
            )}
          </div>
        ) : (
          <div className="aw-warning" role="alert">
            {preview.error}
          </div>
        )}
      </div>
      <div className="aw-actions">
        <Button variant="quiet" onClick={onOther}>
          Other import options
        </Button>
        <Button variant="primary" disabled={!preview.study || running} onClick={open}>
          {mode === 'match' ? 'Next · Network' : mode === 'load' ? 'Add load' : 'Compare build'}
        </Button>
      </div>
    </div>
  );
}
