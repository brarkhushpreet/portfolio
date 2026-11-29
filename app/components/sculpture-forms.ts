/**
 * The form the hero sculpture takes (particle-sculpture.ts): `</>`, as a
 * signed distance function in units (x right, y up, z toward the viewer, all
 * inside ±1.95 × ±1.95 × ±1.0). Its three strokes sit at slightly different
 * depths, so it shifts against itself as it turns.
 *
 * `sampleForm` packs spheres into a thin shell under the surface. It is a
 * generator that yields every few hundred evaluations, so the page can build
 * the form a few milliseconds at a time without freezing.
 */

export type Form = {
  pos: Float32Array;
  nrm: Float32Array;
  /** How far under the surface each sphere sits. */
  depth: Float32Array;
  /** The wire skeleton: pairs of anchor indices. */
  edges: Uint16Array;
  /** Two travelling ripples across the surface: sin and cos of each sphere's phase in each. */
  wave: Float32Array;
};

const clamp = (value: number, low = 0, high = 1) => (value < low ? low : value > high ? high : value);
const len3 = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);

/** A round tube from (ax, ay) to (bx, by) in the z = 0 plane. */
function tube(px: number, py: number, pz: number, ax: number, ay: number, bx: number, by: number, r: number) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return len3(pax - bax * h, pay - bay * h, pz) - r;
}

/** `</>`: the brackets a little behind and in front of the slash. */
function code(x: number, y: number, z: number) {
  const r = 0.25;
  const left = Math.min(tube(x, y, z + 0.17, -0.48, 1.08, -1.6, 0, r), tube(x, y, z + 0.17, -1.6, 0, -0.48, -1.08, r));
  const right = Math.min(tube(x, y, z - 0.17, 0.48, 1.08, 1.6, 0, r), tube(x, y, z - 0.17, 1.6, 0, 0.48, -1.08, r));
  return Math.min(left, right, tube(x, y, z, 0.38, 1.42, -0.38, -1.42, r));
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

const BX = 1.95;
const BY = 1.95;
const BZ = 1.0;
const GRID = [48, 48, 24];
const SHELL = 0.075;

/**
 * Spheres in a thin shell under the surface (and a few inside it), with
 * surface normals, a wire skeleton over the first `anchors`, and ripple
 * phases. Yields often; the return value is the form.
 */
export function* sampleForm(count: number, anchors: number): Generator<void, Form, void> {
  const sdf = code;
  const rand = random(101);

  // Only propose points in grid cells the surface passes through.
  const cx = (2 * BX) / GRID[0];
  const cy = (2 * BY) / GRID[1];
  const cz = (2 * BZ) / GRID[2];
  const reach = len3(cx, cy, cz) / 2 + SHELL;
  const near: number[] = [];
  for (let k = 0; k < GRID[2]; k += 1) {
    for (let j = 0; j < GRID[1]; j += 1) {
      for (let i = 0; i < GRID[0]; i += 1) {
        const d = sdf(-BX + (i + 0.5) * cx, -BY + (j + 0.5) * cy, -BZ + (k + 0.5) * cz);
        if (Math.abs(d) < reach || (d < 0 && d > -0.4)) near.push(i, j, k);
      }
      yield;
    }
  }

  const pos = new Float32Array(count * 3);
  const nrm = new Float32Array(count * 3);
  const depth = new Float32Array(count);
  const eps = 0.012;
  let n = 0;
  let tries = 0;
  while (n < count) {
    tries += 1;
    if (tries % 400 === 0) yield;
    const cell = Math.floor(rand() * (near.length / 3)) * 3;
    const x = -BX + (near[cell] + rand()) * cx;
    const y = -BY + (near[cell + 1] + rand()) * cy;
    const z = -BZ + (near[cell + 2] + rand()) * cz;
    const d = sdf(x, y, z);
    if (d > 0 || d < -0.4) continue;
    // A thin shell for crisp edges, and a sparse fill so the form is not hollow when stirred.
    if (d < -SHELL && rand() > 0.035) continue;
    let gx = sdf(x + eps, y, z) - sdf(x - eps, y, z);
    let gy = sdf(x, y + eps, z) - sdf(x, y - eps, z);
    let gz = sdf(x, y, z + eps) - sdf(x, y, z - eps);
    const g = len3(gx, gy, gz) || 1;
    gx /= g;
    gy /= g;
    gz /= g;
    pos[n * 3] = x;
    pos[n * 3 + 1] = y;
    pos[n * 3 + 2] = z;
    nrm[n * 3] = gx;
    nrm[n * 3 + 1] = gy;
    nrm[n * 3 + 2] = gz;
    depth[n] = -d;
    n += 1;
  }

  // The skeleton: each anchor joined to its three nearest.
  const edges = new Uint16Array(anchors * 6);
  for (let a = 0; a < anchors; a += 1) {
    const best = [Infinity, Infinity, Infinity];
    const who = [a, a, a];
    for (let b = 0; b < anchors; b += 1) {
      if (a === b) continue;
      const dd = (pos[a * 3] - pos[b * 3]) ** 2 + (pos[a * 3 + 1] - pos[b * 3 + 1]) ** 2 + (pos[a * 3 + 2] - pos[b * 3 + 2]) ** 2;
      if (dd >= best[2]) continue;
      let slot = 2;
      while (slot > 0 && dd < best[slot - 1]) {
        best[slot] = best[slot - 1];
        who[slot] = who[slot - 1];
        slot -= 1;
      }
      best[slot] = dd;
      who[slot] = b;
    }
    for (let slot = 0; slot < 3; slot += 1) {
      edges[a * 6 + slot * 2] = a;
      edges[a * 6 + slot * 2 + 1] = who[slot];
    }
    if (a % 60 === 0) yield;
  }

  const wave = new Float32Array(count * 4);
  for (let i = 0; i < count; i += 1) {
    const x = pos[i * 3];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];
    const one = x * 1.9 + y * 2.4 + z * 1.3;
    const two = -x * 2.7 + y * 1.1 + z * 2.2;
    wave[i * 4] = Math.sin(one);
    wave[i * 4 + 1] = Math.cos(one);
    wave[i * 4 + 2] = Math.sin(two);
    wave[i * 4 + 3] = Math.cos(two);
  }
  return { pos, nrm, depth, edges, wave };
}
