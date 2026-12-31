import { createRibbon, STEPS, STRANDS } from "./sculpture-forms";
/** CPU simulation for devices without WebGL2 floating-point render targets.
 * The same ribbon can be drawn with WebGL1 or a 2D canvas. */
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
  /** Horizontal half-extent of the wave, in sculpture units. */
  span: number;
  /** Progress of the opening, from a single thread to the full wave. */
  launch: number;
  trace?: (points: Float32Array, frame: SculptureFrame, time: number) => void;
  image: ImageData | null;
  /** Seconds since the last frame, capped; 0 holds everything still. */
  delta: number;
  /** Real seconds since the last frame (not capped), for the slower changes; 0 holds them. */
  elapsed: number;
  /** 0 at rest, 1 fully scattered when scrolling away without a target. */
  scatter: number;
  /** 0..1: how far the spheres have poured into `quad`. */
  gather: number;
  /** 0..1: the spheres going out once the plane shows. */
  vanish: number;
  /** Clockwise corners as (x*w, y*w, w) for perspective-correct projection. */
  quad: number[] | null;
  pointerX: number;
  pointerY: number;
  pointerIn: number;
};

/** Pixels; the camera's distance for the form's own perspective. */
const PERSPECTIVE = 2400;
const STEP = 1 / 60;
const CELL = 16;
/** The jiggle's frequencies, in radians a second. */
const JIGGLE_RATES = [5.2, 7.4, 10.1, 13.1];
/** The extra pull of home on a sphere right at its place (per second squared); it fades with distance. */
const HOME_GRIP = 42;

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
attribute vec4 aImage;
varying vec4 vImage;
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
  vImage = aImage;
}`;

const FRAGMENT = `
precision mediump float;
uniform vec3 uBase;
uniform vec3 uPale;
uniform vec3 uBg;
varying vec4 vImage;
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
  vec3 lit = mix(uBg, colour, min(1.0, own * vShade) * (1.0 - vFog * (1.0 - vPale)));
  gl_FragColor = vec4(mix(lit, vImage.rgb, vImage.a), 1.0);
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

const STRIDE = 11;

function createPointBuffers(gl: WebGLRenderingContext) {
  const points = compile(gl, VERTEX, FRAGMENT);
  const glows = compile(gl, GLOW_VERTEX, GLOW_FRAGMENT);
  if (!points || !glows) return null;

  const pointBuffer = gl.createBuffer();
  // Where each attribute sits in a sphere's record: [name, floats, offset].
  const layout: Array<[string, number, number]> = [["aPos", 2, 0], ["aDepth", 1, 2], ["aSize", 1, 3], ["aPale", 1, 4], ["aFog", 1, 5], ["aShade", 1, 6], ["aImage", 4, 7]];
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
  };
  return {
    points, glows, pointBuffer, uniforms, bind,
    dispose() {
      gl.deleteBuffer(pointBuffer);
      gl.deleteProgram(points);
      gl.deleteProgram(glows);
    },
  };
}

