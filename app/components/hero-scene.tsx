"use client";

/* eslint-disable @next/next/no-img-element */

import gsap from "gsap";
import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createSculpture, type Sculpture } from "./particle-sculpture";
import { createGpuSculpture, gpuSculptureSupported } from "./particle-sculpture-gpu";
import { createThreadTrace } from "./sculpture-forms";
import { sampleProject } from "./sculpture-samples";
import { useReducedMotion } from "./use-reduced-motion";

export type HeroSlide = { id: string; title: string; src: string; light?: string };

/** What the hero needs from either sculpture engine. */
type Engine = Pick<Sculpture, "resize" | "stroke" | "colours" | "burst" | "render" | "dispose">;

/** The plane's pose when it sets off. */
const REST = { rx: 35, rz: -12 };
const FLAT_SHEET = 0.328;
const HANDOFF_START = 0.342;
const HANDOFF_END = 0.38;
/** Matches `perspective` on `.stage`. */
const PLANE_PERSPECTIVE = 1800;

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;
const smooth = (from: number, to: number, value: number) => {
  const amount = clamp((value - from) / (to - from));
  return amount * amount * (3 - 2 * amount);
};

/** Reads a CSS colour as `r, g, b` for use in rgba(). */
function rgb(value: string) {
  const probe = document.createElement("span");
  probe.style.color = value;
  document.body.appendChild(probe);
  const out = window.getComputedStyle(probe).color.match(/[\d.]+/g)?.slice(0, 3).join(", ") ?? "128, 128, 128";
  probe.remove();
  return out;
}

