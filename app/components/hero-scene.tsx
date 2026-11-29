"use client";

/* eslint-disable @next/next/no-img-element */

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createSculpture, FLOOR, type Sculpture } from "./particle-sculpture";
import { createGpuSculpture, gpuSculptureSupported } from "./particle-sculpture-gpu";
import { useReducedMotion } from "./use-reduced-motion";

export type HeroSlide = { id: string; title: string; src: string; light?: string };

/** What the hero needs from either sculpture engine. */
type Engine = Pick<Sculpture, "resize" | "stroke" | "colours" | "burst" | "render" | "dispose">;

/** The plane's pose when it sets off. */
const REST = { rx: 60, rz: -25 };
/** Matches `scroll-margin-top` on anchored sections. */
const HEADER_OFFSET = 96;
/** Matches `perspective` on `.stage`. */
const PLANE_PERSPECTIVE = 1800;
/** The sculpture's own camera (particle-sculpture.ts), which the floor shares. */
const PERSPECTIVE = 2400;
/** How far the floor runs, in sculpture units. */
const REACH = 15;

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

/**
 * The hero: `</>` made of tens of thousands of small spheres, standing on a
 * pedestal in the middle of a floor that runs to the edges of the first
 * screen. The spheres are drawn with WebGL (particle-sculpture.ts); the floor
 * is a 2D canvas through the same camera.
 *
 * - Moving the cursor through the sculpture carries its spheres off like water,
 *   glowing as they go; they settle home when the stir dies down. A click
 *   splashes them and sends a ring across the floor.
 * - At rest the form turns slowly as one piece, a ripple runs over it, and pale
 *   patches crawl under its skin. Nothing else stirs it but the cursor.
 * - On wide screens, scrolling pours the spheres into a flat plane showing the
 *   first project, and that plane travels down the page until it lands exactly
 *   on the project's main image; scrolling back up reverses it. That pose is a
 *   pure function of the scroll position.
 *
 * With reduced motion, or when paused, it holds a still pose.
 */
