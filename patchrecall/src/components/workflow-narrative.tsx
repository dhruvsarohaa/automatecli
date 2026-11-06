"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

export type WorkflowStep = { id: string; label: string; content: ReactNode; panel: ReactNode };

/** Step text scrolls on the left while one pinned window on the right shows the view for the step in focus. */
export function WorkflowNarrative({ steps }: { steps: WorkflowStep[] }) {
  const container = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const root = container.current;
    if (!root || !("IntersectionObserver" in window)) return;
    const chapters = [...root.querySelectorAll<HTMLElement>(".workflow-step")];
    // A step is in focus while it crosses the middle band of the viewport.
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) setActive(chapters.indexOf(entry.target as HTMLElement));
    }, { rootMargin: "-45% 0px -45% 0px", threshold: 0 });
    for (const chapter of chapters) observer.observe(chapter);
    return () => observer.disconnect();
  }, []);

  return <div className="workflow-story" ref={container}>
    <div className="workflow-chapters">
      {steps.map((step, index) => <article className="workflow-step" id={step.id} key={step.id} data-on={active === index || undefined}>
        <div className="step-content"><div className="step-index">0{index + 1}<span>{step.label}</span></div>{step.content}</div>
        {/* Below the stage breakpoint the pinned window is hidden and each step carries its own view. */}
        <div className="step-inline-panel"><div className="panel-body inline-window" data-on={active === index || undefined}>{step.panel}</div></div>
      </article>)}
    </div>
    <div className="workflow-stage">
      <img className="stage-scene" src="/landing-dawn.png" alt="" aria-hidden="true" width={1672} height={941} loading="lazy" />
      <div className="stage-window">
        <div className="window-bar">
          <span className="window-dots" aria-hidden="true"><i /><i /><i /></span>
          <nav className="stage-tabs" aria-label="Jump to a workflow step">
            {steps.map((step, index) => <a href={`#${step.id}`} key={step.id} aria-current={active === index ? "step" : undefined}>{step.label}</a>)}
          </nav>
          <span className="window-bar-meta">Example run</span>
        </div>
        <div className="stage-panels">
          {steps.map((step, index) => <div className="panel-body stage-panel" key={step.id} data-on={active === index || undefined} aria-hidden={active !== index}>{step.panel}</div>)}
        </div>
      </div>
    </div>
  </div>;
}