/** A single surface opens under the title and folds into the first project. */
export function HeroScene({ slides, children }: { slides: HeroSlide[]; children: ReactNode }) {
  const sphereField = useRef<HTMLCanvasElement>(null);
  const threads = useRef<SVGSVGElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const space = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [choice, setChoice] = useState<boolean | null>(null);
  const paused = choice ?? reduced;
  const first = slides[0];

  useEffect(() => {
    const dots = sphereField.current;
    const overlay = threads.current;
    const root = scene.current;
    const frameBox = stage.current;
    const object = space.current;
    if (!dots || !overlay || !root || !frameBox || !object) return;

    const html = document.documentElement;
    const hero = dots.parentElement ?? dots;
    const trace = createThreadTrace(overlay);
    let image: ImageData | null = null;
    let launch = html.classList.contains("is-ready") || window.scrollY > 0 ? 1 : 0;
    let follow = 0;
    const properties = ["--rx", "--rz", "--tx", "--ty", "--s", "--amb", "--veil", "--pr", "--bw", "--reveal"];
    // Called once the form is built (it is built in slices, so the opening never stalls).
    let whenReady = () => {};
    // The GPU engine where the browser can run it, the CPU engine otherwise (or with ?sim=cpu).
    // A canvas keeps its first kind of context for life, so the choice is made once per canvas.
    const small = window.innerWidth < 720;
    if (!dots.dataset.sim) {
      const forced = new URLSearchParams(window.location.search).get("sim");
      dots.dataset.sim = forced !== "cpu" && gpuSculptureSupported() ? "gpu" : "cpu";
    }
    const sculpture: Engine | null = dots.dataset.sim === "gpu"
      ? createGpuSculpture(dots, small ? 96 : 224, () => whenReady())
      : createSculpture(dots, small ? 20000 : 50000, () => whenReady());
    // Without WebGL there is no sculpture: show the plane instead.
    if (!sculpture) {
      root.classList.add("is-plain");
      dots.dataset.formed = "true";
    }
    let landing: HTMLElement | null = null;
    let inView = true;
    let pointerX = 0;
    let pointerY = 0;
    let leanX = 0;
    let leanY = 0;
    let last = performance.now();
    let clock = 0;
    let progress = 0;
    // The cursor, in canvas pixels, and how present it is.
    let mouseX = 0;
    let mouseY = 0;
    let mouseIn = 0;
    let mouseOn = false;
    let lastMove = 0;
    let width = 0;
    let height = 0;

    const readColours = () => {
      const style = window.getComputedStyle(html);
      const colour = { fg: rgb(style.getPropertyValue("--fg")), bg: rgb(style.getPropertyValue("--bg")) };
      const unit = (value: string) => value.split(",").map((part) => Number.parseFloat(part) / 255);
      const light = html.dataset.theme === "light";
      sculpture?.colours({ fg: unit(colour.fg), accent: unit(colour.fg), bg: unit(colour.bg), light });
      const shot = object.querySelector<HTMLImageElement>(light && first.light ? ".only-light" : "img");
      if (shot && sculpture && !paused) {
        image = null;
        shot.decode().then(() => {
          if (shot.isConnected && light === (html.dataset.theme === "light")) image = sampleProject(shot);
        }).catch(() => { /* The plane can still resolve through a plain crossfade. */ });
      }
    };
    const resize = () => {
      width = dots.clientWidth;
      height = dots.clientHeight;
      const ratio = Math.min(1.75, Math.max(1, window.devicePixelRatio), Math.sqrt(2200000 / Math.max(1, width * height)));
      sculpture?.resize(width, height, ratio);
    };
    const findLanding = () => {
      if (!landing?.isConnected) landing = document.querySelector<HTMLElement>(`#project-${first.id} .project-lead .frame`);
      return landing;
    };

    // Open along the centre line of the loader, then frame the title between the folds.
    const place = (opening = 1) => {
      const area = root.getBoundingClientRect();
      const rect = dots.getBoundingClientRect();
      const fold = smooth(0, FLAT_SHEET, progress);
      const wide = smooth(1.4, 3.5, width / Math.max(1, area.height));
      const scale = Math.min(area.height * mix(0.265, 0.32, wide), width * 0.21);
      const rise = smooth(0, 0.9, opening);
      const unit = scale * (1 - 0.49 * fold) * mix(0.2, 1, smooth(0, 0.6, opening));
      const extent = mix(0.57, width <= 1020 ? 0.36 : 0.275, fold);
      const baseline = area.top - rect.top + follow;
      const rest = baseline + area.height * mix(mix(0.4, 0.12, wide), 0.51, fold);
      return {
        trace,
        unit,
        span: width * extent / Math.max(1, unit),
        centreX: area.left + area.width / 2 - rect.left,
        centreY: mix(window.innerHeight / 2, rest, rise),
      };
    };

    /** The corners of the travelling plane on the canvas, through the plane's own (CSS) camera. */
    const planeQuad = (tilt: number, turn: number, cx: number, cy: number, width: number) => {
      const canvasRect = dots.getBoundingClientRect();
      const stageRect = frameBox.getBoundingClientRect();
      const originX = stageRect.left - canvasRect.left + cx;
      const originY = stageRect.top - canvasRect.top + cy;
      const sinX = Math.sin((tilt * Math.PI) / 180);
      const cosX = Math.cos((tilt * Math.PI) / 180);
      const sinZ = Math.sin((turn * Math.PI) / 180);
      const cosZ = Math.cos((turn * Math.PI) / 180);
      const out: number[] = [];
      for (const [x, y] of [[-0.5, -0.25], [0.5, -0.25], [0.5, 0.25], [-0.5, 0.25]]) {
        const px = x * width;
        const py = y * width;
        const x1 = px * cosZ - py * sinZ;
        const y1 = px * sinZ + py * cosZ;
        // Interpolate in homogeneous coordinates, then divide per particle.
        const w = 1 - y1 * sinX / PLANE_PERSPECTIVE;
        out.push(originX * w + x1, originY * w + y1 * cosX, w);
      }
      return out;
    };

    /** Writes the pose and draws. `advance` moves the time-based parts forward. */
    const render = (advance: boolean) => {
      const now = performance.now();
      let delta = 0;
      let elapsed = 0;
      if (advance) {
        elapsed = Math.min(1, (now - last) / 1000);
        delta = Math.min(0.1, elapsed);
        last = now;
        const ease = (rate: number) => 1 - Math.exp(-delta * rate);
        leanX += (pointerX - leanX) * ease(2.6);
        leanY += (pointerY - leanY) * ease(2.6);
        mouseIn += ((mouseOn ? 1 : 0) - mouseIn) * ease(4);
        // Held during a theme switch: the old theme is a still image, and a moving scene would break along its edge.
        if (html.dataset.vt !== undefined) delta = elapsed = 0;
        clock += delta;
      }

      // Used values, not the rounded offset* ones: the landing is matched to a fraction of a pixel.
      // The box is centred on its left and top by negative margins.
      const used = window.getComputedStyle(object);
      const plane = Number.parseFloat(used.width) || object.offsetWidth;
      const target = findLanding();
      let targetRect: DOMRect | null = null;
      let arriveTop = 0;
      progress = 0;
      if (target) {
        targetRect = target.getBoundingClientRect();
        const article = target.closest(".project");
        const headRoom = article ? targetRect.top - article.getBoundingClientRect().top : 0;
        // Land where the page rests when a link jumps to this project: its heading just under the
        // fixed header. Counting the last pixel and a half as arrived keeps a smooth scroll that
        // settles a fraction short from leaving the plane hovering over a hidden image.
        arriveTop = (article ? parseFloat(getComputedStyle(article).scrollMarginTop) || 0 : 0) + headRoom;
        const distance = targetRect.top + window.scrollY - arriveTop - 1.5;
        progress = distance > 0 ? clamp(window.scrollY / distance) : 0;
      } else {
        landing?.classList.remove("is-landing");
      }

      const flying = progress > 0.004;
      const landed = progress >= 0.995;
      const calm = 1 - smooth(0, 0.18, progress);
      const flat = smooth(0.18, 0.91, progress);
      const ambient = 1 - smooth(0.02, FLAT_SHEET, progress);
      const drift = target ? 0 : clamp(window.scrollY / (window.innerHeight * 0.85));
      // Let the particles settle above the stacked hero copy on narrow screens.
      const narrow = width <= 1020;
      follow = window.scrollY * (narrow
        ? mix(0.1, 0.76, smooth(0.255, 0.645, progress))
        : mix(0.2, 0.76, smooth(0.09, 0.58, progress)));

      let shiftX = 0;
      let shiftY = 0;
      let scale = 1;
      let corner = plane * 0.022;
      const centreX = Number.parseFloat(used.left) || object.offsetLeft + plane / 2;
      const centreY = Number.parseFloat(used.top) || object.offsetTop + plane / 4;
      if (target && targetRect && flying) {
        const box = frameBox.getBoundingClientRect();
        const restX = box.left + centreX;
        const restY = box.top + centreY;
        const go = smooth(narrow ? 0.255 : 0, 0.94, progress);
        const endScale = targetRect.width / plane;
        scale = mix(1, endScale, go);
        shiftX = mix(restX, targetRect.left + targetRect.width / 2, go) - restX;
        // Match the live frame's velocity as well as its position before the swap.
        const travelY = mix(restY + follow, arriveTop + targetRect.height / 2, go);
        shiftY = mix(travelY, targetRect.top + targetRect.height / 2, smooth(0.68, 0.94, progress)) - restY;
        corner = mix(corner, (Number.parseFloat(window.getComputedStyle(target).borderTopLeftRadius) || 0) / endScale, go);
      }

      const turn = REST.rz * (1 - flat) + leanX * 10 * calm;
      const tilt = REST.rx * (1 - flat) - leanY * 4 * calm;
      // Let the surface go completely flat before exposing the matching DOM
      // image behind it. Without a mesh, dissolve the coloured dots directly.
      const gather = smooth(0.008, FLAT_SHEET, progress);
      const textured = dots.dataset.sim === "gpu" && image !== null;
      const develop = textured ? smooth(FLAT_SHEET, HANDOFF_START, progress) : smooth(0.22, FLAT_SHEET, progress);
      const reveal = (sculpture ? develop : 1) * (1 - smooth(0.945, 0.995, progress));
      const fade = smooth(textured ? HANDOFF_START : 0.235, HANDOFF_END, progress);
      // Stay on the same GSAP tick as the type. Scrolling can finish the
      // entrance early, but reversing the scroll never rewinds the loader.
      if (launch < 1 && html.classList.contains("is-ready")) {
        launch = Math.max(launch, Number(dots.dataset.opening ?? 1), smooth(0, 0.12, progress));
      }
      dots.style.transform = overlay.style.transform = progress < HANDOFF_END ? `translateY(${follow.toFixed(2)}px)` : "";
      dots.style.opacity = String((1 - fade) * smooth(0.04, 0.58, launch));
      overlay.style.opacity = String(1 - smooth(0, 0.22, gather));
      root.style.setProperty("--rz", `${turn.toFixed(3)}deg`);
      root.style.setProperty("--rx", `${tilt.toFixed(3)}deg`);
      root.style.setProperty("--tx", `${shiftX.toFixed(2)}px`);
      root.style.setProperty("--ty", `${shiftY.toFixed(2)}px`);
      root.style.setProperty("--s", scale.toFixed(5));
      root.style.setProperty("--amb", (ambient * smooth(0, 0.84, launch)).toFixed(3));
      root.style.setProperty("--reveal", reveal.toFixed(3));
      // The plane passes behind the section's type on the way down: hold it back while it does, then bring it up as it lands.
      const veil = narrow ? 0.66 * smooth(0.305, 0.41, progress) : 0.42 * smooth(0.31, 0.46, progress);
      root.style.setProperty("--veil", (veil * (1 - smooth(0.8, 0.94, progress))).toFixed(3));
      root.style.setProperty("--pr", `${corner.toFixed(2)}px`);
      root.style.setProperty("--bw", `${(1 / scale).toFixed(3)}px`);
      // Keep the vanishing point on the object so it does not skew as it travels.
      frameBox.style.perspectiveOrigin = `${(centreX + shiftX).toFixed(1)}px ${(centreY + shiftY).toFixed(1)}px`;

      root.classList.toggle("is-flying", flying && !landed);
      root.classList.toggle("is-landed", landed);
      target?.classList.toggle("is-landing", flying && progress < 0.945);

      // Drawn once a frame, from the loop.
      if (inView && advance && progress < HANDOFF_END) {
        if (sculpture) {
          sculpture.render({
            ...place(launch),
            launch, image,
            yaw: (Math.sin(clock * 0.29) * 0.065 + leanX * 0.135) * launch,
            pitch: (leanY * 0.14 + Math.sin(clock * 0.42) * 0.08) * launch - 0.34 * gather,
            delta,
            elapsed,
            scatter: smooth(0.1, 0.9, drift),
            gather,
            vanish: textured ? smooth(0.44, 0.89, gather) : fade,
            quad: gather > 0 ? planeQuad(tilt, turn, centreX + shiftX, centreY + shiftY, plane * scale) : null,
            pointerX: mouseX,
            pointerY: mouseY,
            pointerIn: mouseIn * smooth(0.48, 0.96, launch),
          });
        }
      }
    };

    const release = () => {
      dots.style.removeProperty("transform");
      dots.style.removeProperty("opacity");
      overlay.style.removeProperty("transform");
      overlay.style.removeProperty("opacity");
      delete dots.dataset.formed;
      landing?.classList.remove("is-landing");
      properties.forEach((name) => root.style.removeProperty(name));
      frameBox.style.removeProperty("perspective-origin");
      root.classList.remove("is-flying", "is-landed");
    };

    readColours();
    resize();

    // Paused, or with reduced motion: the still pose, drawn once.
    if (paused) {
      release();
      const still = () => {
        readColours();
        resize();
        sculpture?.render({
          ...place(), yaw: 0, pitch: 0, delta: 0, elapsed: 0, scatter: 0, gather: 0, vanish: 0, quad: null,
          launch: 1, image: null,
          pointerX: 0, pointerY: 0, pointerIn: 0,
        });
      };
      still();
      whenReady = still;
      const themeWatch = new MutationObserver(still);
      themeWatch.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
      const sized = new ResizeObserver(still);
      sized.observe(dots);
      return () => {
        themeWatch.disconnect();
        sized.disconnect();
        sculpture?.dispose();
        root.classList.remove("is-plain");
      };
    }

    // Read Lenis's scroll position once per tick and update the canvas and
    // the DOM plane together, including the first frame in reverse.
    let lastScroll = -1;
    let dirty = true;
    const invalidate = () => { dirty = true; };
    const tick = () => {
      if (document.hidden) return;
      const scrolling = lastScroll !== window.scrollY;
      if (!dirty && !scrolling && (!inView || progress >= HANDOFF_END)) return;
      lastScroll = window.scrollY;
      dirty = false;
      render(inView);
    };
    whenReady = () => {
      // Draw once under the curtain so the first visible frame is warm.
      render(true);
      dots.dataset.formed = "true";
      invalidate();
    };
    const move = (event: PointerEvent) => {
      const rect = dots.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const now = performance.now();
      // The cursor's path stirs the spheres it passes through.
      if (mouseOn && now - lastMove < 120) sculpture?.stroke(mouseX, mouseY, x, y, Math.max(8, now - lastMove) / 1000);
      lastMove = now;
      mouseX = x;
      mouseY = y;
      mouseOn = y >= 0 && y <= rect.height;
      if (event.pointerType === "mouse") {
        pointerX = (event.clientX / window.innerWidth) * 2 - 1;
        pointerY = (event.clientY / window.innerHeight) * 2 - 1;
      }
    };
    const leave = () => { mouseOn = false; };
    // A click sends a local ripple through the threads.
    const press = (event: PointerEvent) => {
      if (!sculpture || !(event.target instanceof Element) || event.target.closest("a, button, input, textarea")) return;
      const rect = dots.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (y < 0 || y > rect.height || progress > 0.2 || launch < 0.64) return;
      sculpture.burst(x, y);
    };
    const sized = new ResizeObserver(() => {
      resize();
      invalidate();
    });
    const themeWatch = new MutationObserver(readColours);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      invalidate();
    }, { threshold: 0 });

    observer.observe(hero);
    sized.observe(dots);
    themeWatch.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
    gsap.ticker.add(tick);
    window.addEventListener("resize", invalidate);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", press, { passive: true });
    html.addEventListener("pointerleave", leave);
    document.addEventListener("visibilitychange", invalidate);
    tick();

    return () => {
      observer.disconnect();
      sized.disconnect();
      themeWatch.disconnect();
      gsap.ticker.remove(tick);
      window.removeEventListener("resize", invalidate);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", press);
      html.removeEventListener("pointerleave", leave);
      document.removeEventListener("visibilitychange", invalidate);
      release();
      sculpture?.dispose();
      root.classList.remove("is-plain");
    };
  }, [paused, first.id, first.light]);

  return (
    <>
      {/* The sculpture resolves into the image underneath it. */}
      <canvas className="hero-spheres" ref={sphereField} aria-hidden="true" />
      <svg className="hero-threads" ref={threads} aria-hidden="true">
        <defs>
          <radialGradient id="spark-glow">
            <stop stopColor="var(--accent)" stopOpacity=".7" />
            <stop offset=".28" stopColor="var(--accent)" stopOpacity=".28" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="signal" gradientUnits="userSpaceOnUse">
            <stop stopColor="var(--accent)" stopOpacity="0" />
            <stop offset=".5" stopColor="var(--accent)" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path strokeWidth=".8" opacity=".3" />
        <path strokeWidth="1.6" stroke="url(#signal)" />
        <g visibility="hidden">
          <circle className="halo" r="29" />
          <circle className="spark" r="4" />
        </g>
      </svg>
      {children}
      <div className={`scene${paused ? " is-paused" : ""}`} ref={scene}>
        <div className="stage" ref={stage} role="img" aria-label="Silver threads ripple with the pointer and fold into the first project image on scroll.">
          <div className="stage-space" ref={space}>
            {/* The plane the spheres pour into on scroll, showing the first project, which it lands on. */}
            <div className="layer layer--interface">
              <div className="layer-body deck">
                <span className="glow" />
                <span className="slab" />
                <span className="slab" />
                <span className="slab" />
                <div className="slide is-current">
                  <img className={first.light ? "only-dark" : undefined} src={first.src} alt="" width={1264} height={632} decoding="async" draggable={false} />
                  {first.light ? <img className="only-light" src={first.light} alt="" width={1264} height={632} decoding="async" draggable={false} /> : null}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="stage-ui">
          <a className="sr-only" href={`#project-${first.id}`}>{first.title}: view project</a>
          <button className="scene-toggle" type="button" onClick={() => setChoice(!paused)} aria-label={paused ? "Play the animation" : "Pause the animation"}>
            {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </>
  );
}
