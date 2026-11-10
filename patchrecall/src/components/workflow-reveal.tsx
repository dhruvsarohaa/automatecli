"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Reveal explanatory illustrations once, without hiding content before hydration. */
export function WorkflowReveal({ children, className, scroll }: { children: ReactNode; className?: string; scroll?: "rise" }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || !('IntersectionObserver' in window)) return;
    // "false" is only ever set here, once JavaScript runs, so CSS can stage an entrance without hiding content when it does not.
    if (element.dataset.revealed !== "true") element.dataset.revealed = "false";
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        element.dataset.revealed = "true";
        observer.disconnect();
      }
    }, { threshold: 0.2 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return <div className={className} ref={ref} data-scroll={scroll}>{children}</div>;
}
