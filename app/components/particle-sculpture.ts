import { sampleForm, type Form } from "./sculpture-forms";

/**
 * The hero sculpture: `</>` built from tens of thousands of small lit spheres,
 * drawn with WebGL (the form itself is in sculpture-forms.ts).
 *
 * - Lit by the surface of the form, so it reads as a solid rather than a heap.
 * - The cursor's path leaves a wake, like a finger through water: the spheres
 *   part around it, are carried along in pale streams that glow where they
 *   bunch up, and settle back with a small wobble. A wire skeleton shows where
 *   they have left. A click splashes.
 * - Never quite still: a slow ripple runs over the surface, a few motes drift
 *   around it, every sphere jiggles in place, and slow waves stretch the form.
 * - On scroll the spheres pour into a flat quad (the plane that then travels
 *   to the first project) and go out as the plane appears.
 *
 * The form is built a few milliseconds at a time so the page never freezes.
 * The simulation runs on the CPU at a fixed 60 steps a second; the GPU only
 * draws.
 */

export type SculptureColours = { fg: number[]; accent: number[]; bg: number[]; light: boolean };

export type SculptureFrame = {
  /** Canvas pixels: the middle of the form. */
  centreX: number;
  centreY: number;
  /** Pixels per unit; the form is about 3.4 units tall. */
  unit: number;
  /** Radians. */
  yaw: number;
  pitch: number;
  /** Seconds since the last frame, capped; 0 holds everything still. */
  delta: number;
  /** Real seconds since the last frame (not capped), for the slower changes; 0 holds them. */
  elapsed: number;
  /** 0 at rest, 1 fully scattered (the opening, and scrolling away on small screens). */
  scatter: number;
  /** 0..1: how far the spheres have poured into `quad`. */
  gather: number;
  /** 0..1: the spheres going out once the plane shows. */
  vanish: number;
  /** The plane's corners in canvas pixels: top left, top right, bottom right, bottom left. */
  quad: number[] | null;
  pointerX: number;
  pointerY: number;
  pointerIn: number;
};

/** Pixels; the camera's distance for the form's own perspective. */
const PERSPECTIVE = 2400;
const STEP = 1 / 60;
const CELL = 16;
const ANCHORS = 420;
/** The jiggle's frequencies, in radians a second. */
const JIGGLE_RATES = [5.2, 7.4, 10.1, 13.1];
/** The extra pull of home on a sphere right at its place (per second squared); it fades with distance. */
const HOME_GRIP = 42;
/** Where the floor is, in units. */
export const FLOOR = -1.85;

const clamp = (value: number, low = 0, high = 1) => (value < low ? low : value > high ? high : value);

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

const VERTEX = `
attribute vec2 aPos;
attribute float aDepth;
attribute float aSize;
attribute float aPale;
attribute float aFog;
attribute float aShade;
uniform vec2 uView;
uniform float uRatio;
varying float vPale;
varying float vFog;
varying float vShade;
void main() {
  vec2 c = aPos / uView * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, aDepth * 2.0 - 1.0, 1.0);
  gl_PointSize = aSize * uRatio;
  vPale = aPale;
  vFog = aFog;
  vShade = aShade;
}`;

const FRAGMENT = `
precision mediump float;
uniform vec3 uBase;
uniform vec3 uPale;
uniform vec3 uBg;
varying float vPale;
varying float vFog;
varying float vShade;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  vec3 n = vec3(p.x, -p.y, sqrt(1.0 - r2));
  // Each sphere's own roundness, kept soft: the form's light comes from vShade.
  float own = 0.6 + 0.4 * max(dot(n, normalize(vec3(-0.5, 0.6, 0.65))), 0.0);
  // Stirred spheres look lit from within, so they lose most of their own shading.
  own = mix(own, 1.0, vPale * 0.4);
  vec3 colour = mix(uBase, uPale, vPale);
  vec3 lit = colour * own * vShade + pow(max(n.z, 0.0), 18.0) * 0.1 * vShade;
  gl_FragColor = vec4(mix(lit, uBg, vFog * (1.0 - vPale)), 1.0);
}`;

