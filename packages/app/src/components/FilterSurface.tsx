import { Button } from './ui/Button';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cabs, complex, lcMagnitudeDb, type LcFilter } from '@smithonline/core';
import { fmtFrequency, fmtSig } from '../lib/format';

const W = 550,
  H = 280;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const initial = { yaw: -0.62, tilt: 0.51 };

function surface(filter: LcFilter) {
  const roots = [...filter.poles, ...filter.zeros];
  const range = Math.max(1, ...roots.map(cabs)) * 1.35;
  // Include the singularities and the imaginary axis even on a narrow filter.
  const axis = (key: 're' | 'im') =>
    [
      ...new Set([
        ...Array.from({ length: 61 }, (_, i) => ((i - 30) * range) / 30),
        ...roots.map((p) => p[key]),
        0,
      ]),
    ]
      .sort((a, b) => a - b)
      .filter((v, i, arr) => i === 0 || v - arr[i - 1]! > 1e-12 * range);
  const xs = axis('re'),
    ys = axis('im');
  const sample = (x: number, y: number) => {
    const db = clamp(lcMagnitudeDb(filter, complex(x, y)), -60, 30);
    return { x: x / range, y: y / range, z: (db + 60) / 90 };
  };
  const grid = xs.map((x) => ys.map((y) => sample(x, y)));
  const trace = [
    ...new Set([...ys, ...Array.from({ length: 501 }, (_, i) => ((i - 250) * range) / 250)]),
  ]
    .sort((a, b) => a - b)
    .map((y) => sample(0, y));
  return { grid, trace, range };
}

// Orthographic projection of the complex frequency plane. Depth ordering and
// the mesh are recomputed on rotation, while the RF samples stay unchanged.
function render(canvas: HTMLCanvasElement, mesh: ReturnType<typeof surface>, view: typeof initial) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { yaw, tilt } = view;
  const a = Math.cos(yaw),
    b = Math.sin(yaw),
    c = Math.cos(tilt),
    s = Math.sin(tilt);
  // Fit the whole box as the user tilts it, including the floor at -60 dB.
  const half = Math.min(170, (133 - 64 * c) / (s * (Math.abs(a) + Math.abs(b))));
  const depth = (x: number, y: number) => x * b + y * a;
  const project = ({ x, y, z }: { x: number; y: number; z: number }) => ({
    u: W / 2 + half * (x * a - y * b),
    v: H / 2 + half * s * depth(x, y) + (0.5 - z) * 128 * c,
    d: depth(x, y),
    z,
  });
  ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.lineWidth = 1;
  for (let i = -5; i <= 5; i++) {
    const v = i / 5;
    ctx.strokeStyle = i === 0 ? '#6d92ad' : '#244059';
    ctx.beginPath();
    for (const [x, y, xx, yy] of [
      [-1, v, 1, v],
      [v, -1, v, 1],
    ] as const) {
      const p = project({ x, y, z: 0 }),
        q = project({ x: xx, y: yy, z: 0 });
      ctx.moveTo(p.u, p.v);
      ctx.lineTo(q.u, q.v);
    }
    ctx.stroke();
  }
  const grid = mesh.grid.map((row) => row.map(project));
  const faces = [];
  for (let i = 1; i < grid.length; i++) {
    const r0 = grid[i - 1]!,
      r1 = grid[i]!;
    for (let j = 1; j < r0.length; j++) {
      const p = r0[j - 1]!,
        q = r1[j - 1]!,
        r = r1[j]!,
        t = r0[j]!;
      faces.push({ p, q, r, t, depth: (p.d + r.d) / 2, wire: i % 3 === 0 || j % 3 === 0 });
    }
  }
  faces.sort((u, v) => u.depth - v.depth);
  for (const { p, q, r, t, wire } of faces) {
    const z = (p.z + q.z + r.z + t.z) / 4;
    const light = clamp(19 + 34 * z + (r.z - p.z) * 45, 14, 74);
    const color = `hsl(${z < 0.69 ? 252 - 125 * z : 166 - (z - 0.69) * 462} 72% ${light}%)`;
    ctx.beginPath();
    ctx.moveTo(p.u, p.v);
    ctx.lineTo(q.u, q.v);
    ctx.lineTo(r.u, r.v);
    ctx.lineTo(t.u, t.v);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 0.75;
    ctx.strokeStyle = wire ? 'rgba(146,220,255,.32)' : color;
    ctx.stroke();
  }
  ctx.beginPath();
  mesh.trace.forEach((m, i) => {
    const p = project(m);
    if (i === 0) ctx.moveTo(p.u, p.v);
    else ctx.lineTo(p.u, p.v);
  });
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#08244488';
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#f4ffff';
  ctx.stroke();
  ctx.font = '12px monospace';
  ctx.fillStyle = '#bed8ee';
  ctx.fillText(`s / ω₀   ±${fmtSig(mesh.range, 3)}`, 14, 20);
  ctx.font = 'bold 13px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const point of [
    { x: 1, y: 0, label: 'σ' },
    { x: 0, y: 1, label: 'jω' },
  ]) {
    const p = project({ ...point, z: 0 });
    const origin = project({ x: 0, y: 0, z: 0 });
    const x = clamp(p.u + (p.u - origin.u) * 0.18, 28, W - 28),
      y = clamp(p.v + (p.v - origin.v) * 0.2, 12, H - 12);
    ctx.strokeStyle = '#041424';
    ctx.lineWidth = 4;
    ctx.strokeText(point.label, x, y);
    ctx.fillStyle = '#e6faff';
    ctx.fillText(point.label, x, y);
  }
}

export function FilterSurface({ filter }: { readonly filter: LcFilter }) {
  const mesh = useMemo(() => surface(filter), [filter]);
  const [view, setView] = useState(initial);
  const drag = useRef<{ x: number; y: number; view: typeof initial } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current) render(canvas.current, mesh, view);
  }, [mesh, view]);
  return (
    <>
      <div className="lc-readings">
        <strong>|S21(s)|</strong>
        <span>f₀ {fmtFrequency(filter.ladder.frequency)}</span>
        <span>
          −60 <span className="lc-scale" /> +30 dB
        </span>
      </div>
      <canvas
        className="lc-plot lc-surface"
        width={W * 2}
        height={H * 2}
        ref={canvas}
        role="img"
        aria-label="Rotatable complex-frequency magnitude surface, clipped from minus 60 to plus 30 dB"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, view };
        }}
        onPointerMove={(e) => {
          const p = drag.current;
          if (!p) return;
          setView({
            yaw: p.view.yaw + (e.clientX - p.x) * 0.012,
            tilt: clamp(p.view.tilt + (e.clientY - p.y) * 0.007, 0.18, 1.25),
          });
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      />
      <div className="lc-plotfoot">
        <label>
          Rotate
          <input
            type="range"
            min={-180}
            max={180}
            step={1}
            value={Math.round((Math.atan2(Math.sin(view.yaw), Math.cos(view.yaw)) * 180) / Math.PI)}
            onChange={(e) => setView({ ...view, yaw: (Number(e.target.value) * Math.PI) / 180 })}
          />
        </label>
        <label>
          Tilt
          <input
            type="range"
            min={0.18}
            max={1.25}
            step={0.01}
            value={view.tilt}
            onChange={(e) => setView({ ...view, tilt: Number(e.target.value) })}
          />
        </label>
        <Button size="sm" onClick={() => setView(initial)}>
          Reset
        </Button>
      </div>
    </>
  );
}
