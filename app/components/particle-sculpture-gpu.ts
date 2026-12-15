import type { SculptureColours, SculptureFrame } from "./particle-sculpture";
import { createRibbon, STEPS, STRANDS } from "./sculpture-forms";
import { CELL, createWake } from "./sculpture-wake";

/**
 * The hero sculpture on the GPU (WebGL2): the same forms and feel as the
 * CPU engine (particle-sculpture.ts), but with several times as many spheres
 * and a real bloom.
 *
 * - Each sphere's offset from home, velocity, excitement and paleness live in
 *   float textures; a shader steps them 60 times a second (ping-pong).
 * - Where each sphere's home is this frame (the stretch, its jiggle, the
 *   scatter, the pour into the plane) is worked out in the shaders, from data
 *   textures built once when the page loads.
 * - The cursor's wake is a small grid kept on the CPU (sculpture-wake.ts) and
 *   uploaded as a texture while it is alive.
 * - The spheres are drawn into an offscreen image along with a glow layer; the
 *   glow is blurred at two sizes and added back, so stirred streams bloom.
 *
 * The physics constants are the CPU engine's, ported as they are.
 */

const WIDTH = 512;
const PERSPECTIVE = 2400;
const STEP = 1 / 60;
/** The jiggle's frequencies, in radians a second. */
const JIGGLE_RATES = [5.2, 7.4, 10.1, 13.1];
/** Sphere radius in units: the smallest, and how much larger some are. Smaller than the CPU engine's, as there are more of them. */
const SPHERE_RADIUS = 0.0062;
const SPHERE_SPREAD = 0.0058;

/** WebGL2 with float render targets: what the GPU engine needs. Checked on a throwaway canvas. */
export function gpuSculptureSupported() {
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2");
    if (!gl) return false;
    const ok = !!gl.getExtension("EXT_color_buffer_float");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return ok;
  } catch {
    return false;
  }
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

// ---------- Shaders ----------

/** Where each sphere's home is this frame, shared by the simulation and the drawing. */
const HOME = `
uniform highp sampler2D uRibbon;
uniform highp sampler2D uJig;
uniform highp sampler2D uRate;
uniform highp sampler2D uMisc;
uniform highp sampler2D uScat;
uniform highp sampler2D uMote;
uniform int uWidth;
uniform float uTime;
uniform vec2 uCentre;
uniform float uUnit;
uniform vec4 uTurn;
uniform float uScatter;
uniform float uGather;
uniform vec3 uQuad[4];

const float PERSPECTIVE = ${PERSPECTIVE.toFixed(1)};

// One diagonal front transfers the material from threads to pixels.
float develop(vec2 uv) {
  float offset = 0.17 * uv.x + 0.045 * (1.0 - uv.y);
  return smoothstep(0.31 + offset, 0.77 + offset, uGather);
}

struct Home {
  vec2 screen;
  float z2;
  float k;
  float apart;
  float into;
  float seed;
  float one;
  float two;
  vec3 jig;
  float heat;
};

// The dots and the textured surface use the very same positions and camera.
vec4 ribbonAt(vec2 uv, float one, float two) {
  float u = uv.x + uv.x * (1.0 - uv.x) * (one * 0.12 + two * 0.045);
  float column = u * ${STEPS - 1}.0;
  ivec2 cell = ivec2(min(int(column), ${STEPS - 2}), min(int(uv.y * ${STRANDS}.0), ${STRANDS - 1}));
  return mix(texelFetch(uRibbon, cell, 0), texelFetch(uRibbon, cell + ivec2(1, 0), 0), column - float(cell.x));
}

vec3 project(vec3 p) {
  float x1 = p.x * uTurn.x + p.z * uTurn.y;
  float z1 = -p.x * uTurn.y + p.z * uTurn.x;
  float y2 = p.y * uTurn.z - z1 * uTurn.w;
  float z2 = p.y * uTurn.w + z1 * uTurn.z;
  float k = PERSPECTIVE / (PERSPECTIVE - z2 * uUnit);
  return vec3(uCentre + vec2(x1, -y2) * uUnit * k, z2);
}

// As the cloth opens, one last bend travels along its length. Both the
// displacement and its velocity reach zero at the handoff to the DOM.
vec3 fold(vec2 start, vec2 uv) {
  if (uGather <= 0.0) return vec3(start, 1.0);
  float bend = 4.0 * uGather * (1.0 - uGather);
  float phase = uv.x * 5.7 - 1.7 * uGather + 0.65 * (uv.y - 0.5);
  vec2 sheet = uv + bend * vec2(0.022 * cos(phase), 0.17 * sin(phase) - 0.04);
  vec3 q = mix(mix(uQuad[0], uQuad[1], sheet.x), mix(uQuad[3], uQuad[2], sheet.x), sheet.y);
  return vec3(mix(start, q.xy / q.z, uGather), mix(1.0, q.z, uGather));
}

Home home(ivec2 at) {
  Home h;
  vec4 J = texelFetch(uJig, at, 0);
  vec4 R = texelFetch(uRate, at, 0);
  vec4 S = texelFetch(uScat, at, 0);
  vec4 M = texelFetch(uMote, at, 0);
  vec4 X = texelFetch(uMisc, at, 0);
  h.seed = M.w;
  h.one = sin(9.0 * X.z - uTime * 1.07 + 1.8 * X.w);
  h.two = sin(15.0 * X.z - uTime * 1.36 - 2.4 * X.w);
  h.jig = sin(uTime * R.xyz + J.yzw) * J.x;
  vec4 f = ribbonAt(X.zw, h.one, h.two);
  float drift = (0.0009 + 0.074 * pow(h.seed, 12.0)) * (1.0 - uGather);
  vec3 p = f.xyz + S.xyz * drift + h.jig * 0.21;
  h.heat = f.w * (0.88 + h.two * 0.14 + 0.14 * h.one) + 0.23 * (h.seed - 0.5);
  if (M.x > 0.0) {
    float a = uTime * M.y + M.z;
    p += vec3(cos(a), sin(a * 0.7) * 0.6, sin(a)) * M.x;
  }
  float apart = clamp((uScatter - h.seed * 0.45) / 0.55, 0.0, 1.0);
  apart = apart * apart * (3.0 - 2.0 * apart);
  h.apart = apart;
  p += S.xyz * apart;
  p.xy += vec2(-p.y, p.x) * (apart * 1.6);
  vec3 view = project(p);
  h.screen = uGather > 0.0 ? fold(view.xy, X.zw).xy : view.xy;
  h.z2 = view.z;
  h.k = PERSPECTIVE / (PERSPECTIVE - view.z * uUnit);
  h.into = uGather;
  return h;
}
`;

