"use client";

import { useEffect, useRef } from "react";

/** The line starts under the first project and ends at the contact heading. */
const START = ".work";
const END = "#contact";
/** Where the head of the line sits in the viewport while scrolling, as a fraction of its height. */
const HEAD_AT = 0.62;
/** Length of the bright stretch just behind the head, in pixels. */
const TAIL = 420;
/** Points worked out along each curve of the route. */
const PER_CURVE = 32;

const clampUnit = (value: number) => Math.min(1, Math.max(0, value));

/** The last index whose value is at or below `value`, in a list that never decreases. */
function below(list: Float32Array, value: number) {
  let low = 0;
  let high = list.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (list[middle] <= value) low = middle;
    else high = middle;
  }
  return low;
}

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One long line that winds down the page behind the content and draws itself
 * as you scroll, its bright head chasing a point a little below the middle of
 * the screen. The whole route stays faintly visible ahead of it.
 *
 * Under reduced motion it is drawn in full and holds still.
 */
export function ScrollLine() {
  const svg = useRef<SVGSVGElement>(null);
  const route = useRef<SVGPathElement>(null);
  const drawn = useRef<SVGPathElement>(null);
  const tail = useRef<SVGPathElement>(null);
  const head = useRef<SVGGElement>(null);

  useEffect(() => {
    const box = svg.current;
    const paths = [route.current, drawn.current, tail.current];
    const dot = head.current;
    const host = box?.parentElement;
    if (!box || !dot || !host || paths.some((path) => !path)) return;
    const [, done, bright] = paths as SVGPathElement[];
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");

    let total = 0;
    let xs = new Float32Array(0);
    let ys = new Float32Array(0);
    let keys = new Float32Array(0);
    let lens = new Float32Array(0);
    let current = 0;
    let frame = 0;
    let hostTop = 0;

    /** Lays the route out from where the sections are now. */
    const build = () => {
      const first = document.querySelector<HTMLElement>(START);
      const last = document.querySelector<HTMLElement>(END);
      if (!first || !last) return;
      const hostRect = host.getBoundingClientRect();
      hostTop = hostRect.top + window.scrollY;
      const width = host.clientWidth;
      const height = host.offsetHeight;
      const top = first.getBoundingClientRect().top - hostRect.top + 24;
      const bottom = last.getBoundingClientRect().top - hostRect.top + Math.min(last.offsetHeight * 0.42, window.innerHeight * 0.4);
      box.setAttribute("viewBox", `0 0 ${width} ${height}`);

      // Stops at uneven spacing that swing unevenly from side to side, with now and then a loop.
      // Seeded, so the route is the same on every visit.
      const rand = random(17);
      const swing = width * (width > 720 ? 0.44 : 0.4);
      const points: Array<[number, number]> = [[width / 2, top]];
      let y = top;
      let side = rand() > 0.5 ? 1 : -1;
      let sinceLoop = 0;
      while (y < bottom) {
        y = Math.min(bottom, y + window.innerHeight * (0.3 + rand() * 0.5));
        side = rand() > 0.22 ? -side : side;
        // Eases back to the middle for the last stretch.
        const edge = Math.min(1, (bottom - y) / (window.innerHeight * 0.5));
        const x = width / 2 + side * swing * (0.35 + rand() * 0.65) * edge;
        points.push([x, y]);
        sinceLoop += 1;
        if (sinceLoop > 2 && edge > 0.9 && rand() > 0.55 && y < bottom - window.innerHeight) {
          // A loop: around a circle beside the stop and back through it.
          const r = Math.min(width * 0.12, 120) * (0.7 + rand() * 0.5);
          const turn = -side;
          for (let step = 1; step <= 5; step += 1) {
            const angle = (step / 6) * Math.PI * 2;
            points.push([x + Math.sin(angle) * r * turn, y + r - Math.cos(angle) * r]);
          }
          points.push([x - turn * r * 0.2, y + r * 2.5]);
          y += r * 2.5;
          sinceLoop = 0;
        }
      }
      // Catmull-Rom through the stops, as cubic curves. The points along them are worked out here
      // from the curves themselves: asking the browser for each one (getPointAtLength) stalls the page.
      const round = (value: number) => Math.round(value * 10) / 10;
      let d = `M${round(points[0][0])} ${round(points[0][1])}`;
      const along: number[] = [points[0][0], points[0][1], 0];
      let length = 0;
      for (let index = 0; index < points.length - 1; index += 1) {
        const p0 = points[Math.max(0, index - 1)];
        const p1 = points[index];
        const p2 = points[index + 1];
        const p3 = points[Math.min(points.length - 1, index + 2)];
        const c1x = round(p1[0] + (p2[0] - p0[0]) / 6);
        const c1y = round(p1[1] + (p2[1] - p0[1]) / 6);
        const c2x = round(p2[0] - (p3[0] - p1[0]) / 6);
        const c2y = round(p2[1] - (p3[1] - p1[1]) / 6);
        const ax = round(p1[0]);
        const ay = round(p1[1]);
        const bx = round(p2[0]);
        const by = round(p2[1]);
        d += `C${c1x} ${c1y} ${c2x} ${c2y} ${bx} ${by}`;
        for (let step = 1; step <= PER_CURVE; step += 1) {
          const t = step / PER_CURVE;
          const m = 1 - t;
          const x = m * m * m * ax + 3 * m * m * t * c1x + 3 * m * t * t * c2x + t * t * t * bx;
          const y = m * m * m * ay + 3 * m * m * t * c1y + 3 * m * t * t * c2y + t * t * t * by;
          length += Math.hypot(x - along[along.length - 3], y - along[along.length - 2]);
          along.push(x, y, length);
        }
      }
      for (const path of paths as SVGPathElement[]) path.setAttribute("d", d);

      // Matched to the browser's own length, which the dashes use.
      total = done.getTotalLength();
      const scale = length > 0 ? total / length : 1;
      const samples = along.length / 3;
      xs = new Float32Array(samples);
      ys = new Float32Array(samples);
      lens = new Float32Array(samples);
      keys = new Float32Array(samples);
      for (let index = 0; index < samples; index += 1) {
        xs[index] = along[index * 3];
        ys[index] = along[index * 3 + 1];
        lens[index] = along[index * 3 + 2] * scale;
        // Loops climb back up for a moment, so scroll is matched against the lowest point reached so far.
        keys[index] = index ? Math.max(keys[index - 1], ys[index]) : ys[index];
      }
      done.style.strokeDasharray = `${total} ${total}`;
      current = Math.min(current, total);
      paint();
    };

    /** How far along the route the head should be for the current scroll. */
    const target = () => {
      if (still.matches) return total;
      const y = window.scrollY + window.innerHeight * HEAD_AT - hostTop;
      const last = keys.length - 1;
      if (last < 1 || y <= keys[0]) return 0;
      if (y >= keys[last]) return total;
      const low = below(keys, y);
      const t = (y - keys[low]) / Math.max(0.001, keys[low + 1] - keys[low]);
      return lens[low] + (lens[low + 1] - lens[low]) * t;
    };

    const paint = () => {
      if (!total || lens.length < 2) return;
      done.style.strokeDashoffset = `${total - current}`;
      const tailLength = Math.min(TAIL, current);
      bright.style.strokeDasharray = `0 ${current - tailLength} ${tailLength} ${total}`;
      const index = Math.min(lens.length - 2, below(lens, current));
      const t = clampUnit((current - lens[index]) / Math.max(0.001, lens[index + 1] - lens[index]));
      const x = xs[index] + (xs[index + 1] - xs[index]) * t;
      const y = ys[index] + (ys[index + 1] - ys[index]) * t;
      dot.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      dot.style.opacity = !still.matches && current > 2 && current < total - 2 ? "1" : "0";
    };

    // The head eases after its target, so it trails the scroll a little and catches up.
    const tick = () => {
      frame = 0;
      const goal = target();
      current += (goal - current) * 0.14;
      if (Math.abs(goal - current) < 0.4) current = goal;
      paint();
      if (current !== goal) frame = window.requestAnimationFrame(tick);
    };
    const wake = () => {
      if (!frame) frame = window.requestAnimationFrame(tick);
    };

    let rebuild = 0;
    const sized = new ResizeObserver(() => {
      window.clearTimeout(rebuild);
      rebuild = window.setTimeout(() => {
        build();
        wake();
      }, 160);
    });
    sized.observe(host);
    build();
    current = target();
    paint();
    window.addEventListener("scroll", wake, { passive: true });
    still.addEventListener("change", wake);

    return () => {
      sized.disconnect();
      window.clearTimeout(rebuild);
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", wake);
      still.removeEventListener("change", wake);
    };
  }, []);

  return (
    <svg className="scroll-line" ref={svg} aria-hidden="true" focusable="false" preserveAspectRatio="none">
      <path className="scroll-line-route" ref={route} />
      <path className="scroll-line-drawn" ref={drawn} />
      <path className="scroll-line-tail" ref={tail} />
      <g className="scroll-line-head" ref={head}>
        <circle className="scroll-line-ring" r="22" />
        <circle r="7.5" />
      </g>
    </svg>
  );
}
