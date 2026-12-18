import { useLayoutEffect, useRef, useState } from 'react';
import type { LayoutKind } from '../lib/layout';
import { capturePointer, useCoarsePointer } from '../lib/pointer';

const key = 'smithonline.paneWidth';
function savedWidth() {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n >= 280 ? n : null;
  } catch {
    return null;
  }
}

function paneBounds(layout: LayoutKind, width: number, tool: boolean) {
  const wide = layout === 'wide';
  const tablet = layout === 'tablet';
  const min = tablet ? 280 : 288;
  const max = Math.max(min, Math.min(800, width - (tablet ? 0 : wide ? 300 : 248) - 400));
  const normal = tablet ? Math.round(width * 0.4) : wide ? 360 : 288;
  const auto = tool ? Math.max(normal, tablet ? 360 : 440) : normal;
  return { min, max, auto: Math.min(auto, max) };
}

/** A separate grid item shares the column's left edge. Only this control
 * renders during a drag. The existing panel and chart keep their focus. */
export function PaneDivider({ layout, tool }: { layout: LayoutKind; tool: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const coarse = useCoarsePointer();
  const drag = useRef<{ id: number; x: number; start: number; old: number | null } | null>(null);
  const [viewport, resize] = useState(() => window.innerWidth);
  const [preferred, setWidth] = useState(savedWidth);
  const { min, max, auto } = paneBounds(layout, viewport, tool);
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const width = clamp(preferred ?? auto);
  useLayoutEffect(() => {
    const sync = () => resize(window.innerWidth);
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);
  useLayoutEffect(() => {
    const parent = ref.current?.parentElement;
    parent?.style.setProperty('--side-width', width + 'px');
    return () => {
      parent?.style.removeProperty('--side-width');
    };
  }, [width]);
  function commit(n: number | null) {
    const value = n === null ? null : clamp(n);
    setWidth(value);
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(value));
    } catch {
      /* A browser may disable persistence. */
    }
  }
  const cancel = () => {
    if (drag.current) setWidth(drag.current.old);
    drag.current = null;
  };
  return (
    <div
      ref={ref}
      className="pane-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize right panel"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={width + ' pixels'}
      tabIndex={0}
      title={
        coarse
          ? 'Drag to resize the right panel. Double-tap to reset.'
          : 'Drag to resize the right panel. Double-click or press Enter to reset.'
      }
      onDoubleClick={() => commit(null)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 12;
        switch (e.key) {
          case 'ArrowLeft':
            commit(width + step);
            break;
          case 'ArrowRight':
            commit(width - step);
            break;
          case 'Home':
            commit(min);
            break;
          case 'End':
            commit(max);
            break;
          case 'Enter':
            commit(null);
            break;
          case 'Escape':
            cancel();
            break;
          default:
            return;
        }
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        drag.current = { id: e.pointerId, x: e.clientX, start: width, old: preferred };
        capturePointer(e.currentTarget, e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d && d.id === e.pointerId) setWidth(clamp(d.start + d.x - e.clientX));
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        drag.current = null;
        if (d.x !== e.clientX) commit(d.start + d.x - e.clientX);
        else setWidth(d.old);
      }}
      onLostPointerCapture={cancel}
      onPointerCancel={cancel}
    />
  );
}