const FULLSCREEN = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** One step of the stir, for every sphere at once. */
const SIM = `#version 300 es
precision highp float;
precision highp int;
${HOME}
uniform highp sampler2D uOff;
uniform highp sampler2D uVel;
uniform highp sampler2D uField;
uniform vec2 uFieldSize;
uniform float uFieldLive;
uniform vec2 uPointer;
uniform float uPull;
uniform float uWellReach;
uniform float uWellSoft2;
uniform float uGravity;
uniform float uCalmRate;
uniform float uHomeReach;
uniform float uPaleRate;
uniform vec3 uBursts[4];
uniform int uBurstCount;
uniform float uBurstReach;
uniform int uCount;
layout(location = 0) out vec4 outOff;
layout(location = 1) out vec4 outVel;
const float STEP = ${STEP.toFixed(8)};
const float HOME_GRIP = 42.0;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 O = texelFetch(uOff, at, 0);
  vec4 V = texelFetch(uVel, at, 0);
  if (at.y * uWidth + at.x >= uCount) {
    outOff = O;
    outVel = V;
    return;
  }
  Home h = home(at);
  vec4 X = texelFetch(uMisc, at, 0);
  float swirl = X.x;
  float lift = X.y;
  float mass = texelFetch(uRate, at, 0).w;
  float mote = texelFetch(uMote, at, 0).x > 0.0 ? 1.0 : 0.0;
  vec3 o = O.xyz;
  float ex = O.w;
  vec3 v = V.xyz;
  float pale = V.w;
  vec2 p = h.screen + o.xy;
  vec3 a = vec3(0.0);
  // How hard something is acting on it right now.
  float drive = 0.0;
  if (uFieldLive > 0.5 && p.x >= 0.0 && p.y >= 0.0 && p.x < uFieldSize.x && p.y < uFieldSize.y) {
    // The wake behind the cursor: it tows what it passes a little way, so a trail is left behind.
    vec2 f = texture(uField, p / uFieldSize).xy;
    float speed = length(f);
    if (speed > 2.0) {
      float w = min(1.0, speed / 60.0);
      a.xy += (f - v.xy) * 2.2 * w + vec2(-f.y, f.x) * swirl * w * 0.6;
      a.z += speed * lift * 1.2 * w;
      drive = w * 0.7;
    }
  }
  if (uPull > 0.01) {
    // The moving cursor is a gravity well: spheres fall toward it ever harder as they near and swing
    // round it like small planets. Heavy ones are caught and slung out; light ones are left behind.
    vec2 d = uPointer - p;
    float d2 = dot(d, d);
    if (d2 < uWellReach * uWellReach) {
      float dl = sqrt(d2) + 0.001;
      float g = uGravity * mass * uPull * (1.0 - dl / uWellReach) * (dl / (d2 + uWellSoft2));
      float spin = swirl > 0.0 ? 0.6 : -0.6;
      vec2 n = d / dl;
      a.xy += n * g + vec2(-n.y, n.x) * g * spin;
      a.z += lift * g * 0.35;
      drive = max(drive, min(1.0, g / 1800.0));
    }
  }
  // Excitement jumps with whatever acts on a sphere and fades over a couple of seconds.
  ex = drive > ex ? drive : ex * uCalmRate;
  if (ex > 0.01) {
    // While excited, spheres float as if weightless, meandering on their own currents.
    a += vec3(h.one * 320.0 + h.jig.x * 11000.0, h.two * 320.0 + h.jig.y * 11000.0, (h.one - h.two) * 220.0) * ex;
  }
  // Home: barely pulled while excited; once calm, a firm pull that always brings them all the way
  // back, and a much harder hold up close that fades with distance.
  float settled = (1.0 - ex) * (1.0 - ex);
  float away = sqrt(o.x * o.x + o.y * o.y + o.z * o.z * 0.5);
  float near = HOME_GRIP * exp(-away / uHomeReach);
  float spring = 0.4 + 6.8 * settled + near;
  float damp = 0.3 + 3.5 * settled + 1.25 * sqrt(near);
  a -= o * spring + v * damp;
  v += a * STEP;
  o += v * STEP;
  for (int b = 0; b < 4; b++) {
    if (b >= uBurstCount) break;
    vec2 d = h.screen + o.xy - uBursts[b].xy;
    float dl = length(d) + 0.001;
    if (dl < uBurstReach) {
      float f = pow(1.0 - dl / uBurstReach, 1.5);
      v.x += d.x / dl * 1300.0 * f + swirl * 260.0 * f;
      v.y += d.y / dl * 1300.0 * f - 320.0 * f;
      v.z += lift * 800.0 * f;
      ex = max(ex, f);
    }
  }
  // Pale with distance from home, and with speed.
  float moved = length(o.xy) / 45.0 + abs(o.z) / 90.0 + length(v.xy) / 800.0;
  float paleness = max(min(moved, 1.0), mote * 0.35);
  pale += (paleness - pale) * uPaleRate;
  outOff = vec4(o, ex);
  outVel = vec4(v, pale);
}`;