export function HeroScene({ slides, children }: { slides: HeroSlide[]; children: ReactNode }) {
  const field = useRef<HTMLCanvasElement>(null);
  const sphereField = useRef<HTMLCanvasElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const space = useRef<HTMLDivElement>(null);
  const beat = useRef(0);
  const reduced = useReducedMotion();
  const [choice, setChoice] = useState<boolean | null>(null);
  const paused = choice ?? reduced;
  const first = slides[0];

  useEffect(() => {
    const canvas = field.current;
    const dots = sphereField.current;
    const root = scene.current;
    const frameBox = stage.current;
    const object = space.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !dots || !root || !frameBox || !object || !context) return;

    gsap.registerPlugin(ScrollTrigger);
    const html = document.documentElement;
    const hero = canvas.parentElement ?? canvas;
    const wide = window.matchMedia("(min-width: 1021px)");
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
      ? createGpuSculpture(dots, small ? 128 : 352, () => whenReady())
      : createSculpture(dots, small ? 20000 : 50000, () => whenReady());
    // Without WebGL there is no sculpture: show the plane instead.
    if (!sculpture) root.classList.add("is-plain");
    let landing: HTMLElement | null = null;
    let frame = 0;
    let inView = true;
    let pointerX = 0;
    let pointerY = 0;
    let leanX = 0;
    let leanY = 0;
    let open = paused ? 1 : 0;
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
    let ratio = 1;
    let colour = { fg: "240, 239, 234", accent: "255, 90, 54", bg: "12, 13, 15" };

    const readColours = () => {
      const style = window.getComputedStyle(html);
      colour = { fg: rgb(style.getPropertyValue("--fg")), accent: rgb(style.getPropertyValue("--accent")), bg: rgb(style.getPropertyValue("--bg")) };
      const unit = (value: string) => value.split(",").map((part) => Number.parseFloat(part) / 255);
      sculpture?.colours({ fg: unit(colour.fg), accent: unit(colour.accent), bg: unit(colour.bg), light: html.dataset.theme === "light" });
    };
    const resize = () => {
      ratio = Math.min(2, window.devicePixelRatio || 1);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      sculpture?.resize(width, height, ratio);
    };
    const findLanding = () => {
      if (!wide.matches) return null;
      if (!landing?.isConnected) landing = document.querySelector<HTMLElement>(`#project-${first.id} .project-lead .frame`);
      return landing;
    };

    /** Where the sculpture stands on the canvas, and how big a unit is. */
    const place = () => {
      const canvasRect = canvas.getBoundingClientRect();
      const sceneRect = root.getBoundingClientRect();
      const unit = Math.min(window.innerHeight * 0.165, window.innerWidth * (window.innerWidth < 720 ? 0.17 : 0.125));
      return {
        unit,
        centreX: sceneRect.left + sceneRect.width / 2 - canvasRect.left,
        centreY: sceneRect.top + sceneRect.height * 0.5 - canvasRect.top + unit * 0.12,
      };
    };

    /** The floor, the pedestal and the light on them, through the sculpture's camera. */
    const drawFloor = (yaw: number, pitch: number, fade: number) => {
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      if (fade <= 0.002 || width === 0) return;
      const { unit, centreX, centreY } = place();
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      const project = (x: number, z: number): [number, number] | null => {
        const x1 = x * cy + z * sy;
        const z1 = -x * sy + z * cy;
        const y2 = FLOOR * cp - z1 * sp;
        const z2 = FLOOR * sp + z1 * cp;
        const depth = PERSPECTIVE - z2 * unit;
        if (depth < PERSPECTIVE * 0.2) return null;
        const k = PERSPECTIVE / depth;
        return [centreX + x1 * unit * k, centreY - y2 * unit * k];
      };
      /** A straight run on the floor, clipped where it would pass behind the camera. */
      const segment = (ax: number, az: number, bx: number, bz: number) => {
        let from = project(ax, az);
        let to = project(bx, bz);
        if (!from && !to) return;
        if (!from || !to) {
          let low = 0;
          let high = 1;
          for (let step = 0; step < 12; step += 1) {
            const middle = (low + high) / 2;
            const point = from ? project(mix(ax, bx, middle), mix(az, bz, middle)) : project(mix(bx, ax, middle), mix(bz, az, middle));
            if (point) low = middle;
            else high = middle;
          }
          if (from) to = project(mix(ax, bx, low), mix(az, bz, low));
          else from = project(mix(bx, ax, low), mix(bz, az, low));
          if (!from || !to) return;
        }
        context.moveTo(from[0], from[1]);
        context.lineTo(to[0], to[1]);
      };
      const circle = (r: number) => {
        context.beginPath();
        let drawing = false;
        for (let step = 0; step <= 96; step += 1) {
          const angle = (step / 96) * Math.PI * 2;
          const point = project(Math.cos(angle) * r, Math.sin(angle) * r);
          if (!point) {
            drawing = false;
            continue;
          }
          if (drawing) context.lineTo(point[0], point[1]);
          else context.moveTo(point[0], point[1]);
          drawing = true;
        }
      };
      const base = project(0, 0) ?? [centreX, centreY];

      // The floor: a lattice out to the edges of the screen.
      context.lineWidth = 1;
      context.beginPath();
      for (let line = -REACH; line <= REACH; line += 0.75) {
        const span = Math.sqrt(Math.max(0, REACH * REACH - line * line));
        segment(-span, line, span, line);
        segment(line, -span, line, span);
      }
      context.strokeStyle = `rgba(${colour.fg}, 0.13)`;
      context.stroke();

      // Lit under the cursor, and warm under the sculpture.
      context.globalCompositeOperation = "source-atop";
      if (mouseIn > 0.01) {
        const spot = context.createRadialGradient(mouseX, mouseY, 0, mouseX, mouseY, unit * 3);
        spot.addColorStop(0, `rgba(${colour.fg}, ${0.75 * mouseIn})`);
        spot.addColorStop(1, `rgba(${colour.fg}, 0)`);
        context.fillStyle = spot;
        context.fillRect(0, 0, width, height);
      }
      const warm = context.createRadialGradient(base[0], base[1], 0, base[0], base[1], unit * 4.5);
      warm.addColorStop(0, `rgba(${colour.accent}, 0.75)`);
      warm.addColorStop(1, `rgba(${colour.accent}, 0)`);
      context.fillStyle = warm;
      context.fillRect(0, 0, width, height);

      // Thinning out toward the rim instead of ending.
      context.globalCompositeOperation = "destination-in";
      const rim = context.createRadialGradient(base[0], base[1], unit * 2, base[0], base[1], Math.max(width, height) * 0.75);
      rim.addColorStop(0, `rgba(0, 0, 0, ${fade})`);
      rim.addColorStop(1, "rgba(0, 0, 0, 0)");
      context.fillStyle = rim;
      context.fillRect(0, 0, width, height);
      context.globalCompositeOperation = "source-over";

      // The pedestal: a disc with a lit edge, and a wider ring around it.
      circle(2.2);
      context.fillStyle = `rgba(${colour.bg}, ${(0.78 * fade).toFixed(3)})`;
      context.fill();
      context.fillStyle = `rgba(${colour.fg}, ${(0.035 * fade).toFixed(3)})`;
      context.fill();
      context.strokeStyle = `rgba(${colour.fg}, ${(0.42 * fade).toFixed(3)})`;
      context.stroke();
      circle(1.55);
      context.strokeStyle = `rgba(${colour.fg}, ${(0.16 * fade).toFixed(3)})`;
      context.stroke();
      circle(3.3);
      context.setLineDash([2, 6]);
      context.strokeStyle = `rgba(${colour.fg}, ${(0.28 * fade).toFixed(3)})`;
      context.stroke();
      context.setLineDash([]);

      // A ring that spreads from the pedestal each time the form changes.
      const age = (performance.now() - beat.current) / 1000;
      if (beat.current && age < 2.6) {
        circle(2.2 + (age / 2.6) * REACH * 0.6);
        context.lineWidth = 1.5;
        context.strokeStyle = `rgba(${colour.accent}, ${((1 - age / 2.6) ** 1.6 * fade).toFixed(3)})`;
        context.stroke();
        context.lineWidth = 1;
      }
    };

    /** The corners of the travelling plane on the canvas, through the plane's own (CSS) camera. */
    const planeQuad = (tilt: number, turn: number, shiftX: number, shiftY: number, scale: number) => {
      const canvasRect = canvas.getBoundingClientRect();
      const stageRect = frameBox.getBoundingClientRect();
      const plane = object.offsetWidth;
      const originX = stageRect.left - canvasRect.left + object.offsetLeft + plane / 2 + shiftX;
      const originY = stageRect.top - canvasRect.top + object.offsetTop + plane / 4 + shiftY;
      const sinX = Math.sin((tilt * Math.PI) / 180);
      const cosX = Math.cos((tilt * Math.PI) / 180);
      const sinZ = Math.sin((turn * Math.PI) / 180);
      const cosZ = Math.cos((turn * Math.PI) / 180);
      const out: number[] = [];
      for (const [x, y] of [[-0.5, -0.25], [0.5, -0.25], [0.5, 0.25], [-0.5, 0.25]]) {
        const px = x * plane * scale;
        const py = y * plane * scale;
        const x1 = px * cosZ - py * sinZ;
        const y1 = px * sinZ + py * cosZ;
        const k = PLANE_PERSPECTIVE / (PLANE_PERSPECTIVE - y1 * sinX);
        out.push(originX + x1 * k, originY + y1 * cosX * k);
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
        open += ((html.classList.contains("is-ready") ? 1 : 0) - open) * ease(1.8);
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
        arriveTop = HEADER_OFFSET + headRoom;
        const distance = targetRect.top + window.scrollY - arriveTop - 1.5;
        progress = distance > 0 ? clamp(window.scrollY / distance) : 0;
      } else {
        landing?.classList.remove("is-landing");
      }

      const flying = progress > 0.004;
      const landed = progress >= 1;
      const calm = 1 - smooth(0, 0.18, progress);
      const flat = smooth(0.02, 0.86, progress);
      const ambient = 1 - smooth(0.02, 0.34, progress);
      const drift = target ? 0 : clamp(window.scrollY / (window.innerHeight * 0.85));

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
        const go = smooth(0, 1, progress);
        const endScale = targetRect.width / plane;
        scale = mix(1, endScale, go);
        shiftX = mix(restX, targetRect.left + targetRect.width / 2, go) - restX;
        // `restY + scrollY` is where the object sits with the page at the very top.
        shiftY = mix(restY + window.scrollY, arriveTop + targetRect.height / 2, go) - restY;
        corner = mix(corner, (Number.parseFloat(window.getComputedStyle(target).borderTopLeftRadius) || 0) / endScale, go);
      }

      const turn = REST.rz * (1 - flat) + leanX * 10 * calm;
      const tilt = REST.rx * (1 - flat) - leanY * 4 * calm;
      // The spheres pour into the plane first; the plane shows as they go out.
      const gather = target ? smooth(0.0, 0.15, progress) : 0;
      const reveal = sculpture ? (target ? smooth(0.1, 0.19, progress) : 0) : 1;
      root.style.setProperty("--rz", `${turn.toFixed(3)}deg`);
      root.style.setProperty("--rx", `${tilt.toFixed(3)}deg`);
      root.style.setProperty("--tx", `${shiftX.toFixed(2)}px`);
      root.style.setProperty("--ty", `${shiftY.toFixed(2)}px`);
      root.style.setProperty("--s", scale.toFixed(5));
      root.style.setProperty("--amb", (ambient * open).toFixed(3));
      root.style.setProperty("--reveal", reveal.toFixed(3));
      // The plane passes behind the section's type on the way down: hold it back while it does, then bring it up as it lands.
      root.style.setProperty("--veil", (0.5 * smooth(0.2, 0.42, progress) * (1 - smooth(0.84, 1, progress))).toFixed(3));
      root.style.setProperty("--pr", `${corner.toFixed(2)}px`);
      root.style.setProperty("--bw", `${(1 / scale).toFixed(3)}px`);
      // Keep the vanishing point on the object so it does not skew as it travels.
      frameBox.style.perspectiveOrigin = `${(centreX + shiftX).toFixed(1)}px ${(centreY + shiftY).toFixed(1)}px`;

      root.classList.toggle("is-flying", flying && !landed);
      root.classList.toggle("is-landed", landed);
      target?.classList.toggle("is-landing", flying && !landed);

      // Drawn once a frame, from the loop.
      if (inView && advance) {
        const pitch = 0.2 + leanY * 0.06;
        drawFloor(leanX * 0.25, pitch, open * (1 - smooth(0, 0.3, progress)) * (1 - drift * 0.7));
        if (sculpture) {
          const spot = place();
          sculpture.render({
            ...spot,
            // A slow turn of the whole form, and a lean toward the cursor; nothing else moves on its own.
            yaw: Math.sin(clock * 0.2) * 0.55 + leanX * 0.3 - (1 - open) * 1.6,
            pitch,
            delta,
            elapsed,
            scatter: Math.max(1 - open, smooth(0.1, 0.9, drift)),
            gather,
            vanish: target ? smooth(0.11, 0.2, progress) : 0,
            quad: gather > 0 ? planeQuad(tilt, turn, shiftX, shiftY, scale) : null,
            pointerX: mouseX,
            pointerY: mouseY,
            pointerIn: mouseIn,
          });
        }
      }
    };

    const release = () => {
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
        drawFloor(0, 0.2, 1);
        sculpture?.render({
          ...place(), yaw: 0.32, pitch: 0.2, delta: 0, elapsed: 0, scatter: 0, gather: 0, vanish: 0, quad: null,
          pointerX: 0, pointerY: 0, pointerIn: 0,
        });
      };
      still();
      whenReady = still;
      const themeWatch = new MutationObserver(still);
      themeWatch.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
      const sized = new ResizeObserver(still);
      sized.observe(canvas);
      return () => {
        themeWatch.disconnect();
        sized.disconnect();
        sculpture?.dispose();
        root.classList.remove("is-plain");
      };
    }

    const shouldRun = () => !document.hidden && (inView || (findLanding() !== null && progress < 1));
    const loop = () => {
      frame = 0;
      if (!shouldRun()) return;
      render(true);
      frame = window.requestAnimationFrame(loop);
    };
    const run = () => { if (!frame && shouldRun()) frame = window.requestAnimationFrame(loop); };
    whenReady = run;
    const move = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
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
    // A click or tap away from the controls splashes the spheres around it and sends a ring across the floor.
    const press = (event: PointerEvent) => {
      if (!sculpture || !(event.target instanceof Element) || event.target.closest("a, button, input, textarea")) return;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      if (y < 0 || y > rect.height) return;
      sculpture.burst(x, y);
      beat.current = performance.now();
      run();
    };
    // Scroll positions arrive here in the same frame they are applied, so the travelling plane never trails the page.
    const onScroll = () => {
      render(false);
      run();
    };
    const sized = new ResizeObserver(() => {
      resize();
      onScroll();
    });
    const themeWatch = new MutationObserver(readColours);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      run();
    }, { threshold: 0 });

    observer.observe(hero);
    sized.observe(canvas);
    themeWatch.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
    const trigger = ScrollTrigger.create({ start: 0, end: "max", onUpdate: onScroll });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", press, { passive: true });
    html.addEventListener("pointerleave", leave);
    document.addEventListener("visibilitychange", run);
    render(false);
    run();

    return () => {
      observer.disconnect();
      sized.disconnect();
      themeWatch.disconnect();
      trigger.kill();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", press);
      html.removeEventListener("pointerleave", leave);
      document.removeEventListener("visibilitychange", run);
      window.cancelAnimationFrame(frame);
      release();
      sculpture?.dispose();
      root.classList.remove("is-plain");
    };
  }, [paused, first.id]);

  return (
    <>
      <canvas className="hero-field" ref={field} aria-hidden="true" />
      {/* The sculpture (particle-sculpture.ts): over the floor, under the plane that leaves on scroll. */}
      <canvas className="hero-spheres" ref={sphereField} aria-hidden="true" />
      {children}
      <div className={`scene${paused ? " is-paused" : ""}`} ref={scene}>
        <div className="stage" ref={stage} role="img" aria-label="A </> code symbol made of tens of thousands of small spheres, standing on a pedestal. Moving the cursor through it carries the spheres off like water.">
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