/** The glow: a soft spot of light around each stirred sphere, added up so bunches of them bloom. */
const GLOW_VERTEX = `
attribute vec2 aPos;
attribute float aSize;
attribute float aPale;
uniform vec2 uView;
uniform float uRatio;
varying float vGlow;
void main() {
  vec2 c = aPos / uView * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
  vGlow = smoothstep(0.12, 0.75, aPale);
  gl_PointSize = vGlow > 0.0 ? aSize * uRatio * 5.5 : 0.0;
}`;

const GLOW_FRAGMENT = `
precision mediump float;
uniform vec3 uGlow;
uniform float uStrength;
varying float vGlow;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  // A bright core and a wide soft halo, so dense bunches bloom into a haze.
  float a = (exp(-r2 * 9.0) * 0.55 + exp(-r2 * 2.2) * 0.45) * vGlow * uStrength;
  gl_FragColor = vec4(uGlow * a, a);
}`;

const LINE_VERTEX = `
attribute vec2 aPos;
attribute float aAlpha;
uniform vec2 uView;
varying float vAlpha;
void main() {
  vec2 c = aPos / uView * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
  vAlpha = aAlpha;
}`;

const LINE_FRAGMENT = `
precision mediump float;
uniform vec3 uLine;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(uLine * vAlpha, vAlpha);
}`;

function compile(gl: WebGLRenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn(gl.getShaderInfoLog(shader));
      return null;
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null;
}

