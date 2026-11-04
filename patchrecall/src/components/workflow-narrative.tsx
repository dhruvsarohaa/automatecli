"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown } from "@phosphor-icons/react/dist/ssr";

const stages = [
  { id: "workflow-understand", label: "Understand", detail: "Explore the repository" },
  { id: "workflow-change", label: "Work", detail: "Run in a worktree" },
  { id: "workflow-review", label: "Review", detail: "Inspect the evidence" },
];

export function WorkflowNarrative({ children }: { children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const landing = container.current?.closest(".landing");
    if (!landing) return;
    // Let Lenis own anchor motion without a competing native fragment jump.
    // With reduced motion (or no Lenis), links retain their browser behavior.
    const navigate = (event: Event) => {
      if (!(event instanceof MouseEvent) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (!document.documentElement.classList.contains("lenis")) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
      if (!link || !landing.contains(link) || !document.getElementById(link.hash.slice(1))) return;
      event.preventDefault();
      if (window.location.hash !== link.hash) window.history.pushState(null, "", link.hash);
    };
    landing.addEventListener("click", navigate);
    return () => landing.removeEventListener("click", navigate);
  }, []);

  useEffect(() => {
    const root = container.current;
    if (!root || !("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const index = stages.findIndex((stage) => stage.id === entry.target.id);
          if (index >= 0) setActive(index);
        }
      }
    }, { rootMargin: "-25% 0px -45% 0px", threshold: 0 });
    for (const stage of stages) {
      const node = root.querySelector(`#${stage.id}`);
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, []);

  return <div className="workflow-story" ref={container}>
    <aside className="workflow-guide" aria-label="Workflow stages">
      <span className="workflow-guide-label">The run, step by step</span>
      <p>Source to<br /> candidate commit</p>
      <nav className="workflow-guide-list" aria-label="Jump to a workflow stage">
        {stages.map((stage, index) => <a href={`#${stage.id}`} key={stage.id} aria-current={active === index ? "step" : undefined}>
          <span className="guide-number">0{index + 1}</span><span><strong>{stage.label}</strong><small>{stage.detail}</small></span>
        </a>)}
      </nav>
      <span className="workflow-guide-foot">Scroll to explore <ArrowDown size={16} aria-hidden="true" /></span>
    </aside>
    <div className="workflow-chapters">{children}</div>
  </div>;
}
