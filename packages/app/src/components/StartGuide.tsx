import { useEffect } from 'react';
import { track } from '../lib/analytics/track';
import { fmtComplex, fmtFrequency, fmtSig } from '../lib/format';
import { layoutForWidth } from '../lib/layout';
import { isMatched, startSteps } from '../lib/startGuide';
import { focusQuietly } from '../lib/overlay';
import { useCoarsePointer } from '../lib/pointer';
import { pointerHints } from '../lib/tips';
import { showingDemo, useDesignStore } from '../store/useDesignStore';
import { useShell } from '../store/useShell';
import { useStartGuideVisible } from './useStartGuideVisible';
import { Button, IconButton } from './ui/Button';
import { IconClose } from './ui/icons';
import { fileShortcuts } from '../lib/shortcuts';
import { openSample } from '../lib/samples';
import { hasMeasuredLoad } from '../lib/measuredLoad';
import { tourUi } from '../lib/tourUi';
import { designVswrLimit, toleranceSettings } from '../lib/tolerance';
import { useTourStore } from '../store/useTourStore';
import { LEARN_WORKFLOWS } from './Header';

/**
 * Focus the first field of a card in the network panel, scrolling its column
 * to it: on the phone to the middle of the visible sheet, where the keyboard
 * that comes up does not cover it; wider, just into view.
 */
function focusCard(selector: string): boolean {
  const field = document.querySelector<HTMLElement>(`${selector} input`);
  if (!field) return false;
  const phone = layoutForWidth(window.innerWidth) === 'phone';
  field.scrollIntoView?.({ block: phone ? 'center' : 'nearest' });
  focusQuietly(field);
  return true;
}

/**
 * The open tool's first control that matters once it is on show: Auto match's target R
 * field, else its method control, else the first field, select or button (never the help
 * link at the head of the panel).
 */
function focusToolPanel(): void {
  const panel = document.querySelector<HTMLElement>('.slot-tool .tool-panel, .tool-panel');
  const target =
    panel?.querySelector<HTMLElement>('.fields input:not([type="hidden"]):not(:disabled)') ??
    panel?.querySelector<HTMLElement>(
      '.method-chooser .chooser-row, .modes [role="tab"][aria-selected="true"]',
    ) ??
    panel?.querySelector<HTMLElement>(
      'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea, button:not(:disabled):not(.help-link)',
    );
  const el = target ?? panel;
  el?.scrollIntoView?.({
    block: layoutForWidth(window.innerWidth) === 'phone' ? 'center' : 'nearest',
  });
  focusQuietly(el);
}

/** Offer the two File actions in place, leaving the example editable and the chart clear. */
export function DemoActions() {
  const demo = useDesignStore(showingDemo);
  if (!demo) return null;
  return (
    <section className="demo-actions" aria-label="Example design">
      <strong>Demo</strong>
      <Button
        size="sm"
        variant="primary"
        onClick={() => {
          useDesignStore.getState().newDesign();
          requestAnimationFrame(() => {
            // On touch, keep the keyboard down until a field is tapped.
            if (layoutForWidth(window.innerWidth) === 'phone') {
              focusQuietly(
                document.querySelector<HTMLElement>(
                  '.start-guide button[aria-label="Go to the load fields"], .card.load select',
                ),
              );
            } else focusCard('.card.load');
          });
        }}
      >
        New design
      </Button>
      <Button
        size="sm"
        onClick={() => fileShortcuts.current?.open()}
        title="Open a design or measured data, including S1P and S2P"
      >
        Open file…
      </Button>
    </section>
  );
}

export interface StartGuideProps {
  /** Opens Auto match, the third step's button. */
  readonly onAutoMatch: () => void;
}

/**
 * The start guide (docs/07 section 4): a card at the head of the ladder,
 * directly above the load card where the chain begins, with the three steps of
 * a match that tick off as they are done, each with a button that goes to the
 * control it needs. It shows on a new design only (not on an opened file, an
 * example or a share link) unless Help brought it back. Its close button
 * hides it for good in this browser and gives the focus to the load card.
 * When the three steps are done it does not close: it folds to one row with
 * the next steps (docs/09 section 2): check the tolerance (optimize over the
 * band with a measured load), make it buildable, or More, the workflows in
 * Learn. It never sits over the chart.
 */
