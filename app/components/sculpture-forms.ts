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

    const wind = 0.39 * Math.sin(time * 0.47) + 0.17 * Math.sin(time * 0.83);
    const twist = 0.62 * Math.sin(time * 0.38 + 0.48);
    const free = 1 - smooth(0.08, 0.77, gather);
    const touch = frame.pointerIn * free;
    for (let i = 0; i < STEPS; i++) {
      const s = i / (STEPS - 1);
      const u = 2 * s - 1;
      const envelope = Math.exp(-2.35 * u * u);
      const crest = 5.16 * u + 0.16 + wind;
      const fold = 5.65 * u - 0.92 + twist;
      const x = u - 0.095 * envelope * Math.sin(crest);
      const y = (1.26 * envelope + 0.19) * Math.sin(crest) + 0.23 * Math.sin(9 * u - time * 0.66);
      const z = 0.88 * Math.cos(crest - 0.48);
      const dx = 0.184 * Math.cos(fold + 0.24) * envelope;
      const dy = 1.04 * Math.sin(fold);
      const dz = 1.58 * Math.cos(fold);
      const curl = 0.94 * Math.cos(fold + 0.23);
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
      const edge = 1 - 0.89 * u * u;
      const sheen = 0.5 + 0.5 * Math.cos(7.7 * u - time * 0.87);
      // Only the reflection travels during the opening. The folds are
      // already at their natural width and height under the counter.
      const gleam = frame.launch < 1 ? Math.exp(-48 * (s + 1.04 - 2.42 * frame.launch) ** 2) : 0;

      for (let j = 0; j < STRANDS; j++) {
        const { v, hem, fibre, arc, sin, cos } = rows[j];
        const at = (j * STEPS + i) * 4;
        const pleat = (a * cos + b * sin) * free;
        const roll = v * dy + arc * curl + 0.14 * pleat;
        const depth = z + v * dz - arc * dy + 0.28 * pleat + tension;
        const slope = dy + 2 * v * curl + 0.78 * (b * cos - a * sin) * free;
        const specular = 1 / (1 + 9 * slope * slope);
        const shine = 0.31 + 0.14 * depth + 0.21 * sheen + 0.73 * specular + 0.58 * hem;
        data[at] = (x + v * dx + 0.085 * arc * dy) * span;
        const height = (y + roll) * (0.55 + 0.45 * envelope) + lift;
        // Ease the tallest crests away from the surrounding text.
        const excess = Math.max(0, Math.abs(height) - 1.5);
        data[at + 1] = height - Math.sign(height) * excess * excess / (1 + excess);
        data[at + 2] = depth;
        data[at + 3] = Math.max(0.07, (shine * fibre * (1 + 0.68 * gleam) + tension) * edge);
      }
    }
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