export function createSculpture(canvas: HTMLCanvasElement, count: number, onReady?: () => void) {
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: true, powerPreference: "high-performance" });
  if (!gl) return null;
  const points = compile(gl, VERTEX, FRAGMENT);
  const glows = compile(gl, GLOW_VERTEX, GLOW_FRAGMENT);
  const lines = compile(gl, LINE_VERTEX, LINE_FRAGMENT);
  if (!points || !glows || !lines) return null;

  // ---------- Per sphere ----------
  const rand = random(3);
  const seed = new Float32Array(count);
  const radius = new Float32Array(count);
  const swirl = new Float32Array(count);
  const lift = new Float32Array(count);
  // How strongly the cursor's gravity takes each sphere: light ones are left behind, heavy ones slung out.
  const mass = new Float32Array(count);
  // How stirred up each sphere is (0..1). It decides how freely it floats and how hard it is pulled home.
  const excite = new Float32Array(count);
  const gu = new Float32Array(count);
  const gv = new Float32Array(count);
  const dirX = new Float32Array(count);
  const dirY = new Float32Array(count);
  const dirZ = new Float32Array(count);
  // A few drift around the form as motes: orbit size, speed and phase (0 for the rest).
  const mote = new Float32Array(count);
  const moteSpeed = new Float32Array(count);
  const motePhase = new Float32Array(count);
  // Every sphere jiggles in a small orbit of its own: a size, and per axis one of a few shared
  // frequencies with its own phase (stored as its sine and cosine, so a frame needs no trig per sphere).
  const jiggle = new Float32Array(count);
  const jiggleBand = new Uint8Array(count * 3);
  const jiggleSin = new Float32Array(count * 3);
  const jiggleCos = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    seed[i] = rand();
    jiggle[i] = 0.008 + rand() * 0.016;
    for (let axis = 0; axis < 3; axis += 1) {
      const phase = rand() * Math.PI * 2;
      jiggleBand[i * 3 + axis] = Math.floor(rand() * JIGGLE_RATES.length);
      jiggleSin[i * 3 + axis] = Math.sin(phase);
      jiggleCos[i * 3 + axis] = Math.cos(phase);
    }
    radius[i] = 0.0105 + rand() * 0.0095;
    // Swirl and lift are set from each sphere's place once the form is built, so neighbours move together.
    mass[i] = 0.3 + rand() * rand() * 1.9;
    gu[i] = rand();
    gv[i] = rand();
    const angle = rand() * Math.PI * 2;
    const reach = 2 + rand() * 4;
    dirX[i] = Math.cos(angle) * reach;
    dirY[i] = Math.sin(angle) * reach * 0.5 - 1.2;
    dirZ[i] = (rand() * 2 - 1) * 2;
    if (rand() < 0.006) {
      mote[i] = 0.25 + rand() * 0.55;
      moteSpeed[i] = (0.15 + rand() * 0.3) * (rand() > 0.5 ? 1 : -1);
      motePhase[i] = rand() * Math.PI * 2;
    }
  }
  // The stir, in screen pixels: offset from home, velocity, and how pale it has gone.
  const offX = new Float32Array(count);
  const offY = new Float32Array(count);
  const offZ = new Float32Array(count);
  const velX = new Float32Array(count);
  const velY = new Float32Array(count);
  const velZ = new Float32Array(count);
  const pale = new Float32Array(count);
  const anchorX = new Float32Array(ANCHORS);
  const anchorY = new Float32Array(ANCHORS);

  // ---------- The form, built a slice at a time ----------
  let form: Form | null = null;
  const builder = sampleForm(count, ANCHORS);
  let disposed = false;
  const channel = new MessageChannel();
  const work = () => {
    if (disposed || form) return;
    const end = performance.now() + 4;
    let result = builder.next();
    while (!result.done && performance.now() < end) result = builder.next();
    if (result.done) {
      form = result.value;
      // Smooth across the form, with a little grain: a stirred patch moves as one sheet and stretches,
      // like jelly or smoke, instead of scattering sphere by sphere.
      for (let i = 0; i < count; i += 1) {
        const x = form.pos[i * 3];
        const y = form.pos[i * 3 + 1];
        const z = form.pos[i * 3 + 2];
        swirl[i] = Math.sin(x * 1.3 + y * 0.8 + 0.6) * 0.9 + (seed[i] - 0.5) * 0.25;
        lift[i] = Math.sin(y * 1.6 - x * 0.9 + z * 2.1) * 0.9 + (seed[(i * 7) % count] - 0.5) * 0.2;
      }
      onReady?.();
    } else {
      channel.port2.postMessage(0);
    }
  };
  channel.port1.onmessage = work;
  channel.port2.postMessage(0);

  let presence = 0;
  let time = 0;

  // ---------- The wake: a coarse grid of velocities that spreads and fades, like water ----------
  let cols = 1;
  let rows = 1;
  let fieldX = new Float32Array(1);
  let fieldY = new Float32Array(1);
  let spareX = new Float32Array(1);
  let spareY = new Float32Array(1);
  let fieldLive = false;
  // How strong the cursor's gravity is (0..1): it rises with the cursor's speed and fades once it stops.
  let pull = 0;
  const bursts: Array<{ x: number; y: number }> = [];

  // ---------- GPU ----------
  const STRIDE = 7;
  const pointData = new Float32Array(count * STRIDE);
  const lineData = new Float32Array(ANCHORS * 6 * 3);
  const pointBuffer = gl.createBuffer();
  const lineBuffer = gl.createBuffer();
  // Where each attribute sits in a sphere's record: [name, floats, offset].
  const layout: Array<[string, number, number]> = [["aPos", 2, 0], ["aDepth", 1, 2], ["aSize", 1, 3], ["aPale", 1, 4], ["aFog", 1, 5], ["aShade", 1, 6]];
  const bind = (program: WebGLProgram) => {
    const used: number[] = [];
    for (const [name, size, offset] of layout) {
      const location = gl.getAttribLocation(program, name);
      if (location < 0) continue;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
      used.push(location);
    }
    return () => used.forEach((location) => gl.disableVertexAttribArray(location));
  };
  const lineAttributes = ["aPos", "aAlpha"].map((name) => gl.getAttribLocation(lines, name));
  const u = (program: WebGLProgram, name: string) => gl.getUniformLocation(program, name);
  const uniforms = {
    view: u(points, "uView"),
    ratio: u(points, "uRatio"),
    base: u(points, "uBase"),
    pale: u(points, "uPale"),
    bg: u(points, "uBg"),
    glowView: u(glows, "uView"),
    glowRatio: u(glows, "uRatio"),
    glow: u(glows, "uGlow"),
    strength: u(glows, "uStrength"),
    lineView: u(lines, "uView"),
    line: u(lines, "uLine"),
  };
  const light = (() => {
    const l = [-0.55, 0.62, 0.56];
    const n = Math.hypot(l[0], l[1], l[2]);
    return l.map((value) => value / n);
  })();

  let width = 0;
  let height = 0;
  let ratio = 1;
  let palette: SculptureColours = { fg: [0.94, 0.94, 0.92], accent: [1, 0.35, 0.21], bg: [0.05, 0.05, 0.06], light: false };
  let lost = false;
  let carry = 0;
  const onLost = (event: Event) => {
    event.preventDefault();
    lost = true;
  };
  canvas.addEventListener("webglcontextlost", onLost);

  const resize = (cssWidth: number, cssHeight: number, pixelRatio: number) => {
    width = cssWidth;
    height = cssHeight;
    ratio = pixelRatio;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    cols = Math.max(1, Math.ceil(width / CELL));
    rows = Math.max(1, Math.ceil(height / CELL));
    fieldX = new Float32Array(cols * rows);
    fieldY = new Float32Array(cols * rows);
    spareX = new Float32Array(cols * rows);
    spareY = new Float32Array(cols * rows);
  };

  /**
   * Something moved from a to b (canvas pixels) in `seconds`: it pushes the
   * water along its path and parts it to either side.
   */
  const stir = (ax: number, ay: number, bx: number, by: number, seconds: number, strength: number) => {
    const dx = bx - ax;
    const dy = by - ay;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance < 0.5 || seconds <= 0) return;
    const speed = Math.min(2600, distance / seconds) * strength;
    const tx = dx / distance;
    const ty = dy / distance;
    const reach = 5.2;
    const sigma2 = 2 * 2.1 * 2.1;
    const steps = Math.ceil(distance / (CELL * 0.5));
    for (let step = 0; step <= steps; step += 1) {
      const x = (ax + (dx * step) / steps) / CELL;
      const y = (ay + (dy * step) / steps) / CELL;
      for (let row = Math.max(0, Math.floor(y - reach)); row <= Math.min(rows - 1, Math.ceil(y + reach)); row += 1) {
        for (let col = Math.max(0, Math.floor(x - reach)); col <= Math.min(cols - 1, Math.ceil(x + reach)); col += 1) {
          const ox = col + 0.5 - x;
          const oy = row + 0.5 - y;
          const d2 = ox * ox + oy * oy;
          if (d2 >= reach * reach) continue;
          const w = Math.exp(-d2 / sigma2) * 0.45;
          // Along the path, and out to whichever side the cell is on.
          const side = ox * -ty + oy * tx > 0 ? 1 : -1;
          const vx = tx * speed + -ty * side * speed * 0.24;
          const vy = ty * speed + tx * side * speed * 0.24;
          const cell = row * cols + col;
          fieldX[cell] += (vx - fieldX[cell]) * w;
          fieldY[cell] += (vy - fieldY[cell]) * w;
        }
      }
    }
    fieldLive = true;
  };

  /** Fades the wake and lets it spread to its neighbours. */
  const settle = (seconds: number) => {
    const fade = Math.exp(-seconds * 1.15);
    const spread = Math.min(0.5, seconds * 12);
    let energy = 0;
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const cell = row * cols + col;
        const l = col > 0 ? cell - 1 : cell;
        const r = col < cols - 1 ? cell + 1 : cell;
        const t = row > 0 ? cell - cols : cell;
        const b = row < rows - 1 ? cell + cols : cell;
        const ax = (fieldX[l] + fieldX[r] + fieldX[t] + fieldX[b]) * 0.25;
        const ay = (fieldY[l] + fieldY[r] + fieldY[t] + fieldY[b]) * 0.25;
        const nx = (fieldX[cell] + (ax - fieldX[cell]) * spread) * fade;
        const ny = (fieldY[cell] + (ay - fieldY[cell]) * spread) * fade;
        spareX[cell] = nx;
        spareY[cell] = ny;
        energy += Math.abs(nx) + Math.abs(ny);
      }
    }
    [fieldX, spareX] = [spareX, fieldX];
    [fieldY, spareY] = [spareY, fieldY];
    fieldLive = energy > 2;
  };

  const render = (frame: SculptureFrame) => {
    if (lost || width === 0 || height === 0) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!form) return;
    const shape = form;

    const elapsed = frame.elapsed;
    time += elapsed;
    // Gathers in once the form is built; a still frame (paused) shows it whole.
    presence = frame.delta === 0 && elapsed === 0 ? 1 : Math.min(1, presence + elapsed / 1.6);

    // Fixed steps, so the stir feels the same at any frame rate.
    carry += frame.delta;
    let steps = 0;
    while (carry >= STEP && steps < 2) {
      carry -= STEP;
      steps += 1;
    }
    if (steps === 2) carry = 0;

    if (fieldLive && steps) settle(STEP * steps);

    const burstList = bursts.splice(0);
    const burstReach = frame.unit * 1.6;
    const cy = Math.cos(frame.yaw);
    const sy = Math.sin(frame.yaw);
    const cp = Math.cos(frame.pitch);
    const sp = Math.sin(frame.pitch);
    const unit = frame.unit;
    const quad = frame.quad;
    const gather = quad ? frame.gather : 0;
    const scatter = Math.max(frame.scatter, 1 - presence);
    // The cursor's gravity well, scaled to the form, and only while the cursor moves.
    pull *= Math.exp(-frame.delta * 2.4);
    pull *= frame.pointerIn;
    const wellReach = unit * 1.7;
    const wellSoft2 = (unit * 0.2) ** 2;
    const gravity = 22 * unit * unit;
    const calmRate = Math.exp(-STEP * 0.95);
    // How far the strong close-up hold reaches, in pixels: beyond a few times this it is gone.
    const homeReach = unit * 0.35;
    const lx = light[0];
    const ly = light[1];
    const lz = light[2];
    // The two ripples, as the sin and cos of their travel.
    const s1 = Math.sin(time * 2.25);
    const c1 = Math.cos(time * 2.25);
    const s2 = Math.sin(time * 1.55);
    const c2 = Math.cos(time * 1.55);
    const { pos, nrm, wave } = shape;

    // The jiggle's shared frequencies this frame.
    const bandSin = JIGGLE_RATES.map((rate) => Math.sin(time * rate));
    const bandCos = JIGGLE_RATES.map((rate) => Math.cos(time * rate));

    for (let i = 0; i < count; i += 1) {
      const s = seed[i];
      const base = i * STRIDE;
      let hx = pos[i * 3];
      let hy = pos[i * 3 + 1];
      let hz = pos[i * 3 + 2];
      const nx = nrm[i * 3];
      const ny = nrm[i * 3 + 1];
      const nz = nrm[i * 3 + 2];

      // Scattered: the opening, and leaving on small screens.
      let apart = clamp((scatter - s * 0.45) / 0.55);
      apart = apart * apart * (3 - 2 * apart);
      if (apart >= 0.999) {
        pointData[base + 3] = 0;
        continue;
      }

      // Alive at rest. Two slow waves run through the form and pull it about, as if something
      // were stretching it from inside, and every sphere jiggles in a small orbit of its own.
      const one = wave[i * 4] * c1 + wave[i * 4 + 1] * s1;
      const two = wave[i * 4 + 2] * c2 + wave[i * 4 + 3] * s2;
      const ripple = (one * 0.6 + two * 0.4) * 0.03;
      hx += nx * ripple + one * 0.045;
      hy += ny * ripple + two * 0.05;
      hz += nz * ripple + (one - two) * 0.025;
      const j = i * 3;
      const orbit = jiggle[i];
      const jx = (bandSin[jiggleBand[j]] * jiggleCos[j] + bandCos[jiggleBand[j]] * jiggleSin[j]) * orbit;
      const jy = (bandSin[jiggleBand[j + 1]] * jiggleCos[j + 1] + bandCos[jiggleBand[j + 1]] * jiggleSin[j + 1]) * orbit;
      const jz = (bandSin[jiggleBand[j + 2]] * jiggleCos[j + 2] + bandCos[jiggleBand[j + 2]] * jiggleSin[j + 2]) * orbit;
      hx += jx;
      hy += jy;
      hz += jz;
      if (mote[i]) {
        const a = time * moteSpeed[i] + motePhase[i];
        hx += Math.cos(a) * mote[i];
        hy += Math.sin(a * 0.7) * mote[i] * 0.6;
        hz += Math.sin(a) * mote[i];
      }
      if (apart > 0) {
        hx += dirX[i] * apart;
        hy += dirY[i] * apart;
        hz += dirZ[i] * apart;
      }

      // Turn, tilt, project.
      const x1 = hx * cy + hz * sy;
      const z1 = -hx * sy + hz * cy;
      const y2 = hy * cp - z1 * sp;
      const z2 = hy * sp + z1 * cp;
      const k = PERSPECTIVE / (PERSPECTIVE - z2 * unit);
      let sx = frame.centreX + x1 * unit * k;
      let sy2 = frame.centreY - y2 * unit * k;

      // Poured into the plane.
      let into = 0;
      if (gather > 0 && quad) {
        into = clamp((gather - s * 0.35) / 0.65);
        into = into * into * (3 - 2 * into);
        const a = gu[i];
        const b = gv[i];
        const qx = (quad[0] * (1 - a) + quad[2] * a) * (1 - b) + (quad[6] * (1 - a) + quad[4] * a) * b;
        const qy = (quad[1] * (1 - a) + quad[3] * a) * (1 - b) + (quad[7] * (1 - a) + quad[5] * a) * b;
        sx += (qx - sx) * into;
        sy2 += (qy - sy2) * into;
      }
      if (i < ANCHORS) {
        anchorX[i] = sx;
        anchorY[i] = sy2;
      }

      // The stir. Spheres that are home, calm and out of reach are skipped.
      let ox = offX[i];
      let oy = offY[i];
      let oz = offZ[i];
      let vx = velX[i];
      let vy = velY[i];
      let vz = velZ[i];
      let ex = excite[i];
      const resting = ex < 0.004 && !fieldLive && !burstList.length && pull < 0.01 && Math.abs(ox) + Math.abs(oy) + Math.abs(oz) < 0.2 && Math.abs(vx) + Math.abs(vy) + Math.abs(vz) < 0.5;
      if (!resting) {
        for (let step = 0; step < steps; step += 1) {
          const px = sx + ox;
          const py = sy2 + oy;
          let ax = 0;
          let ay = 0;
          let az = 0;
          // How hard something is acting on it right now.
          let drive = 0;
          if (fieldLive) {
            // Read the wake between cells, so it flows rather than steps.
            const gx = px / CELL - 0.5;
            const gy = py / CELL - 0.5;
            const c0 = Math.floor(gx);
            const r0 = Math.floor(gy);
            if (c0 >= 0 && c0 < cols - 1 && r0 >= 0 && r0 < rows - 1) {
              const fx0 = gx - c0;
              const fy0 = gy - r0;
              const at = r0 * cols + c0;
              const w00 = (1 - fx0) * (1 - fy0);
              const w10 = fx0 * (1 - fy0);
              const w01 = (1 - fx0) * fy0;
              const w11 = fx0 * fy0;
              const fx = fieldX[at] * w00 + fieldX[at + 1] * w10 + fieldX[at + cols] * w01 + fieldX[at + cols + 1] * w11;
              const fy = fieldY[at] * w00 + fieldY[at + 1] * w10 + fieldY[at + cols] * w01 + fieldY[at + cols + 1] * w11;
              const speed = Math.sqrt(fx * fx + fy * fy);
              if (speed > 2) {
                // The wake behind the cursor: it tows what it passes a little way, so a trail is left behind.
                const w = speed > 60 ? 1 : speed / 60;
                ax += (fx - vx) * 2.2 * w - fy * swirl[i] * w * 0.6;
                ay += (fy - vy) * 2.2 * w + fx * swirl[i] * w * 0.6;
                az += speed * lift[i] * 1.2 * w;
                drive = w * 0.7;
              }
            }
          }
          if (pull > 0.01) {
            const dx = frame.pointerX - px;
            const dy = frame.pointerY - py;
            const d2 = dx * dx + dy * dy;
            if (d2 < wellReach * wellReach) {
              // The moving cursor is a gravity well: spheres fall toward it ever harder as they near and swing
              // round it like small planets. Heavy ones are caught and slung out; light ones are left behind.
              const d = Math.sqrt(d2) + 0.001;
              const g = gravity * mass[i] * pull * (1 - d / wellReach) * (d / (d2 + wellSoft2));
              const spin = swirl[i] > 0 ? 0.6 : -0.6;
              ax += (dx / d) * g - (dy / d) * g * spin;
              ay += (dy / d) * g + (dx / d) * g * spin;
              az += lift[i] * g * 0.35;
              drive = Math.max(drive, Math.min(1, g / 1800));
            }
          }
          // Excitement: it jumps with whatever acts on a sphere and fades over a couple of seconds.
          ex = drive > ex ? drive : ex * calmRate;
          if (ex > 0.01) {
            // While excited, spheres float as if weightless, meandering on their own currents (the slow
            // waves and jiggle that move the form, scaled up).
            ax += (one * 320 + jx * 11000) * ex;
            ay += (two * 320 + jy * 11000) * ex;
            az += (one - two) * 220 * ex;
          }
          // Home: barely pulled and barely slowed while excited, so they fly; once calm, a firm,
          // well-damped pull that always brings them all the way back. On top of that, home holds
          // hard up close: the nearer a sphere is to its place, the stronger the pull, fading as it
          // flies further out but never below that base. Damped to match, so it snaps in without ringing.
          const settled = (1 - ex) * (1 - ex);
          const away = Math.sqrt(ox * ox + oy * oy + oz * oz * 0.5);
          const near = HOME_GRIP * Math.exp(-away / homeReach);
          const spring = 0.4 + 6.8 * settled + near;
          const damp = 0.3 + 3.5 * settled + 1.25 * Math.sqrt(near);
          ax -= ox * spring + vx * damp;
          ay -= oy * spring + vy * damp;
          az -= oz * spring + vz * damp;
          vx += ax * STEP;
          vy += ay * STEP;
          vz += az * STEP;
          ox += vx * STEP;
          oy += vy * STEP;
          oz += vz * STEP;
        }
        for (const burst of burstList) {
          const dx = sx + ox - burst.x;
          const dy = sy2 + oy - burst.y;
          const d = Math.sqrt(dx * dx + dy * dy) + 0.001;
          if (d < burstReach) {
            const f = (1 - d / burstReach) ** 1.5;
            vx += (dx / d) * 1300 * f + swirl[i] * 260 * f;
            vy += (dy / d) * 1300 * f - 320 * f;
            vz += lift[i] * 800 * f;
            ex = Math.max(ex, f);
          }
        }
        offX[i] = ox;
        offY[i] = oy;
        offZ[i] = oz;
        velX[i] = vx;
        velY[i] = vy;
        velZ[i] = vz;
        excite[i] = ex;
      }
      // Pale with distance from home, and with speed: fast-moving spheres catch the most light.
      const moved = Math.sqrt(ox * ox + oy * oy) / 45 + Math.abs(oz) / 90 + Math.sqrt(vx * vx + vy * vy) / 800;
      const paleness = Math.max(moved > 1 ? 1 : moved, mote[i] ? 0.35 : 0);
      pale[i] += (paleness - pale[i]) * Math.min(1, elapsed * 7);

      // Lit by the surface of the form.
      const nx1 = nx * cy + nz * sy;
      const nz1 = -nx * sy + nz * cy;
      const ny2 = ny * cp - nz1 * sp;
      const nz2 = ny * sp + nz1 * cp;
      const lambert = Math.max(0, nx1 * lx + ny2 * ly + nz2 * lz);
      const inside = 1 - Math.min(0.4, shape.depth[i]) * 1.4;
      let lit = (0.28 + 0.9 * lambert) * inside;
      lit += (0.95 - lit) * into;
      lit = Math.min(lit, 0.92) + (1 - Math.min(lit, 0.92)) * pale[i] * 0.85;

      const pop = 1 + clamp(oz / 260, -0.35, 0.4);
      const size = radius[i] * 2 * unit * k * pop * (1 - apart * 0.8) * (1 - into * 0.2) * (1 - clamp((frame.vanish - s * 0.5) / 0.5));
      const fog = 0.08 - z2 * 0.09 - oz / 900;
      pointData[base] = sx + ox;
      pointData[base + 1] = sy2 + oy;
      pointData[base + 2] = clamp(0.5 - (z2 * unit + oz) / (PERSPECTIVE * 0.8));
      pointData[base + 3] = size > 0 ? size : 0;
      pointData[base + 4] = pale[i];
      pointData[base + 5] = fog < 0 ? 0 : fog > 0.45 ? 0.45 : fog;
      pointData[base + 6] = lit;
    }

    // The skeleton: faint at rest, brighter where the spheres have been carried off it.
    const wire = (1 - scatter) * (1 - gather);
    let lineCount = 0;
    if (wire > 0.02) {
      const edges = shape.edges;
      for (let e = 0; e < edges.length; e += 1) {
        const v = edges[e];
        lineData[e * 3] = anchorX[v];
        lineData[e * 3 + 1] = anchorY[v];
        lineData[e * 3 + 2] = (0.04 + pale[v] * 0.3) * wire;
      }
      lineCount = edges.length;
    }

    if (lineCount) {
      gl.useProgram(lines);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform2f(uniforms.lineView, width, height);
      gl.uniform3fv(uniforms.line, palette.fg);
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, lineData.subarray(0, lineCount * 3), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(lineAttributes[0]);
      gl.vertexAttribPointer(lineAttributes[0], 2, gl.FLOAT, false, 12, 0);
      gl.enableVertexAttribArray(lineAttributes[1]);
      gl.vertexAttribPointer(lineAttributes[1], 1, gl.FLOAT, false, 12, 8);
      gl.drawArrays(gl.LINES, 0, lineCount);
      gl.disableVertexAttribArray(lineAttributes[0]);
      gl.disableVertexAttribArray(lineAttributes[1]);
    }

    // The spheres.
    const toward = (amount: number) => palette.fg.map((value, index) => value + (palette.bg[index] - value) * amount) as [number, number, number];
    // Stirred spheres and their glow: an icy blue-white, as in the reference.
    const icy: [number, number, number] = palette.light ? [0.93, 0.97, 1] : [0.86, 0.94, 1];
    gl.useProgram(points);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.uniform2f(uniforms.view, width, height);
    gl.uniform1f(uniforms.ratio, ratio);
    // Mid grey at rest, going white when stirred, on either theme.
    gl.uniform3f(uniforms.base, ...(palette.light ? toward(0.66) : toward(0.3)));
    gl.uniform3f(uniforms.pale, ...icy);
    gl.uniform3fv(uniforms.bg, palette.bg);
    gl.bindBuffer(gl.ARRAY_BUFFER, pointBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, pointData, gl.DYNAMIC_DRAW);
    let release = bind(points);
    gl.drawArrays(gl.POINTS, 0, count);
    release();

    // Their glow, added on top: only stirred spheres give any off.
    gl.useProgram(glows);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    // Screen blending: bunches brighten toward white without clipping into a flat blob.
    gl.blendFunc(gl.ONE_MINUS_DST_COLOR, gl.ONE);
    gl.uniform2f(uniforms.glowView, width, height);
    gl.uniform1f(uniforms.glowRatio, ratio);
    gl.uniform3f(uniforms.glow, ...icy);
    gl.uniform1f(uniforms.strength, palette.light ? 0.03 : 0.036);
    release = bind(glows);
    gl.drawArrays(gl.POINTS, 0, count);
    release();
    gl.depthMask(true);
  };

  return {
    resize,
    /** The cursor moved from a to b (canvas pixels) in `seconds`. */
    stroke(ax: number, ay: number, bx: number, by: number, seconds: number) {
      if (seconds > 0) pull = Math.max(pull, Math.min(1, Math.hypot(bx - ax, by - ay) / seconds / 420));
      stir(ax, ay, bx, by, seconds, 0.8);
    },
    colours(next: SculptureColours) {
      palette = next;
    },
    /** Splashes the spheres near a point. */
    burst(x: number, y: number) {
      bursts.push({ x, y });
    },
    render,
    dispose() {
      disposed = true;
      channel.port1.onmessage = null;
      channel.port1.close();
      canvas.removeEventListener("webglcontextlost", onLost);
      gl.deleteBuffer(pointBuffer);
      gl.deleteBuffer(lineBuffer);
      gl.deleteProgram(points);
      gl.deleteProgram(glows);
      gl.deleteProgram(lines);
    },
  };
}

export type Sculpture = NonNullable<ReturnType<typeof createSculpture>>;
