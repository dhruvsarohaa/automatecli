"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

const stages = [
  { id: "workflow-understand", label: "Understand", detail: "Explore the repository" },
  { id: "workflow-change", label: "Change", detail: "Work through a task" },
  { id: "workflow-review", label: "Review", detail: "Inspect the evidence" },
];

export function WorkflowNarrative({ children }: { children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);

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
      <span className="workflow-guide-label">A connected workflow</span>
      <p>One task.<br />A clearer path.</p>
      <nav className="workflow-guide-list" aria-label="Jump to a workflow stage">
        {stages.map((stage, index) => <a href={`#${stage.id}`} key={stage.id} aria-current={active === index ? "step" : undefined}>
          <span className="guide-number">0{index + 1}</span><span><strong>{stage.label}</strong><small>{stage.detail}</small></span>
        </a>)}
      </nav>
      <span className="workflow-guide-foot">Scroll to explore <span aria-hidden="true">↓</span></span>
    </aside>
    <div className="workflow-chapters">{children}</div>
  </div>;
}
