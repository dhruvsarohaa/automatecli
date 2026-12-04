"use client";

import { useEffect } from "react";
import Lenis from "lenis";

/**
 * Smooth wheel scrolling for the landing page only; the workspace keeps native scrolling.
 * Lenis moves the real window scroll, so the CSS scroll-driven lamp lights follow it frame by frame.
 * Touch keeps native momentum, nested scrollers (the diff) scroll on their own, and reduced motion turns it off.
 */
export function LandingSmoothScroll() {
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let lenis: Lenis | undefined;

    const sync = () => {
      if (reduce.matches) { lenis?.destroy(); lenis = undefined; return; }
      lenis ??= new Lenis({ autoRaf: true, lerp: 0.1, smoothWheel: true, syncTouch: false, allowNestedScroll: true, anchors: true, stopInertiaOnNavigate: true });
    };

    sync();
    reduce.addEventListener("change", sync);
    return () => {
      reduce.removeEventListener("change", sync);
      lenis?.destroy();
    };
  }, []);
  return null;
}
