"use client";

import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

const phases = ["Prepare", "Baseline", "Recall", "Plan", "Edit", "Checks", "Review", "Save outcome"];

type Kind = { id: string; title: string; text: string; side: string; panel: ReactNode };

const kinds: Kind[] = [
  {
    id: "bugs", title: "Bug fixing", side: "Workbench",
    text: "Measured against a baseline: the checks that failed before the patch, run again after it",
    panel: <>
      <div className="lp-win-head"><span className="lp-win-title">Make slugify keep accented letters</span><span className="lp-stamp">9c2e7a1</span></div>
      <ol className="lp-phasebar" aria-label="Phases of this run">
        {phases.map((phase, index) => <li key={phase} data-current={index === phases.length - 1 || undefined}>{phase}</li>)}
      </ol>
      <div className="lp-diff">
        <div className="lp-diff-head"><span>src/slug.mjs</span><span className="lp-count"><b>+2</b> <i>−1</i></span></div>
        <div className="lp-diff-body">
          <code data-del>{"-  return title.toLowerCase().replace(/[^a-z0-9]+/g, \"-\");"}</code>
          <code data-add>{"+  const plain = title.normalize(\"NFD\").replace(/[\\u0300-\\u036f]/g, \"\");"}</code>
          <code data-add>{"+  return plain.toLowerCase().replace(/[^a-z0-9]+/g, \"-\");"}</code>
        </div>
      </div>
    </>,
  },
  {
    id: "vulnerabilities", title: "Vulnerabilities", side: "Open work",
    text: "npm lockfile scans and reviews at the exact commit, queued by severity",
    panel: <>
      <div className="lp-win-head"><span className="lp-win-title">Findings</span><span className="lp-stamp">9c2e7a1</span></div>
      <ul className="lp-findings" aria-label="Example review and scan findings">
        <li><b data-level="high">high</b><span><code>cli.mjs:41</code>Title is interpolated into a shell command</span></li>
        <li><b data-level="medium">medium</b><span><code>cli.mjs:58</code>Output path is joined without normalising it</span></li>
        <li><b data-level="medium">moderate</b><span><code>package-lock.json</code>minimist: prototype pollution, fix in range</span></li>
      </ul>
      <p className="lp-win-foot">Reviewed at 9c2e7a1 · npm audit scanned Nov 10, 09:40</p>
    </>,
  },
  {
    id: "issues", title: "Open issues", side: "Open work",
    text: "GitHub issues fetched and ranked easy first, beside findings and TODOs",
    panel: <>
      <div className="lp-win-head"><span className="lp-win-title">Open work</span><span className="lp-win-meta">tiny-slug · 4 open</span></div>
      <ul className="lp-issues" aria-label="Example open issues">
        <li><span>#9</span><span>Typo in the README usage example</span><b data-level="easy">easy</b></li>
        <li><span>#12</span><span>slugify drops accented letters</span><b data-level="medium">medium</b></li>
        <li><span>#15</span><span>Support a custom separator</span><b data-level="medium">medium</b></li>
        <li><span>#7</span><span>Migrate the CLI to an async file API</span><b data-level="hard">hard</b></li>
      </ul>
      <p className="lp-win-foot">GitHub checked Nov 10, 09:40 · difficulty is an estimate</p>
    </>,
  },
];

const sideItems = ["Open work", "Workbench", "Memory", "History", "Connections"];

/** The three kinds of work as tabs; the workspace preview below shows the one selected. */
export function LandingAutomates() {
  const [selected, setSelected] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const kind = kinds[selected];

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const last = kinds.length - 1;
    const next = event.key === "ArrowRight" ? (selected === last ? 0 : selected + 1)
      : event.key === "ArrowLeft" ? (selected === 0 ? last : selected - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (next === null) return;
    event.preventDefault();
    setSelected(next);
    tabs.current[next]?.focus();
  }

  return <>
    <div className="lp-kinds" role="tablist" aria-label="What it automates">
      {kinds.map((item, index) => <button
        key={item.id}
        ref={element => { tabs.current[index] = element; }}
        type="button"
        role="tab"
        id={`lp-kind-${item.id}`}
        className="lp-kind"
        aria-selected={index === selected}
        aria-controls="lp-kind-panel"
        tabIndex={index === selected ? 0 : -1}
        onClick={() => setSelected(index)}
        onKeyDown={onKeyDown}
      >
        <span className="lp-kind-title">{item.title}</span>
        <span className="lp-kind-text">{item.text}</span>
      </button>)}
    </div>
    <div className="lp-field lp-stage lp-bench">
      <div className="lp-win" role="tabpanel" id="lp-kind-panel" aria-labelledby={`lp-kind-${kind.id}`}>
        <div className="lp-win-side" aria-hidden="true">
          <b>tiny-slug</b>
          {sideItems.map(item => <span key={item} data-on={item === kind.side || undefined}>{item}</span>)}
        </div>
        <div className="lp-win-main" key={kind.id}>{kind.panel}</div>
      </div>
    </div>
  </>;
}
