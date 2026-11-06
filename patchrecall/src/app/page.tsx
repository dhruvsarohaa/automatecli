import type { CSSProperties } from "react";
import { ArrowRight, ArrowUpRight, Brain, Check, ClockCounterClockwise, Code, Folder, GitBranch, Gauge, Cpu, MagnifyingGlass, Stack } from "@phosphor-icons/react/dist/ssr";
import { WorkflowReveal } from "@/components/workflow-reveal";
import { WorkflowNarrative } from "@/components/workflow-narrative";
import { CopyStartCommand } from "@/components/copy-start-command";
import { BenchmarkProofCells } from "@/components/benchmark-proof";

const phases = ["Prepare", "Baseline", "Recall", "Plan", "Edit", "Checks", "Review", "Save outcome"];

/** Monospace commit stamp, the one detail that identifies a candidate across the page. */
function Stamp({ sha }: { sha: string }) {
  return <span className="stamp"><GitBranch size={12} aria-hidden="true" />{sha}</span>;
}

/** Position in a staggered entrance, read by the panel transitions in landing.css. */
const order = (index: number) => ({ "--i": index }) as CSSProperties;

const sourceMapPanel = <>
  <div className="preview-head"><span>Source map</span><span>calculator</span></div>
  <div className="source-map">
    <svg viewBox="0 0 560 220" role="img" aria-label="Source map with the path from the CLI entry point to the add function highlighted">
      <g className="map-edges">
        <path d="M88 110 C 160 110, 160 50, 232 50" /><path d="M88 110 C 160 110, 160 170, 232 170" />
        <path d="M328 50 C 380 50, 380 110, 432 110" /><path d="M328 170 C 380 170, 380 110, 432 110" />
      </g>
      <path className="map-path" pathLength={1} d="M88 110 C 160 110, 160 50, 232 50 M328 50 C 380 50, 380 110, 432 110" />
      <g className="map-node"><rect x="8" y="94" width="80" height="32" rx="8" /><text x="48" y="114">cli.py</text></g>
      <g className="map-node" data-on style={order(1)}><rect x="232" y="34" width="96" height="32" rx="8" /><text x="280" y="54">calc.py</text></g>
      <g className="map-node"><rect x="232" y="154" width="96" height="32" rx="8" /><text x="280" y="174">format.py</text></g>
      <g className="map-node" data-on style={order(2)}><rect x="432" y="94" width="120" height="32" rx="8" /><text x="492" y="114">test_calc.py</text></g>
    </svg>
  </div>
  <div className="ask">
    <div className="ask-q"><MagnifyingGlass size={16} />Where is addition tested?</div>
    <p>In <code>tests/test_calc.py</code>, which calls <code>add</code> from <code>src/calc.py:12</code>. The configured check is <code>pytest</code>.</p>
  </div>
</>;

const workPanel = <>
  <div className="preview-head"><span>Describe a change</span><span>automatecli/fix-add</span></div>
  <div className="composer">
    <p>Fix the addition function so <code>add(2, 3)</code> returns 5, and keep the existing tests passing</p>
    <div className="composer-foot"><span><GitBranch size={16} />Changes use a separate worktree</span><span className="composer-run">Run task <ArrowRight size={14} /></span></div>
  </div>
  <ol className="phase-line">
    {phases.slice(0, 7).map((phase, index) => <li key={phase} style={order(index)} data-state={index < 4 ? "done" : index === 4 ? "active" : undefined}>{phase}</li>)}
  </ol>
  <ol className="run-log" aria-label="Run log">
    <li style={order(0)}><b>Prepare</b>worktree automatecli/fix-add from main</li>
    <li style={order(1)}><b>Baseline</b>pytest 1 failed · ruff passed</li>
    <li style={order(2)}><b>Recall</b>Tests live in tests/</li>
    <li style={order(3)}><b>Plan</b>edit add in src/calc.py</li>
    <li style={order(4)} data-state="active"><b>Edit</b>writing src/calc.py</li>
  </ol>
</>;

