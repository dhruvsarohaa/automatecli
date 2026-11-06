"use client";

import { useEffect } from "react";
import Lenis from "lenis";

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** Write scroll progress into CSS variables on [data-scroll] elements; CSS turns it into transforms. */
function updateScrollScenes() {
  const viewport = window.innerHeight;
  for (const node of document.querySelectorAll<HTMLElement>("[data-scroll]")) {
    const rect = node.getBoundingClientRect();
    let progress: number;
    if (node.dataset.scroll === "leave") progress = clamp(-rect.top / Math.max(1, rect.height)); // 0 at rest, 1 once scrolled past
    else progress = clamp((viewport - rect.top) / (viewport * .7)); // 0 below the fold, 1 once well inside it
    node.style.setProperty("--scroll", progress.toFixed(4));
  }
}

/** Keep one wheel-scroll controller for the document, with native nested and touch scrolling. */
export function SmoothScroll() {
  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let lenis: Lenis | undefined;
    let frame = 0;
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; updateScrollScenes(); }); };
    const clearScenes = () => { for (const node of document.querySelectorAll<HTMLElement>("[data-scroll]")) node.style.removeProperty("--scroll"); };
    const sync = () => {
      // Radix owns the scroll lock while its dialog is mounted, including its exit.
      const dialogOpen = Boolean(document.querySelector('[role="dialog"]'));
      const shouldSmooth = !preference.matches && !dialogOpen;
      if (!shouldSmooth && lenis) {
        lenis.destroy();
        lenis = undefined;
      } else if (shouldSmooth && !lenis) {
        lenis = new Lenis({ autoRaf: true, duration: 1.3, easing: (t: number) => Math.min(1, 1.001 - Math.pow(2, -10 * t)), wheelMultiplier: 0.9, smoothWheel: true, syncTouch: false, allowNestedScroll: true, anchors: { offset: -24 }, stopInertiaOnNavigate: true });
        // Scroll scenes run off Lenis's own loop, so motion and scroll share one frame.
        lenis.on("scroll", updateScrollScenes);
      }
      if (preference.matches) clearScenes(); else schedule();
    };

    sync();
    // Native scroll still drives scenes when Lenis is paused for a dialog.
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });
    preference.addEventListener("change", sync);
    return () => {
      preference.removeEventListener("change", sync);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
      cancelAnimationFrame(frame);
      lenis?.destroy();
    };
  }, []);
  return null;
}
