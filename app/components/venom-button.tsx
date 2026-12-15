"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useRef } from "react";
import { useReducedMotion } from "./use-reduced-motion";

const REACH = 87;
const RELEASE = 159;
const PAD = RELEASE + 16;
const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));

// Nearest point on the pill, including the two semicircular ends.
function rim(x: number, y: number, width: number, r: number) {
  const cx = clamp(x, r, width - r);
  const d = Math.hypot(x - cx, y - r);
  const nx = d ? (x - cx) / d : 0, ny = d ? (y - r) / d : 1;
  return { x: cx + nx * r, y: r + ny * r, nx, ny, gap: d - r, width, r };
}

// A pair of smooth, concave sides joins the pill to a bead at the pointer.
// The neck thins as the same volume of material is pulled over a longer span.
function bridge(ctx: CanvasRenderingContext2D, base: ReturnType<typeof rim>, x: number, y: number,
  size: number, bend: number, reach: number) {
  const dx = x - base.x, dy = y - base.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.5) return;
  const ux = dx / length, uy = dy / length;
  const neck = size * clamp(Math.sqrt(75 / length), 0.58, 1.85);
  const foot = Math.min(7 + size * 6, 4 + length * 0.5);
  const bead = Math.min(5, size * 1.6 + 0.7 + (1 - reach) * 2);
  const mx = base.x + dx / 2 - uy * bend, my = base.y + dy / 2 + ux * bend;
  const { nx, ny } = base;
  ctx.beginPath();
  for (const side of [1, -1]) {
    // Follow the actual edge even when the pull rounds the end of the pill.
    const edge = rim(base.x - ny * side * foot, base.y + nx * side * foot, base.width, base.r);
    const ax = edge.x - edge.nx, ay = edge.y - edge.ny;
    const bx = base.x - ny * side * neck, by = base.y + nx * side * neck;
    const cx = mx - uy * side * neck, cy = my + ux * side * neck;
    const tx = x - uy * side * bead, ty = y + ux * side * bead;
    const ex = x - dx * 0.08 - uy * side * neck, ey = y - dy * 0.08 + ux * side * neck;
    if (side === 1) {
      ctx.moveTo(ax, ay);
      ctx.bezierCurveTo(bx, by, cx - dx * 0.29, cy - dy * 0.29, cx, cy);
      ctx.bezierCurveTo(cx + dx * 0.29, cy + dy * 0.29, ex, ey, tx, ty);
    } else {
      ctx.lineTo(tx, ty);
      ctx.bezierCurveTo(ex, ey, cx + dx * 0.29, cy + dy * 0.29, cx, cy);
      ctx.bezierCurveTo(cx - dx * 0.29, cy - dy * 0.29, bx, by, ax, ay);
    }
  }
  ctx.closePath();
  ctx.moveTo(x + bead, y);
  ctx.arc(x, y, bead, 0, -2 * Math.PI, true);
  ctx.fill();
  return { x: mx, y: my };
}