const evidencePanel = <>
  <div className="preview-head"><span>Candidate evidence</span><Stamp sha="a41c9e2" /></div>
  <dl className="ledger">
    <div style={order(0)}><dt>Patch</dt><dd>1 file · <b>+1</b> <i>−1</i></dd></div>
    <div style={order(1)}><dt>Baseline</dt><dd><code>pytest</code> 1 failed · <code>ruff</code> passed</dd></div>
    <div style={order(2)}><dt>Candidate</dt><dd><code>pytest</code> <b>passed</b> · <code>ruff</code> <b>passed</b></dd></div>
    <div style={order(3)}><dt>Review</dt><dd>0 findings on a41c9e2 · full coverage</dd></div>
    <div style={order(4)}><dt>Memory</dt><dd>Recalled from an earlier run</dd></div>
  </dl>
  <div className="decision" style={order(5)}><span>The decision stays with you</span><div><span className="decision-quiet">Discard</span><span className="decision-keep">Keep evidence</span></div></div>
</>;

const steps = [
  { id: "workflow-understand", label: "Understand", panel: sourceMapPanel, content: <>
    <h3>Start with the repository</h3>
    <p>Open a GitHub URL, a local Git repository or a folder without Git. Explore the source, configured checks and memory indexed locally in SQLite.</p>
    <p className="step-detail">Graph recall through Graphiti and Neo4j is optional. Local only mode keeps every lookup on your machine.</p>
    <a href="/workspace">Explore a project <ArrowUpRight size={16} /></a>
  </> },
  { id: "workflow-change", label: "Work", panel: workPanel, content: <>
    <h3>A separate worktree for every change</h3>
    <p>Run Aider, a supported signed-in account CLI or the structured fixer. Models can run locally, including Ollama at <code>127.0.0.1:11434</code>.</p>
    <p className="step-detail">Folders without Git use managed snapshots, with a conflict-checked, explicit apply to the original.</p>
    <a href="/workspace">Open the workbench <ArrowUpRight size={16} /></a>
  </> },
  { id: "workflow-review", label: "Review", panel: evidencePanel, content: <>
    <h3>The review belongs to the commit</h3>
    <p>A review counts only when it names the exact candidate commit and covers all supplied changes. Inspect it beside the patch and the recorded checks.</p>
    <p className="step-detail">Choose Greptile hosted review, a model endpoint or the AutomateCLI reviewer. Review can also be skipped explicitly.</p>
    <a href="/workspace">Review your runs <ArrowUpRight size={16} /></a>
  </> },
];

