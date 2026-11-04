"use client";

import { useEffect } from "react";
import Lenis from "lenis";

/** Keep one wheel-scroll controller for the document, with native nested and touch scrolling. */
export function SmoothScroll() {
  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let lenis: Lenis | undefined;
    const sync = () => {
      // Radix owns the scroll lock while its dialog is mounted, including its exit.
      const dialogOpen = Boolean(document.querySelector('[role="dialog"]'));
      const shouldSmooth = !preference.matches && !dialogOpen;
      if (!shouldSmooth && lenis) {
        lenis.destroy();
        lenis = undefined;
      } else if (shouldSmooth && !lenis) {
        lenis = new Lenis({ autoRaf: true, lerp: 0.14, smoothWheel: true, syncTouch: false, allowNestedScroll: true, anchors: true, stopInertiaOnNavigate: true });
      }
    };

    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });
    preference.addEventListener("change", sync);
    return () => {
      preference.removeEventListener("change", sync);
      observer.disconnect();
      lenis?.destroy();
    };
  }, []);
  return null;
}
