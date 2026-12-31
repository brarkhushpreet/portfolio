import type { SculptureFrame } from "./particle-sculpture";

/**
 * A folded strip in 3D. Both renderers use the same material coordinates:
 * horizontal position follows a thread, vertical position picks a thread.
 * These also become the texture coordinates of the first project.
 */
export const STEPS = 160;
export const STRANDS = 112;

function smooth(start: number, end: number, value: number) {
  const t = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

/** Project a few front fibres over the type, following the renderer's actual
 * surface (including tension from a pointer or a tap) in either engine. */
export function createThreadTrace(svg: SVGSVGElement) {
  const [fibres, signal] = svg.querySelectorAll("path");
  const light = svg.querySelector("linearGradient")!;
  const spark = svg.querySelector("g")!;
  const rows = [17, 14, 8, 0];
  let lastX = 0;
  let attention = 0;
  let position = 0.5;

  return (points: Float32Array, frame: SculptureFrame, time: number) => {
    if (frame.gather >= 0.22) return;
    const { centreX, centreY, unit, yaw, pitch, launch } = frame;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const open = smooth(0, 0.86, launch);
    // A moving pointer steers the light along its thread. At rest it drifts back
    // into the current, without snapping to the other side of the surface.
    if (frame.pointerX !== lastX) attention = frame.pointerIn;
    lastX = frame.pointerX;
    const drift = 0.5 + 0.34 * Math.sin(time * 0.52);
    const target = Math.max(0.08, Math.min(0.92, 0.5 + (lastX - centreX) / (2 * frame.span * unit)));
    position += (drift + (target - drift) * attention - position) * (1 - Math.exp(-frame.delta * 8));
    attention *= Math.exp(-frame.delta * 1.6);
    const head = (0.5 + (position - 0.5) * open) * (STEPS - 1);
    const next = Math.ceil(head);
    let lines = "";
    for (const row of rows) {
      if (row !== rows[0] && launch < 0.08) break;
      let line = "";
      let prevX = 0, prevY = 0;
      for (let i = 0; i < STEPS; i++) {
        const at = (row * STEPS + i) * 4;
        const x = points[at], y = points[at + 1], z = points[at + 2];
        const depth = z * cy - x * sy;
        const k = unit * 2400 / (2400 - (y * sp + depth * cp) * unit);
        const px = centreX + (x * cy + z * sy) * k;
        const py = centreY - (y * cp - depth * sp) * k;
        line += (i ? "L" : "M") + px.toFixed(1) + " " + py.toFixed(1);
        if (row === rows[0] && i === next) {
          const t = head - i + 1;
          const sx = prevX + (px - prevX) * t;
          const range = 16 + unit * 1.45 * open;
          spark.setAttribute("transform", `translate(${sx} ${prevY + (py - prevY) * t})`);
          spark.removeAttribute("visibility");
          light.setAttribute("x1", String(sx - range));
          light.setAttribute("x2", String(sx + range));
        }
        prevX = px;
        prevY = py;
      }
      if (row === rows[0]) signal.setAttribute("d", line);
      lines += line;
    }
    fibres.setAttribute("d", lines);
  };
}

export function createRibbon() {
  const data = new Float32Array(STEPS * STRANDS * 4);
  const rows = Array.from({ length: STRANDS }, (_, i) => {
    const v = 1 - 2 * i / (STRANDS - 1);
    const hem = Math.abs(v) ** 12;
    const fibre = 0.87 + 0.13 * Math.sin(i * 2.17) + (i % 13 === 0 ? 0.24 : 0);
    return { v, hem, fibre, arc: v * v - 0.32, sin: Math.sin(v * 5.6), cos: Math.cos(v * 5.6) };
  });
  let pointerX = 0;
  let pointerY = 0;
  let pulseX = 0;
  let age = Infinity;

  const sample = (time: number, frame: SculptureFrame) => {
    const { span, gather, unit } = frame;
    const reach = Math.max(1, span * unit);
    const ease = 1 - Math.exp(-frame.delta * 7);
    pointerX += ((frame.pointerX - frame.centreX) / reach - pointerX) * ease;
    pointerY += ((frame.centreY - frame.pointerY) / Math.max(1, unit) - pointerY) * ease;
    age += frame.delta;

    const wind = 0.32 * Math.sin(time * 0.43) + 0.12 * Math.sin(time * 0.81);
    const twist = 0.68 * Math.sin(time * 0.39 + 0.48);
    const free = 1 - smooth(0.08, 0.77, gather);
    const touch = frame.pointerIn * free;
    for (let i = 0; i < STEPS; i++) {
      const s = i / (STEPS - 1);
      const u = 2 * s - 1;
      const envelope = Math.exp(-2.35 * u * u);
      const crest = 4.74 * u - 0.06 + wind;
      const fold = 4.36 * u - 0.68 + twist;
      const x = u - 0.046 * envelope * Math.sin(crest);
      const y = (0.93 + 0.4 * envelope) * Math.sin(crest) + 0.24 * u + 0.1 * Math.sin(9 * u - time * 0.56);
      const z = 0.92 * Math.cos(crest - 0.16);
      const dx = 0.107 * Math.cos(fold + 0.24) * envelope;
      const dy = 0.94 * Math.sin(fold);
      const dz = 1.46 * Math.cos(fold);
      const curl = 0.67 * Math.cos(fold + 0.23);
      const a = Math.sin(6.7 * u - time * 0.94);
      const b = Math.cos(6.7 * u - time * 0.94);

      // Local tension under the pointer. A tap sends two damped crests away
      // from the point of contact, measured along the fabric.
      const near = touch * Math.exp(-26 * (x - pointerX) ** 2 - 0.28 * (y - pointerY) ** 2);
      const distance = Math.abs(x - (pulseX - frame.centreX) / reach);
      const wave = age < 2.4 ? (distance - age * 1.24) * 8 : 0;
      const pulse = age < 2.4 ? Math.exp(-wave * wave - age * 1.32) * free : 0;
      const tension = pulse * 0.52 + near * 0.31;
      const lift = near * (pointerY - y) * 0.42 + pulse * 0.52;
      const edge = 1 - 0.56 * u * u;
      const sheen = 0.5 + 0.5 * Math.cos(7.7 * u - time * 0.87);
      // The disturbance starts at the logo dot and travels to both ends.
      const delay = 0.21 * Math.abs(u);
      const open = frame.launch < 1 ? smooth(delay, 0.79 + delay, frame.launch) : 1;
      const gleam = frame.launch < 1 ? Math.exp(-18 * (Math.abs(u) + 0.32 - 2.08 * frame.launch) ** 2) : 0;

      for (let j = 0; j < STRANDS; j++) {
        const { v, hem, fibre, arc, sin, cos } = rows[j];
        const at = (j * STEPS + i) * 4;
        const pleat = (a * cos + b * sin) * free;
        const roll = v * dy + arc * curl + 0.09 * pleat;
        const depth = z + v * dz - arc * dy + 0.28 * pleat + tension;
        const slope = dy + 2 * v * curl + 0.50 * (b * cos - a * sin) * free;
        const specular = 1 / (1 + 14 * slope * slope);
        const shine = 0.32 + 0.14 * depth + 0.24 * sheen + 1.08 * specular + 0.92 * hem;
        data[at] = (u + (x + v * dx + 0.055 * arc * dy - u) * open) * span;
        const height = (y + roll) * (0.84 + 0.16 * envelope) + lift;
        const excess = Math.max(0, Math.abs(height) - 1.55);
        data[at + 1] = (height - Math.sign(height) * excess * excess / (1 + excess)) * open;
        data[at + 2] = depth * open;
        data[at + 3] = Math.max(0.07, (shine * fibre * (1 + 0.68 * gleam) + tension) * edge);
      }
    }
    frame.trace?.(data, frame, time);
    return data;
  };
  return {
    sample,
    pulse(x: number) {
      pulseX = x;
      age = 0;
    },
  };
}