export function VenomButton({ sending }: { sending: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const layer = canvas.current;
    const button = layer?.parentElement;
    const ctx = layer?.getContext("2d");
    if (!layer || !button || !ctx || reduced || sending) return;

    // The outer threads slip first. The thicker core holds on for the full pull.
    const strands = [
      { offset: 0, size: 2.45, rate: 10, limit: RELEASE },
      { offset: -31, size: 1.25, rate: 7, limit: 140 },
      { offset: 21, size: 1.05, rate: 12, limit: 127 },
      { offset: -56, size: 0.46, rate: 4, limit: 118 },
      { offset: -14, size: 0.55, rate: 15, limit: 108, join: 0 },
      { offset: 46, size: 0.68, rate: 6, limit: 114, join: 2 },
    ].map(config => ({
      ...config, x: 0, y: 0, tipX: 0, tipY: 0,
      middle: undefined as ReturnType<typeof bridge>,
      attached: false, reach: 0, velocity: 0, bend: 0, swing: 0,
    }));
    let clientX = 0, clientY = 0, frame = 0, last = 0;
    let tracking = false;
    const draw = (now: number) => {
      frame = 0;
      const dt = clamp((now - last) / 1000, 1 / 240, 0.05);
      last = now;
      const { width, height, top, left } = button.getBoundingClientRect();
      const x = clientX - left, y = clientY - top;
      const ratio = Math.min(2.5, window.devicePixelRatio);
      const w = Math.ceil((width + PAD * 2) * ratio);
      const h = Math.ceil((height + PAD * 2) * ratio);
      if (layer.width !== w || layer.height !== h) {
        layer.width = w;
        layer.height = h;
      }
      ctx.setTransform(ratio, 0, 0, ratio, PAD * ratio, PAD * ratio);
      ctx.clearRect(-PAD, -PAD, w / ratio, h / ratio);
      ctx.fillStyle = getComputedStyle(button).backgroundColor;

      const r = height / 2;
      const edge = rim(x, y, width, r);
      if (edge.gap > RELEASE) tracking = false;
      const steps = Math.max(1, Math.ceil(dt * 120));
      const step = dt / steps;
      let moving = false;
      for (const s of strands) {
        // The grip sticks to the cursor, while the roots creep along the rim.
        const anchor = rim(edge.x - edge.ny * s.offset, edge.y + edge.nx * s.offset, width, r);
        const fresh = s.reach === 0;
        const follow = fresh ? 1 : 1 - Math.exp(-dt * s.rate);
        if (fresh || s.attached) {
          s.x += (anchor.x - s.x) * follow;
          s.y += (anchor.y - s.y) * follow;
        }
        const base = rim(s.x, s.y, width, r);
        const distance = Math.hypot(x - base.x, y - base.y);
        // Two short filaments feed into the stretched body of a neighbouring
        // strand. Their junctions move with that strand as it bends.
        const parent = s.join === undefined ? null : strands[s.join];
        s.attached = tracking && edge.gap > -4 && (!parent || parent.attached) &&
          distance < (s.attached ? s.limit : Math.min(108, s.limit - 5));
        if (s.attached) {
          s.tipX = parent?.middle?.x ?? x;
          s.tipY = parent?.middle?.y ?? y;
        } else if (fresh) continue;

        // Damped springs for extension and sideways motion. On release the
        // tip retracts toward its own root, carrying the bead back with it.
        const dx = s.tipX - base.x, dy = s.tipY - base.y;
        const length = Math.max(1, Math.hypot(dx, dy));
        const slack = 1 - clamp(length / s.limit);
        const bow = ((dx * base.ny - dy * base.nx) * 0.29 + dx / length * 7) * Math.sqrt(slack);
        const force = s.attached ? 17 + s.rate : 24;
        for (let i = 0; i < steps; i++) {
          s.velocity += ((Number(s.attached) - s.reach) * force * force - 1.5 * force * s.velocity) * step;
          s.reach += s.velocity * step;
          s.swing += ((bow - s.bend) * 360 - 23 * s.swing) * step;
          s.bend += s.swing * step;
        }
        if (!s.attached && s.reach < 0.006) {
          s.reach = s.velocity = s.swing = s.bend = 0;
          continue;
        }
        const reach = clamp(s.reach);
        const bend = clamp(s.bend, -length * 0.27, length * 0.27) * reach;
        s.middle = bridge(ctx, base, base.x + dx * reach, base.y + dy * reach, s.size, bend, reach);
        moving ||= !s.attached || Math.abs(s.velocity) > 0.01 || Math.abs(s.swing) > 0.1 ||
          Math.hypot(anchor.x - s.x, anchor.y - s.y) > 0.1;
      }
      if (moving) frame = requestAnimationFrame(draw);
    };
    const schedule = () => {
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(draw);
    };
    const release = () => {
      if (!tracking) return;
      tracking = false;
      schedule();
    };
    const move = (event: PointerEvent) => {
      const rect = button.getBoundingClientRect();
      if (!rect.width) return;
      const gap = rim(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height / 2).gap;
      if (gap > (tracking ? RELEASE : REACH)) return release();
      tracking = true;
      clientX = event.clientX;
      clientY = event.clientY;
      schedule();
    };
    const scroll = () => { if (tracking) schedule(); };
    const up = (event: PointerEvent) => { if (event.pointerType !== "mouse") release(); };
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", release);
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("blur", release);
    window.addEventListener("pointerdown", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", release);
    return () => {
      cancelAnimationFrame(frame);
      ctx.resetTransform();
      ctx.clearRect(0, 0, layer.width, layer.height);
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", release);
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("blur", release);
      window.removeEventListener("pointerdown", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", release);
    };
  }, [reduced, sending]);

  return (
    <button className="venom-button" type="submit" disabled={sending}>
      <canvas ref={canvas} style={{ inset: -PAD, width: `calc(100% + ${2 * PAD}px)`, height: `calc(100% + ${2 * PAD}px)` }} aria-hidden="true" />
      <span>{sending ? <>Sending <LoaderCircle className="spin" size={17} aria-hidden="true" /></> : "Send message"}</span>
    </button>
  );
}