const POINT_VERTEX = `#version 300 es
precision highp float;
precision highp int;
${HOME}
uniform highp sampler2D uOff;
uniform highp sampler2D uVel;
uniform vec2 uView;
uniform float uRatio;
uniform highp sampler2D uImage;
uniform float uHasImage;
out vec4 vImage;
out float vPale;
out float vFog;
out float vShade;
void main() {
  ivec2 at = ivec2(gl_VertexID % uWidth, gl_VertexID / uWidth);
  Home h = home(at);
  vPale = 0.0;
  vFog = 0.0;
  vShade = 0.0;
  vImage = vec4(0.0);
  if (h.apart >= 0.999) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec3 o = texelFetch(uOff, at, 0).xyz;
  float pale = texelFetch(uVel, at, 0).w;
  float lit = h.heat * (0.96 + 0.08 * h.z2);
  lit = mix(lit, 0.65 + 0.55 * h.seed, h.into);
  lit = mix(lit, 1.32, pale);
  float pop = 1.0 + clamp(o.z / 260.0, -0.35, 0.4);
  float radius = texelFetch(uScat, at, 0).w;
  float grain = 0.52 + h.seed * 0.38;
  float size = max(1.0, radius * 2.0 * min(uUnit, 135.0) * h.k * pop * grain) * (1.0 - h.apart * 0.8);
  vec2 s = h.screen + o.xy * (1.0 - h.into) * (1.0 - h.into) * (0.18 + 0.82 * h.seed);
  if (h.into > 0.0 && uHasImage > 0.5) {
    vec2 uv = texelFetch(uMisc, at, 0).zw;
    vImage = vec4(textureLod(uImage, uv, 0.0).rgb, develop(uv));
  }
  vec2 c = s / uView * 2.0 - 1.0;
  float depth = clamp(0.5 - (h.z2 * uUnit + o.z) / (PERSPECTIVE * 0.8), 0.0, 1.0);
  gl_Position = vec4(c.x, -c.y, depth * 2.0 - 1.0, 1.0);
  gl_PointSize = max(size, 0.0) * uRatio;
  vPale = max(pale, smoothstep(0.54, 1.15, lit));
  vFog = clamp(0.08 - h.z2 * 0.09 - o.z / 900.0, 0.0, 0.45);
  vShade = clamp(lit * 1.12, 0.07, 1.18);
}`;