export default function HomePage() {
  return <main className="landing">
    <section className="landing-hero" id="top" data-scroll="leave">
      <img className="hero-scene" src="/landing-dawn.png" alt="Sunrise over a range of mountains with valleys of cloud" width={1672} height={941} fetchPriority="high" />
      <nav className="landing-nav" aria-label="Main navigation">
        <a className="landing-brand" href="#top"><Stack size={20} />AutomateCLI</a>
        <div className="landing-nav-links"><a href="#how-it-works">How it works</a><a href="#capabilities">Capabilities</a><a href="#approach">Our approach</a></div>
        <a className="landing-nav-action" href="/workspace">Open workspace</a>
      </nav>
      <div className="landing-hero-copy">
        <h1><span>Every patch arrives</span> <span>with its evidence</span></h1>
        <p>AutomateCLI runs your coding agent on a separate worktree, then records the checks and the review for that exact commit. Your checkout stays untouched until you decide.</p>
        <div className="landing-actions"><a className="landing-primary" href="/workspace">Open workspace <ArrowRight size={16} /></a><CopyStartCommand /></div>
      </div>

      <WorkflowReveal className="hero-window" scroll="rise">
        <div className="window-bar"><span className="window-dots" aria-hidden="true"><i /><i /><i /></span><span>127.0.0.1:3000 / calculator</span><span className="window-bar-meta">Example run</span></div>
        <div className="window-body">
          <aside className="window-rail" aria-hidden="true">
            <span><Folder size={16} />Project</span>
            <span data-active><Code size={16} />Workbench</span>
            <span><Brain size={16} />Memory</span>
            <span><ClockCounterClockwise size={16} />History</span>
            <span><Gauge size={16} />Performance</span>
            <span><Cpu size={16} />Engines</span>
          </aside>
          <div className="window-main">
            <div className="terminal-strip" aria-label="Example terminal run">
              <div><b>$</b> automatecli run &quot;Fix add so add(2, 3) returns 5&quot;</div>
              <div><i>→</i> worktree automatecli/fix-add <i>·</i> baseline pytest <em>1 failed</em></div>
              <div><i>→</i> candidate <Stamp sha="a41c9e2" /> <i>·</i> pytest <strong>passed</strong> <i>·</i> ruff <strong>passed</strong> <i>·</i> review 0 findings</div>
            </div>
            <div className="window-task">
              <span className="window-label">Current attempt</span>
              <p>Fix the addition function so <code>add(2, 3)</code> returns 5</p>
              <div className="window-meta"><Stamp sha="a41c9e2" /><span>main → automatecli/fix-add</span></div>
            </div>
            <div className="diff">
              <div className="diff-head"><span>src/calc.py</span><span className="diff-count"><b>+1</b> <i>−1</i></span></div>
              <div className="diff-line"><span>12</span><code>def add(a, b):</code></div>
              <div className="diff-line del"><span>13</span><code>    return a - b</code></div>
              <div className="diff-line add"><span>13</span><code>    return a + b</code></div>
            </div>
            <div className="receipt">
              <div><span className="window-label">Checks</span><strong>2 of 2 passed</strong><small>pytest · ruff</small></div>
              <div><span className="window-label">Review</span><strong>0 findings</strong><small>on a41c9e2</small></div>
              <div><span className="window-label">Memory</span><strong>1 recalled</strong><small>Tests live in tests/</small></div>
            </div>
          </div>
          <aside className="window-progress" aria-hidden="true">
            <span className="window-label">Progress</span>
            {phases.map((phase, index) => <span key={phase} data-state={index < 6 ? "done" : index === 6 ? "active" : undefined}><i>{index < 6 ? <Check size={10} weight="bold" /> : null}</i>{phase}</span>)}
          </aside>
        </div>
      </WorkflowReveal>
    </section>

    <section className="landing-proof" aria-label="What stays on your machine">
      <dl className="proof-grid">
        <div><dt>127.0.0.1 only</dt><dd>The dashboard never leaves your machine</dd></div>
        <div><dt>Separate worktree</dt><dd>Your checkout is never edited</dd></div>
        <div><dt>Local SQLite memory</dt><dd>No model API needed to remember</dd></div>
        <div><dt>Commit-bound review</dt><dd>A review must name the exact commit</dd></div>
        <BenchmarkProofCells />
      </dl>
      <p className="works-with">Works with <span>Aider</span><span>Ollama</span><span>Greptile</span><span>Graphiti</span><span>Signed-in account CLIs</span></p>
    </section>

    <section className="landing-intro" id="how-it-works">
      <div><div className="section-kicker">The workflow</div><h2>One candidate, a record you can inspect</h2></div>
      <p>Start with the source. Run a change in its own worktree. Compare the baseline, checks and review for the same commit.</p>
    </section>

    <section className="landing-steps" id="capabilities" aria-label="How the workflow works">
      <WorkflowNarrative steps={steps} />
    </section>

    <section className="landing-limits" aria-labelledby="limits-heading">
      <div className="limits-copy">
        <div className="section-kicker">The limits</div>
        <h2 id="limits-heading">What it refuses to do</h2>
        <p>Limits are checked before a model sees your code. Anything over them is rejected and recorded, never quietly cut short.</p>
      </div>
      <dl className="limits-sheet">
        <div><dt>Changed files</dt><dd>24 max</dd></div>
        <div><dt>Diff</dt><dd>48,000 bytes max</dd></div>
        <div><dt>Review context</dt><dd>128,000 bytes max</dd></div>
        <div><dt>Oversized input</dt><dd data-refuse>Rejected, never truncated</dd></div>
        <div><dt>Review without the exact commit</dt><dd data-refuse>Not counted</dd></div>
        <div><dt>Convention without passing checks and a clean review</dt><dd data-refuse>Not accepted</dd></div>
      </dl>
    </section>

    <section className="landing-approach" id="approach" data-scroll="rise">
      <img className="approach-scene" src="/landing-dawn.png" alt="" aria-hidden="true" width={1672} height={941} loading="lazy" />
      <div className="section-kicker">The approach</div>
      <div><h2><span>Evidence that carries forward</span> <span>Decisions that stay yours</span></h2><p>Run outcomes are journaled locally for future work. Recall from them is experimental. AutomateCLI is a working prototype: inspect the evidence and review each change before accepting it.</p><a className="landing-primary" href="/workspace">Go to your workspace <ArrowRight size={16} /></a></div>
    </section>
    <footer className="landing-footer"><a className="landing-brand" href="#top"><Stack size={18} />AutomateCLI</a><span>Understand, change, review</span><a href="#top">Back to top</a></footer>
  </main>;
}
