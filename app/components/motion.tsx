"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import Snap from "lenis/snap";
import { useEffect } from "react";

/** Shortest time the opening curtain stays down, measured from navigation start. */
const CURTAIN_MS = 850;
/** Where a scroll that comes to rest nearby settles: each project, Experience and Contact. */
const SNAP_TARGETS = ".project, #experience, #contact";

/**
 * The page's motion layer. Markup opts in through data attributes, so every
 * section stays readable, server-rendered HTML:
 *
 *   data-rise   words rise out of a mask when the element enters
 *   data-fade   element fades up when it enters
 *   data-scrub  words light up in step with the scroll position
 *   data-intro  hero elements that enter once the curtain lifts
 *
 * Under prefers-reduced-motion nothing is hidden and native scrolling is kept.
 */
export function Motion() {
  useEffect(() => {
    const root = document.documentElement;
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia();
    let curtain = 0;

    media.add("(prefers-reduced-motion: reduce)", () => {
      root.classList.add("is-ready");
    });

    media.add("(prefers-reduced-motion: no-preference)", () => {
      const lenis = new Lenis({ anchors: true, lerp: 0.1 });
      lenis.on("scroll", ScrollTrigger.update);
      const tick = (time: number) => lenis.raf(time * 1000);
      gsap.ticker.add(tick);
      gsap.ticker.lagSmoothing(0);

      // Gentle snapping, only with a mouse or trackpad: a scroll that stops close to a section
      // start glides onto it, resting where its anchor link would (under the fixed header).
      const snap = window.matchMedia("(hover: hover) and (pointer: fine)").matches
        ? new Snap(lenis, { type: "proximity", distanceThreshold: "28%", debounce: 260, duration: 0.85, easing: (t) => 1 - Math.pow(1 - t, 4) })
        : null;
      let snaps: Array<() => void> = [];
      const placeSnaps = () => {
        if (!snap) return;
        snaps.forEach((remove) => remove());
        snaps = gsap.utils.toArray<HTMLElement>(SNAP_TARGETS).map((element) => {
          const offset = Number.parseFloat(window.getComputedStyle(element).scrollMarginTop) || 0;
          const top = element.getBoundingClientRect().top + window.scrollY - offset;
          return snap.add(Math.round(Math.min(top, lenis.limit)));
        });
      };
      placeSnaps();

      // Opening: wait for the curtain, then bring the hero in.
      const alreadyOpen = root.classList.contains("is-ready") || window.scrollY > 40;
      if (alreadyOpen) {
        root.classList.add("is-ready");
      } else {
        gsap.set("[data-intro]", { opacity: 0, y: 22 });
        gsap.set(".top > *", { opacity: 0, y: -14 });
        const canvas = document.querySelector<HTMLCanvasElement>(".hero-spheres");
        const intro = gsap.timeline({ paused: true, defaults: { ease: "power3.out" } });
        intro
          .to("[data-intro]", { opacity: 1, y: 0, duration: 0.75, stagger: 0.055, clearProps: "transform,opacity" }, 0.68)
          .to(".top > *", { opacity: 1, y: 0, duration: 0.8, stagger: 0.04, clearProps: "transform,opacity" }, 0.55);
        // CSS can start the counter before hydration. From the instant it
        // lifts, a single timeline controls the counter, the name and the wave.
        const counter = document.querySelector(".curtain-count");
        const deadline = Math.max(performance.now() + 850, CURTAIN_MS + 550);
        const lift = () => {
          const counting = counter?.getAnimations().some(animation => animation.playState === "running");
          if (performance.now() < deadline && window.scrollY < 1 && (counting || (canvas && !canvas.dataset.formed))) {
            curtain = window.setTimeout(lift, 24);
            return;
          }
          // Match the actual heading to the signature in the last frame of
          // the counter, then move it home without touching document layout.
          const signature = document.querySelector<HTMLElement>(".curtain .name-line");
          const title = document.querySelector<HTMLElement>("#hero-name .name-line");
          if (signature && title && window.scrollY < 1 && !root.classList.contains("is-ready")) {
            const start = signature.getBoundingClientRect();
            const end = title.getBoundingClientRect();
            const scale = start.height / end.height;
            if (counter) {
              intro.fromTo(counter, { visibility: "visible" }, {
                yPercent: -35, opacity: 0, duration: 0.38, ease: "power2.inOut", clearProps: "visibility,transform,opacity",
              }, 0);
            }
            if (canvas) {
              intro.fromTo(canvas, { attr: { "data-opening": 0 } }, {
                attr: { "data-opening": 1 }, duration: 1.42, ease: "none",
              }, 0);
            }
            intro.fromTo(title, {
              x: start.left - end.left, y: start.top - end.top, scale, transformOrigin: "0 0",
            }, {
              x: 0, y: 0, scale: 1, duration: 1.22, ease: "sine.inOut", clearProps: "transform,transformOrigin",
            }, 0);
          }
          root.classList.add("is-ready");
          intro.play();
        };
        curtain = window.setTimeout(lift, Math.max(0, CURTAIN_MS - performance.now()));
      }

      gsap.utils.toArray<HTMLElement>("[data-rise]").forEach((element) => {
        gsap.from(element.querySelectorAll(".wi"), {
          yPercent: 118,
          duration: 1.15,
          ease: "expo.out",
          stagger: 0.07,
          scrollTrigger: { trigger: element, start: "top 90%", once: true },
        });
      });

      gsap.set("[data-fade]", { opacity: 0, y: 36 });
      ScrollTrigger.batch("[data-fade]", {
        start: "top 92%",
        once: true,
        onEnter: (batch) => gsap.to(batch, { opacity: 1, y: 0, duration: 1.05, ease: "power3.out", stagger: 0.09, overwrite: true, clearProps: "transform,opacity" }),
      });

      gsap.utils.toArray<HTMLElement>("[data-scrub]").forEach((element) => {
        gsap.fromTo(element.querySelectorAll(".wi"), { opacity: 0.14 }, {
          opacity: 1,
          ease: "none",
          stagger: 0.12,
          scrollTrigger: { trigger: element, start: "top 82%", end: "bottom 48%", scrub: true },
        });
      });

      // Layout below can shift as media and fonts settle.
      let refresh = 0;
      const observer = new ResizeObserver(() => {
        window.clearTimeout(refresh);
        refresh = window.setTimeout(() => {
          ScrollTrigger.refresh();
          placeSnaps();
        }, 150);
      });
      observer.observe(document.body);

      return () => {
        window.clearTimeout(curtain);
        window.clearTimeout(refresh);
        observer.disconnect();
        gsap.ticker.remove(tick);
        snap?.destroy();
        lenis.destroy();
        root.classList.add("is-ready");
      };
    });

    return () => media.revert();
  }, []);

  return null;
}