const POINT_FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 uBase;
uniform vec3 uPale;
uniform vec3 uBg;
uniform float uGlow;
uniform float uVanish;
in float vPale;
in float vFog;
in float vShade;
in vec4 vImage;
layout(location = 0) out vec4 outColour;
layout(location = 1) out vec4 outGlow;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  vec3 n = vec3(p.x, -p.y, sqrt(1.0 - r2));
  float own = 0.6 + 0.4 * max(dot(n, normalize(vec3(-0.5, 0.6, 0.65))), 0.0);
  // Stirred spheres look lit from within, so they lose most of their own shading.
  own = mix(own, 1.0, vPale * 0.4);
  vec3 colour = mix(uBase, uPale, vPale);
  vec3 lit = mix(uBg, colour, min(1.0, own * vShade) * (1.0 - vFog * (1.0 - vPale)));
  float alpha = (1.0 - uVanish) * (0.73 + 0.27 * vPale);
  outColour = vec4(mix(lit, vImage.rgb, vImage.a), 1.0) * alpha;
  outGlow = vec4(mix(uBase, uPale, vPale * 0.26) * (vPale + 0.24) * uGlow * own * (1.0 - vImage.a), 1.0) * alpha;
}`;

// Join adjacent threads into strips, repeating the endpoints to bridge rows
// with zero-area triangles. The final projection matches CSS perspective.
const STRIP = 2 * (STEPS + 1);
const SHEET_VERTEX = `#version 300 es
precision highp float;
precision highp int;
${HOME}
uniform vec2 uView;
out vec2 vUv;
out vec3 vCloth;
void main() {
  int id = clamp(gl_VertexID % ${STRIP} - 1, 0, ${2 * STEPS - 1});
  int row = gl_VertexID / ${STRIP} + id % 2;
  vUv = vec2(float(id / 2) / ${STEPS - 1}.0, float(row) / ${STRANDS - 1}.0);
  float one = sin(9.0 * vUv.x - uTime * 1.07 + 1.8 * vUv.y);
  float two = sin(15.0 * vUv.x - uTime * 1.36 - 2.4 * vUv.y);
  vec4 fibre = ribbonAt(vUv, one, two);
  vec3 view = project(fibre.xyz);
  vCloth = vec3(fibre.w, view.z, develop(vUv));
  vec3 sheet = fold(view.xy, vUv);
  vec2 ndc = (sheet.xy / uView * 2.0 - 1.0) * vec2(1.0, -1.0);
  gl_Position = vec4(ndc * sheet.z, 0.0, sheet.z);
}`;

const SHEET_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uImage;
uniform float uGather;
uniform float uTime;
uniform float uScatter;
uniform float uHasImage;
uniform float uGlow;
uniform vec3 uSteel;
uniform vec3 uInk;
in vec2 vUv;
in vec3 vCloth;
layout(location = 0) out vec4 outColour;
layout(location = 1) out vec4 outGlow;

// Filter the individual threads when the surface turns edge-on.
float thread(float x, float radius) {
  float pixel = max(fwidth(x), 0.001);
  float d = abs(fract(x + 0.5) - 0.5);
  return (1.0 - smoothstep(radius - pixel * 0.5, radius + pixel * 0.5, d))
    * (1.0 - smoothstep(0.4, 1.1, pixel));
}

void main() {
  float u = vUv.x;
  float v = vUv.y;
  float wave = sin(6.283 * u - uTime * 0.69 + 2.1 * v);
  float warp = v + 0.017 * wave * sin(3.14159 * v);
  float hair = thread(warp * 62.0, 0.082);
  float cord = thread(warp * 13.0, 0.018);
  float hem = exp(-min(v, 1.0 - v) * 104.0);
  float ripple = 0.5 + 0.5 * cos(41.0 * warp + 2.5 * wave - uTime * 0.53);
  float glint = pow(0.5 + 0.5 * cos(10.2 * u - 1.38 * uTime + 3.8 * v), 7.0);
  float facing = clamp(0.68 + 0.16 * vCloth.y, 0.16, 1.0);
  float heat = clamp(vCloth.x * facing, 0.025, 1.6);
  float gleam = (0.24 + 0.76 * ripple) * hair + 0.33 * cord + 0.76 * hem;
  float shine = (0.12 + gleam + 0.22 * glint) * heat;
  float opacity = min(0.94, shine) * (1.0 - uScatter);
  vec3 silver = mix(uSteel, uInk, smoothstep(0.3, 1.4, heat + 0.45 * gleam + 0.28 * glint));
  vec4 silk = vec4(silver * opacity, opacity);

  // The texture replaces the light on the same moving surface. No separate
  // rectangular mask passes over the wave during the transition.
  vec2 p = abs(vUv - 0.5) * vec2(2.0, 1.0) - vec2(0.96, 0.46);
  float edge = length(max(p, 0.0)) + min(max(p.x, p.y), 0.0) - 0.04;
  float aa = max(fwidth(edge), 0.0001);
  float coverage = 1.0 - smoothstep(-0.5 * aa, 0.5 * aa, edge);
  float border = smoothstep(-1.5 * aa, -0.5 * aa, edge);
  float light = 0.5 + 0.5 * cos(5.7 * u - 1.7 * uGather + 0.65 * (v - 0.5));
  vec3 colour = texture(uImage, vUv).rgb;
  float reveal = vCloth.z * uHasImage;
  colour = mix(colour, uInk, 0.14 * border + 0.16 * light * (1.0 - uGather) + 0.09 * sin(reveal * 3.14159));
  outColour = mix(silk, vec4(colour * coverage, coverage), reveal);
  outGlow = vec4(silver * uGlow * min(shine, 1.5), 1.0) * opacity * (1.0 - reveal);
}`;