export function createSculpture(canvas: HTMLCanvasElement, count: number, onReady?: () => void) {
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: true, powerPreference: "high-performance" });
  const buffers = gl ? createPointBuffers(gl) : null;
  const flat = gl ? null : canvas.getContext("2d");
  if (!buffers && !flat) return null;
  if (flat) count = Math.min(count, 12000);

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
    mass[i] = 0.3 + rand() * rand() * 1.9;
    gu[i] = (i + rand()) / count;
    gv[i] = rand();
    swirl[i] = Math.sin(8 * gu[i] + gv[i] * 3);
    lift[i] = Math.cos(5 * gv[i] - 12 * gu[i]);
    const angle = rand() * Math.PI * 2;
    const reach = 2 + rand() * 4;
    dirX[i] = Math.cos(angle) * reach;
    dirY[i] = Math.sin(angle) * reach * 0.5 - 1.2;
    dirZ[i] = (rand() * 2 - 1) * 2;
    if (rand() < 0.016) {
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
  const cloth = createRibbon();
  let disposed = false;
  queueMicrotask(() => { if (!disposed) onReady?.(); });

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
  const pointData = new Float32Array(count * STRIDE);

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
    if (gl) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    const elapsed = frame.elapsed;
    time += frame.delta;
    const path = cloth.sample(time, frame);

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
    const burstReach = frame.unit * 1.13;
    const cy = Math.cos(frame.yaw);
    const sy = Math.sin(frame.yaw);
    const cp = Math.cos(frame.pitch);
    const sp = Math.sin(frame.pitch);
    const unit = frame.unit;
    const quad = frame.quad;
    const gather = quad ? frame.gather : 0;
    const scatter = frame.scatter;
    // The cursor's gravity well, scaled to the form, and only while the cursor moves.
    pull *= Math.exp(-frame.delta * 2.4);
    pull *= frame.pointerIn;
    const wellReach = unit * 1.7;
    const wellSoft2 = (unit * 0.2) ** 2;
    const gravity = 22 * unit * unit;
    const calmRate = Math.exp(-STEP * 0.95);
    // How far the strong close-up hold reaches, in pixels: beyond a few times this it is gone.
    const homeReach = unit * 0.35;

    // The jiggle's shared frequencies this frame.
    const bandSin = JIGGLE_RATES.map((rate) => Math.sin(time * rate));
    const bandCos = JIGGLE_RATES.map((rate) => Math.cos(time * rate));

    for (let i = 0; i < count; i += 1) {
      const s = seed[i];
      const base = i * STRIDE;
      let apart = clamp((scatter - s * 0.45) / 0.55);
      apart = apart * apart * (3 - 2 * apart);
      if (apart >= 0.999) {
        pointData[base + 3] = 0;
        continue;
      }

      const one = Math.sin(9 * gu[i] - time * 1.07 + 1.8 * gv[i]);
      const two = Math.sin(15 * gu[i] - time * 1.36 - 2.4 * gv[i]);
      const j = i * 3;
      const orbit = jiggle[i];
      const jx = (bandSin[jiggleBand[j]] * jiggleCos[j] + bandCos[jiggleBand[j]] * jiggleSin[j]) * orbit;
      const jy = (bandSin[jiggleBand[j + 1]] * jiggleCos[j + 1] + bandCos[jiggleBand[j + 1]] * jiggleSin[j + 1]) * orbit;
      const jz = (bandSin[jiggleBand[j + 2]] * jiggleCos[j + 2] + bandCos[jiggleBand[j + 2]] * jiggleSin[j + 2]) * orbit;
      const u = gu[i] + gu[i] * (1 - gu[i]) * (one * 0.12 + two * 0.045);
      const column = u * (STEPS - 1);
      const left = Math.min(STEPS - 2, Math.floor(column));
      const row = Math.min(STRANDS - 1, Math.floor(gv[i] * STRANDS));
      const at = (row * STEPS + left) * 4;
      const f = column - left;
      const drift = (0.0009 + 0.074 * s ** 12) * (1 - gather);
      let hx = path[at] + f * (path[at + 4] - path[at]) + dirX[i] * drift + jx * 0.21;
      let hy = path[at + 1] + f * (path[at + 5] - path[at + 1]) + dirY[i] * drift + jy * 0.21;
      let hz = path[at + 2] + f * (path[at + 6] - path[at + 2]) + dirZ[i] * drift + jz * 0.21;
      const heat = (path[at + 3] + f * (path[at + 7] - path[at + 3])) * (0.85 + two * 0.14 + 0.16 * one) + 0.2 * (s - 0.5);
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
        const before = hx;
        hx -= hy * apart * 1.6;
        hy += before * apart * 1.6;
      }

      // Turn, tilt, project.
      const x1 = hx * cy + hz * sy;
      const z1 = -hx * sy + hz * cy;
      const y2 = hy * cp - z1 * sp;
      const z2 = hy * sp + z1 * cp;
      const k = PERSPECTIVE / (PERSPECTIVE - z2 * unit);
      let sx = frame.centreX + x1 * unit * k;
      let sy2 = frame.centreY - y2 * unit * k;

      // The whole surface folds together, with the same bend as the GPU mesh.
      const into = gather;
      if (gather > 0 && quad) {
        const bend = 4 * gather * (1 - gather);
        const phase = gu[i] * 5.7 - 1.7 * gather + 0.65 * (gv[i] - 0.5);
        const a = gu[i] + bend * 0.022 * Math.cos(phase);
        const b = gv[i] + bend * (0.17 * Math.sin(phase) - 0.04);
        const qx = (quad[0] * (1 - a) + quad[3] * a) * (1 - b) + (quad[9] * (1 - a) + quad[6] * a) * b;
        const qy = (quad[1] * (1 - a) + quad[4] * a) * (1 - b) + (quad[10] * (1 - a) + quad[7] * a) * b;
        const w = (quad[2] * (1 - a) + quad[5] * a) * (1 - b) + (quad[11] * (1 - a) + quad[8] * a) * b;
        sx += (qx / w - sx) * into;
        sy2 += (qy / w - sy2) * into;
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

      let lit = heat * (0.96 + 0.08 * z2);
      lit += (0.65 + 0.55 * s - lit) * into;
      lit += (1.32 - lit) * pale[i];

      const pop = 1 + clamp(oz / 260, -0.35, 0.4);
      const grain = 0.52 + s * 0.38;
      const size = Math.max(1, radius[i] * 2 * Math.min(unit, 135) * k * pop * grain) * (1 - apart * 0.8) * (1 - clamp((frame.vanish - s * 0.5) / 0.5));
      const fog = 0.08 - z2 * 0.09 - oz / 900;
      const influence = (1 - into) ** 2 * (0.18 + 0.82 * s);
      pointData[base] = sx + ox * influence;
      pointData[base + 1] = sy2 + oy * influence;
      pointData[base + 2] = clamp(0.5 - (z2 * unit + oz) / (PERSPECTIVE * 0.8));
      pointData[base + 3] = size;
      pointData[base + 4] = Math.max(pale[i], clamp((lit - 0.54) / 0.61)) * (1 - into);
      pointData[base + 5] = fog < 0 ? 0 : fog > 0.45 ? 0.45 : fog;
      pointData[base + 6] = clamp(lit * 1.12, 0.07, 1.18);
      pointData[base + 10] = 0;
      if (into > 0 && frame.image) {
        const { width, height, data } = frame.image;
        const at = 4 * (Math.min(width - 1, Math.floor(gu[i] * width)) + width * Math.min(height - 1, Math.floor(gv[i] * height)));
        pointData[base + 7] = data[at] / 255;
        pointData[base + 8] = data[at + 1] / 255;
        pointData[base + 9] = data[at + 2] / 255;
        const tint = clamp((into - 0.31 - 0.17 * gu[i] - 0.045 * (1 - gv[i])) / 0.46);
        pointData[base + 10] = tint * tint * (3 - 2 * tint);
      }
    }

    // Use the same projected positions and fluid simulation on devices
    // without WebGL. Two flat point colours replace the bloom passes.
    if (flat) {
      flat.setTransform(ratio, 0, 0, ratio, 0, 0);
      flat.clearRect(0, 0, width, height);
      for (let pass = 0; pass < 2; pass++) {
        flat.fillStyle = pass ? (palette.light ? "#525862" : "#f1f5ff") : (palette.light ? "#252629" : "#a4a6aa");
        for (let i = 0; i < pointData.length; i += STRIDE) {
          if ((pointData[i + 4] > 0.52 ? 1 : 0) !== pass) continue;
          const size = pointData[i + 3] * 0.88;
          if (size < 0.4) continue;
          flat.globalAlpha = Math.min(0.95, pointData[i + 6] * 0.72);
          flat.fillRect(pointData[i] - size / 2, pointData[i + 1] - size / 2, size, size);
        }
      }
      return;
    }
    if (!gl || !buffers) return;
    const { points, glows, pointBuffer, uniforms, bind } = buffers;

    // The spheres.
    gl.useProgram(points);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.uniform2f(uniforms.view, width, height);
    gl.uniform1f(uniforms.ratio, ratio);
    gl.uniform3fv(uniforms.base, palette.light ? [0.25, 0.28, 0.32] : [0.66, 0.7, 0.76]);
    gl.uniform3fv(uniforms.pale, palette.fg);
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
    gl.uniform3f(uniforms.glow, 0.86, 0.93, 1);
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
      cloth.pulse(x);
      bursts.push({ x, y });
    },
    render,
    dispose() {
      disposed = true;
      canvas.removeEventListener("webglcontextlost", onLost);
      buffers?.dispose();    },
  };
}

export type Sculpture = NonNullable<ReturnType<typeof createSculpture>>;