export function StartGuide({ onAutoMatch }: StartGuideProps) {
  const design = useDesignStore((s) => s.design);
  const createdLoad = useDesignStore((s) => s.createdLoad);
  const visible = useStartGuideVisible();
  const hints = pointerHints(useCoarsePointer());
  const vswrLimit = designVswrLimit(design);
  const done = startSteps(design, createdLoad);
  // Folded once matched: Zin on the target now (Z0 while none is typed), not only a part added.
  const complete = done.load && isMatched(design, vswrLimit);
  // The usage counts of the guide (docs/10 section 1.3): each at most a few times a page load.
  useEffect(() => {
    if (!visible) return;
    track('guide', 'shown');
  }, [visible]);
  useEffect(() => {
    if (visible && done.load) track('guide', 'step1');
  }, [visible, done.load]);
  useEffect(() => {
    if (visible && done.target) track('guide', 'step2');
  }, [visible, done.target]);
  useEffect(() => {
    if (visible && done.match) track('guide', 'step3');
  }, [visible, done.match]);
  useEffect(() => {
    if (visible && complete) track('guide', 'matched');
  }, [visible, complete]);
  if (!visible) return null;
  const closeButton = (
    <IconButton
      size="sm"
      className="start-guide-close"
      icon={<IconClose size={13} />}
      label="Close the start guide"
      title="Hide the guide; Help shows it again"
      onClick={() => {
        track('guide', 'closed');
        useShell.getState().closeGuide();
        // The guide goes from under the focus: the load card below it takes it.
        if (!focusCard('.card.load')) focusQuietly(document.querySelector<HTMLElement>('main'));
      }}
    />
  );
  if (complete) {
    const measured = hasMeasuredLoad(design);
    return (
      <section className="card start-guide complete" aria-label="Start guide">
        <div className="row">
          <span className="guide-done" role="status">
            <span aria-hidden="true">✓</span> Matched.
          </span>
          {closeButton}
        </div>
        <div className="small muted">
          VSWR below {fmtSig(vswrLimit)} at {fmtFrequency(design.frequency)} towards{' '}
          {design.target ? `${fmtComplex(design.target)} Ω` : 'Z0'}.
        </div>
        <div className="row guide-next">
          {measured ? (
            <Button
              size="sm"
              onClick={() => tourUi.openTool('optimize')}
              title="Open Optimize band: refine the values for the lowest worst VSWR over the measured band"
            >
              Optimize over the band
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                const store = useDesignStore.getState();
                const t = toleranceSettings(store.design);
                if (!t.overBand && store.design.sweep.enabled) {
                  store.setTolerance({ overBand: true });
                }
                tourUi.openTool('montecarlo');
              }}
              title="Open Tolerance: how many boards pass when every part is off by its tolerance"
            >
              Check tolerance
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => useTourStore.getState().startWorkflow('buildable', { keep: true })}
            title="Start the workflow: realize, packages, the board, the BOM and the report"
          >
            Make it buildable
          </Button>
          <Button
            size="sm"
            variant="quiet"
            onClick={() => fileShortcuts.current?.learnMenu?.(LEARN_WORKFLOWS)}
            title="The guided workflows, in Learn"
          >
            More…
          </Button>
        </div>
      </section>
    );
  }
  const steps = [
    {
      key: 'load',
      done: done.load,
      title: 'Set the load',
      text: 'Enter R and X in the load card or open a measurement.',
      action: 'Load',
      label: 'Go to the load fields',
      run: () => focusCard('.card.load'),
    },
    {
      key: 'target',
      // The default target is already usable. Keep it linked when the user skips editing.
      done: done.load || done.target,
      title: design.target
        ? `Target ${fmtComplex(design.target)} Ω`
        : `Target Z0 (${fmtSig(design.z0)} Ω)`,
      text: '',
      action: 'Edit',
      label: 'Go to the target card',
      run: () => focusCard('.card.target'),
    },
    {
      key: 'match',
      done: complete,
      title: 'Match',
      text: done.match
        ? `Adjust the parts for VSWR below ${fmtSig(vswrLimit)} towards the target at ${fmtFrequency(design.frequency)}.`
        : hints.startMatch,
      action: 'Auto match',
      label: 'Open Auto match',
      run: () => {
        onAutoMatch();
        // The panel renders with the next commit: the focus moves into it then.
        setTimeout(focusToolPanel, 0);
      },
    },
  ] as const;
  // The first step not yet done is the open one.
  const open = steps.findIndex((s) => !s.done);

  return (
    <section className="card start-guide" aria-label="Start guide">
      <div className="row">
        <strong className="name">Start a match</strong>
        <span className="muted small">
          {steps.filter((s) => s.done).length} of {steps.length} done
        </span>
        {closeButton}
      </div>
      <ol className="start-steps">
        {steps.map((s, i) => (
          <li
            key={s.key}
            className={`${s.done ? 'done' : ''}${i === open ? ' open' : ''}`}
            data-step={s.key}
          >
            <span className="step-mark" aria-hidden="true">
              {s.done ? '✓' : i + 1}
            </span>
            <span className="step-text">
              <span className="step-title">
                {s.title}
                {s.done && <span className="visually-hidden">, done</span>}
              </span>
              {i === open && <span className="muted small">{s.text}</span>}
              {i === open && s.key === 'load' && (
                <span className="step-extra">
                  <Button size="sm" onClick={() => fileShortcuts.current?.open()}>
                    Open a measured file…
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    onClick={() => openSample('antenna')}
                    title="A synthetic 2.4 GHz antenna, 101 rows from 2.2 to 2.7 GHz, opened as a file of yours would be"
                  >
                    Try a sample antenna
                  </Button>
                </span>
              )}
            </span>
            <Button
              size="sm"
              variant={i === open && s.key === 'match' ? 'primary' : 'secondary'}
              onClick={s.run}
              aria-label={s.label}
            >
              {s.action}
            </Button>
          </li>
        ))}
      </ol>
    </section>
  );
}