/** A 9-tap gaussian along one direction, using linear filtering to read two texels per tap. */
const BLUR = `#version 300 es
precision highp float;
uniform sampler2D uSource;
uniform vec2 uStep;
in vec2 vUv;
out vec4 outColour;
void main() {
  vec3 c = texture(uSource, vUv).rgb * 0.2270270;
  c += (texture(uSource, vUv + uStep * 1.3846154).rgb + texture(uSource, vUv - uStep * 1.3846154).rgb) * 0.3162162;
  c += (texture(uSource, vUv + uStep * 3.2307692).rgb + texture(uSource, vUv - uStep * 3.2307692).rgb) * 0.0702703;
  outColour = vec4(c, 1.0);
}`;

/** The spheres, with the two blurred glows added on top; the page shows through wherever nothing is drawn. */
const COMPOSITE = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uBloomNear;
uniform sampler2D uBloomFar;
uniform float uNear;
uniform float uFar;
in vec2 vUv;
out vec4 outColour;
void main() {
  vec4 scene = texture(uScene, vUv);
  vec3 glow = texture(uBloomNear, vUv).rgb * uNear + texture(uBloomFar, vUv).rgb * uFar;
  float alpha = clamp(scene.a + max(glow.r, max(glow.g, glow.b)), 0.0, 1.0);
  outColour = vec4(min(scene.rgb + glow, vec3(alpha)), alpha);
}`;

type Program = { program: WebGLProgram; uniform: (name: string) => WebGLUniformLocation | null };

export function createGpuSculpture(canvas: HTMLCanvasElement, rows: number, onReady?: () => void) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, powerPreference: "high-performance" });
  if (!gl || !gl.getExtension("EXT_color_buffer_float")) return null;
  const count = WIDTH * rows;

  const build = (vertex: string, fragment: string): Program | null => {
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
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn(gl.getProgramInfoLog(program));
      return null;
    }
    const cache = new Map<string, WebGLUniformLocation | null>();
    return {
      program,
      uniform(name) {
        if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, name));
        return cache.get(name) ?? null;
      },
    };
  };
  const sim = build(FULLSCREEN, SIM);
  const points = build(POINT_VERTEX, POINT_FRAGMENT);
  const sheet = build(SHEET_VERTEX, SHEET_FRAGMENT);
  const blur = build(FULLSCREEN, BLUR);
  const composite = build(FULLSCREEN, COMPOSITE);
  if (!sim || !points || !sheet || !blur || !composite) return null;
  const programs = [sim, points, sheet, blur, composite];

  // ---------- Textures and targets ----------
  const textures: WebGLTexture[] = [];
  const framebuffers: WebGLFramebuffer[] = [];
  const texture = (width: number, height: number, internal: number, format: number, type: number, filter: number, data: ArrayBufferView | null = null) => {
    const made = gl.createTexture() as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    textures.push(made);
    return made;
  };
  const target = (attachments: WebGLTexture[], depth?: WebGLRenderbuffer) => {
    const fb = gl.createFramebuffer() as WebGLFramebuffer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    attachments.forEach((attachment, index) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, attachment, 0));
    if (depth) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.drawBuffers(attachments.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    framebuffers.push(fb);
    return complete ? fb : null;
  };

  // The state: offset + excitement, velocity + paleness. Two of each, to read one and write the other.
  const state = [0, 1].map(() => {
    const off = texture(WIDTH, rows, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
    const vel = texture(WIDTH, rows, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
    return { off, vel, fb: target([off, vel]) };
  });
  if (state.some((entry) => !entry.fb)) return null;
  let read = 0;

  // The data each sphere is built from, uploaded once the form is sampled.
  const DATA = ["uJig", "uRate", "uMisc", "uScat", "uMote"] as const;
  const data = DATA.map(() => texture(WIDTH, rows, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST));
  const imageTex = texture(1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
  let image: ImageData | null = null;
  const cloth = createRibbon();
  const ribbon = texture(STEPS, STRANDS, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);

  // The wake.
  const wake = createWake();
  let fieldTexture = texture(1, 1, gl.RG16F, gl.RG, gl.FLOAT, gl.LINEAR, new Float32Array(2));
  let fieldWasLive = false;

  // The scene (colour and glow) and the two bloom sizes; sized to the canvas on resize.
  let sceneFb: WebGLFramebuffer | null = null;
  let sceneColour: WebGLTexture | null = null;
  let sceneGlow: WebGLTexture | null = null;
  let depthBuffer: WebGLRenderbuffer | null = null;
  const bloom: Array<{ tex: WebGLTexture; fb: WebGLFramebuffer | null; width: number; height: number }> = [];

  const emptyVao = gl.createVertexArray();

  // ---------- Building the form, a slice at a time ----------
  let ready = false;
  let disposed = false;
  const channel = new MessageChannel();
  const prepare = function* (): Generator<void, void, void> {
    const rand = random(3);
    const packs = DATA.map(() => new Float32Array(count * 4));
    const [jig, rate, misc, scat, mote] = packs;
    for (let i = 0; i < count; i += 1) {
      const u = (i + rand()) / count;
      const v = rand();
      const seed = rand();
      mote[i * 4 + 3] = seed;
      jig.set([0.008 + rand() * 0.016, rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2], i * 4);
      const band = () => JIGGLE_RATES[Math.floor(rand() * JIGGLE_RATES.length)];
      rate.set([band(), band(), band(), 0.3 + rand() * rand() * 1.9], i * 4);
      misc.set([Math.sin(8 * u + v * 3), Math.cos(5 * v - 12 * u), u, v], i * 4);
      const angle = rand() * Math.PI * 2;
      const reach = 2 + rand() * 4;
      scat.set([Math.cos(angle) * reach, Math.sin(angle) * reach * 0.5 - 1.2, (rand() * 2 - 1) * 2, SPHERE_RADIUS + rand() * SPHERE_SPREAD], i * 4);
      if (rand() < 0.016) mote.set([0.22 + rand() * 0.85, (0.15 + rand() * 0.3) * (rand() > 0.5 ? 1 : -1), rand() * Math.PI * 2, seed], i * 4);
      if (i % 8192 === 0) yield;
    }
    // One texture per slice: each is a few megabytes.
    for (let index = 0; index < DATA.length; index += 1) {
      gl.bindTexture(gl.TEXTURE_2D, data[index]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WIDTH, rows, gl.RGBA, gl.FLOAT, packs[index]);
      yield;
    }
  };
  const builder = prepare();
  const work = () => {
    if (disposed || ready) return;
    const end = performance.now() + 4;
    let result = builder.next();
    while (!result.done && performance.now() < end) result = builder.next();
    if (result.done) {
      ready = true;
      onReady?.();
    } else {
      channel.port2.postMessage(0);
    }
  };
  channel.port1.onmessage = work;
  channel.port2.postMessage(0);

  // ---------- State ----------
  let width = 0;
  let height = 0;
  let ratio = 1;
  let palette: SculptureColours = { fg: [0.94, 0.94, 0.92], accent: [1, 0.35, 0.21], bg: [0.05, 0.05, 0.06], light: false };
  let lost = false;
  let carry = 0;
  let time = 0;
  let pull = 0;
  let bursts: Array<{ x: number; y: number }> = [];
  const onLost = (event: Event) => {
    event.preventDefault();
    lost = true;
  };
  canvas.addEventListener("webglcontextlost", onLost);

  const resize = (cssWidth: number, cssHeight: number, pixelRatio: number) => {
    width = cssWidth;
    height = cssHeight;
    ratio = pixelRatio;
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    wake.resize(width, height);
    gl.deleteTexture(fieldTexture);
    fieldTexture = texture(wake.cols, wake.rows, gl.RG16F, gl.RG, gl.FLOAT, gl.LINEAR, new Float32Array(wake.cols * wake.rows * 2));
    fieldWasLive = false;
    // The scene and bloom targets, at the canvas's pixel size.
    for (const old of [sceneColour, sceneGlow, ...bloom.map((entry) => entry.tex)]) if (old) gl.deleteTexture(old);
    if (sceneFb) gl.deleteFramebuffer(sceneFb);
    bloom.forEach((entry) => entry.fb && gl.deleteFramebuffer(entry.fb));
    if (depthBuffer) gl.deleteRenderbuffer(depthBuffer);
    const w = canvas.width;
    const h = canvas.height;
    sceneColour = texture(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST);
    sceneGlow = texture(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    depthBuffer = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    sceneFb = target([sceneColour, sceneGlow], depthBuffer);
    bloom.length = 0;
    for (const scale of [2, 2, 4, 4]) {
      const bw = Math.max(1, Math.round(w / scale));
      const bh = Math.max(1, Math.round(h / scale));
      const tex = texture(bw, bh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
      bloom.push({ tex, fb: target([tex]), width: bw, height: bh });
    }
  };

  /** Binds the shared data textures and the home uniforms to a program. */
  const applyHome = (program: Program, frame: SculptureFrame, gather: number, scatter: number) => {
    gl.useProgram(program.program);
    DATA.forEach((name, index) => {
      gl.activeTexture(gl.TEXTURE0 + index);
      gl.bindTexture(gl.TEXTURE_2D, data[index]);
      gl.uniform1i(program.uniform(name), index);
    });
    gl.uniform1i(program.uniform("uWidth"), WIDTH);
    gl.activeTexture(gl.TEXTURE0 + 11);
    gl.bindTexture(gl.TEXTURE_2D, ribbon);
    gl.uniform1i(program.uniform("uRibbon"), 11);
    gl.uniform1f(program.uniform("uTime"), time);
    gl.uniform2f(program.uniform("uCentre"), frame.centreX, frame.centreY);
    gl.uniform1f(program.uniform("uUnit"), frame.unit);
    gl.uniform4f(program.uniform("uTurn"), Math.cos(frame.yaw), Math.sin(frame.yaw), Math.cos(frame.pitch), Math.sin(frame.pitch));
    gl.uniform1f(program.uniform("uScatter"), scatter);
    gl.uniform1f(program.uniform("uGather"), gather);
    if (frame.quad && gather > 0) gl.uniform3fv(program.uniform("uQuad"), frame.quad);
  };
  const bindState = (program: Program, index: number) => {
    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, state[index].off);
    gl.uniform1i(program.uniform("uOff"), 8);
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D, state[index].vel);
    gl.uniform1i(program.uniform("uVel"), 9);
  };
  const sample = (program: Program, name: string, unit: number, tex: WebGLTexture | null) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(program.uniform(name), unit);
  };

  const render = (frame: SculptureFrame) => {
    if (lost || width === 0 || height === 0 || !sceneFb) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!ready) return;

    time += frame.delta;
    gl.activeTexture(gl.TEXTURE0 + 11);
    gl.bindTexture(gl.TEXTURE_2D, ribbon);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, STEPS, STRANDS, gl.RGBA, gl.FLOAT, cloth.sample(time, frame));

    // Fixed steps, so the stir feels the same at any frame rate.
    carry += frame.delta;
    let steps = 0;
    while (carry >= STEP && steps < 2) {
      carry -= STEP;
      steps += 1;
    }
    if (steps === 2) carry = 0;
    if (steps) wake.settle(STEP * steps);

    // The wake, uploaded while it is alive and cleared once when it dies.
    if (wake.live || fieldWasLive) {
      gl.bindTexture(gl.TEXTURE_2D, fieldTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, wake.cols, wake.rows, gl.RG, gl.FLOAT, wake.pack());
      fieldWasLive = wake.live;
    }

    // The cursor's gravity well, scaled to the form, and only while the cursor moves.
    pull *= Math.exp(-frame.delta * 2.4);
    pull *= frame.pointerIn;
    const unit = frame.unit;
    const gather = frame.quad ? frame.gather : 0;
    const scatter = frame.scatter;

    // ---- Simulate ----
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(emptyVao);
    for (let step = 0; step < steps; step += 1) {
      const write = 1 - read;
      gl.bindFramebuffer(gl.FRAMEBUFFER, state[write].fb);
      gl.viewport(0, 0, WIDTH, rows);
      applyHome(sim, frame, gather, scatter);
      bindState(sim, read);
      sample(sim, "uField", 10, fieldTexture);
      gl.uniform2f(sim.uniform("uFieldSize"), wake.cols * CELL, wake.rows * CELL);
      gl.uniform1f(sim.uniform("uFieldLive"), wake.live ? 1 : 0);
      gl.uniform2f(sim.uniform("uPointer"), frame.pointerX, frame.pointerY);
      gl.uniform1f(sim.uniform("uPull"), pull);
      gl.uniform1f(sim.uniform("uWellReach"), unit * 1.7);
      gl.uniform1f(sim.uniform("uWellSoft2"), (unit * 0.2) ** 2);
      gl.uniform1f(sim.uniform("uGravity"), 22 * unit * unit);
      gl.uniform1f(sim.uniform("uCalmRate"), Math.exp(-STEP * 0.95));
      gl.uniform1f(sim.uniform("uHomeReach"), unit * 0.35);
      gl.uniform1f(sim.uniform("uPaleRate"), Math.min(1, STEP * 7));
      gl.uniform1f(sim.uniform("uBurstReach"), unit * 1.13);
      gl.uniform1i(sim.uniform("uCount"), count);
      // A click applies once, in the first step of the frame.
      const now = step === 0 ? bursts.slice(0, 4) : [];
      const packed = new Float32Array(12);
      now.forEach((burst, index) => packed.set([burst.x, burst.y, 1], index * 3));
      gl.uniform3fv(sim.uniform("uBursts"), packed);
      gl.uniform1i(sim.uniform("uBurstCount"), now.length);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      read = write;
    }
    if (steps) bursts = [];

    // ---- Draw the scene: colour and glow ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFb);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.DEPTH, 0, [1]);

    if (frame.image && frame.image !== image) {
      gl.activeTexture(gl.TEXTURE0 + 13);
      gl.bindTexture(gl.TEXTURE_2D, imageTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, frame.image);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      image = frame.image;
    }
    gl.bindVertexArray(emptyVao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (gather < 1 || frame.image) {
      applyHome(sheet, frame, gather, scatter);
      sample(sheet, "uImage", 13, imageTex);
      gl.uniform1f(sheet.uniform("uHasImage"), frame.image ? 1 : 0);
      gl.uniform1f(sheet.uniform("uGlow"), palette.light ? 0 : 0.39);
      gl.uniform3fv(sheet.uniform("uSteel"), palette.light ? [0.23, 0.27, 0.32] : [0.52, 0.61, 0.74]);
      gl.uniform2f(sheet.uniform("uView"), width, height);
      gl.uniform3fv(sheet.uniform("uInk"), palette.fg);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, STRIP * (STRANDS - 1));
    }

    // Crossfade on the surface itself. Point size alone cannot fade the
    // smallest dots because WebGL clamps them to at least one pixel.
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    applyHome(points, frame, gather, scatter);
    bindState(points, read);
    sample(points, "uImage", 13, imageTex);
    gl.uniform1f(points.uniform("uHasImage"), frame.image ? 1 : 0);
    gl.uniform2f(points.uniform("uView"), width, height);
    gl.uniform1f(points.uniform("uRatio"), ratio);
    gl.uniform1f(points.uniform("uVanish"), frame.vanish);
    gl.uniform3fv(points.uniform("uBase"), palette.light ? [0.25, 0.28, 0.32] : [0.66, 0.7, 0.76]);
    gl.uniform3fv(points.uniform("uPale"), palette.fg);
    gl.uniform3fv(points.uniform("uBg"), palette.bg);
    gl.uniform1f(points.uniform("uGlow"), palette.light ? 0 : 0.28);
    if (frame.vanish < 1) gl.drawArrays(gl.POINTS, 0, count);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    // ---- Bloom: blur the glow at half size, then wider at a quarter ----
    gl.useProgram(blur.program);
    const pass = (source: WebGLTexture | null, sourceWidth: number, sourceHeight: number, into: (typeof bloom)[number], dx: number, dy: number, spread: number) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, into.fb);
      gl.viewport(0, 0, into.width, into.height);
      sample(blur, "uSource", 11, source);
      gl.uniform2f(blur.uniform("uStep"), (dx * spread) / sourceWidth, (dy * spread) / sourceHeight);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    pass(sceneGlow, canvas.width, canvas.height, bloom[0], 1, 0, 1.6);
    pass(bloom[0].tex, bloom[0].width, bloom[0].height, bloom[1], 0, 1, 1.6);
    pass(bloom[1].tex, bloom[1].width, bloom[1].height, bloom[2], 1, 0, 2.2);
    pass(bloom[2].tex, bloom[2].width, bloom[2].height, bloom[3], 0, 1, 2.2);

    // ---- Composite onto the canvas ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(composite.program);
    sample(composite, "uScene", 11, sceneColour);
    sample(composite, "uBloomNear", 12, bloom[1].tex);
    sample(composite, "uBloomFar", 13, bloom[3].tex);
    gl.uniform1f(composite.uniform("uNear"), palette.light ? 0.25 : 0.4);
    gl.uniform1f(composite.uniform("uFar"), palette.light ? 0.3 : 0.5);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  };

  return {
    /** Which engine this is, for the canvas's data-sim stamp. */
    kind: "gpu" as const,
    count,
    resize,
    /** The cursor moved from a to b (canvas pixels) in `seconds`. */
    stroke(ax: number, ay: number, bx: number, by: number, seconds: number) {
      if (seconds > 0) pull = Math.max(pull, Math.min(1, Math.hypot(bx - ax, by - ay) / seconds / 420));
      wake.stir(ax, ay, bx, by, seconds, 0.8);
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
      channel.port1.onmessage = null;
      channel.port1.close();
      canvas.removeEventListener("webglcontextlost", onLost);
      textures.forEach((made) => gl.deleteTexture(made));
      framebuffers.forEach((fb) => gl.deleteFramebuffer(fb));
      if (depthBuffer) gl.deleteRenderbuffer(depthBuffer);
      gl.deleteVertexArray(emptyVao);
      programs.forEach((entry) => gl.deleteProgram(entry.program));
    },
  };
}

