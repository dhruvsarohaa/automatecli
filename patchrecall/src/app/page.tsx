import { ArrowDown, ArrowRight, ArrowUpRight, Brain, Check, ClockCounterClockwise, Code, Folder, GitBranch, Gauge, Cpu, MagnifyingGlass, Stack } from "@phosphor-icons/react/dist/ssr";
import { WorkflowReveal } from "@/components/workflow-reveal";
import { WorkflowNarrative } from "@/components/workflow-narrative";

const phases = ["Prepare", "Baseline", "Recall", "Plan", "Edit", "Checks", "Review", "Save outcome"];

/** Monospace commit stamp, the one detail that identifies a candidate across the page. */
function Stamp({ sha }: { sha: string }) {
  return <span className="stamp"><GitBranch size={12} aria-hidden="true" />{sha}</span>;
}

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
        <h1><span>AI proposes the patch</span> <span>You judge the evidence</span></h1>
        <p>AutomateCLI reads your repository, drafts the change on a separate branch and sets the checks, review findings and project memory beside it. Nothing merges until you decide.</p>
        <div className="landing-actions"><a className="landing-primary" href="/workspace">Open workspace <ArrowRight size={16} /></a><a className="landing-secondary" href="#how-it-works">See how it works <ArrowDown size={16} /></a></div>
      </div>

      <WorkflowReveal className="hero-window" scroll="rise">
        <div className="window-bar"><span className="window-dots" aria-hidden="true"><i /><i /><i /></span><span>calculator / Workbench</span><span className="window-bar-meta">Example run</span></div>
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

    <section className="landing-intro" id="how-it-works">
      <div className="section-kicker"><span>01</span>The workflow</div>
      <div><h2>From context to a considered change</h2><p>A coding tool can propose a change. AutomateCLI brings the repository context, the candidate and its evidence into one place for your review.</p></div>
    </section>

    <section className="landing-steps" id="capabilities" aria-label="How the workflow works">
      <WorkflowNarrative>
        <article className="workflow-step" id="workflow-understand">
          <div className="step-index">01<span>Understand</span></div>
          <div className="step-content"><h3>Start with the repository</h3><p>Connect a project and explore its structure, available checks and recorded context. Ask questions about the committed source.</p><a href="/workspace">Explore a project <ArrowUpRight size={16} /></a></div>
          <WorkflowReveal className="preview" scroll="rise">
            <div className="preview-head"><span>Source map</span><span>Example</span></div>
            <div className="source-map">
              <svg viewBox="0 0 560 220" role="img" aria-label="Source map with the path from the CLI entry point to the add function highlighted">
                <g className="map-edges">
                  <path d="M88 110 C 160 110, 160 50, 232 50" /><path d="M88 110 C 160 110, 160 170, 232 170" />
                  <path d="M328 50 C 380 50, 380 110, 432 110" /><path d="M328 170 C 380 170, 380 110, 432 110" />
                </g>
                <path className="map-path" d="M88 110 C 160 110, 160 50, 232 50 M328 50 C 380 50, 380 110, 432 110" />
                <g className="map-node"><rect x="8" y="94" width="80" height="32" rx="8" /><text x="48" y="114">cli.py</text></g>
                <g className="map-node" data-on><rect x="232" y="34" width="96" height="32" rx="8" /><text x="280" y="54">calc.py</text></g>
                <g className="map-node"><rect x="232" y="154" width="96" height="32" rx="8" /><text x="280" y="174">format.py</text></g>
                <g className="map-node" data-on><rect x="432" y="94" width="120" height="32" rx="8" /><text x="492" y="114">test_calc.py</text></g>
              </svg>
            </div>
            <div className="ask">
              <div className="ask-q"><MagnifyingGlass size={16} />Where is addition tested?</div>
              <p>In <code>tests/test_calc.py</code>, which calls <code>add</code> from <code>src/calc.py:12</code>. The configured check is <code>pytest</code>.</p>
            </div>
          </WorkflowReveal>
        </article>

        <article className="workflow-step" id="workflow-change">
          <div className="step-index">02<span>Work</span></div>
          <div className="step-content"><h3>Give the task room to work</h3><p>Describe a fix or feature. The workbench tracks its phases and keeps the proposed patch separate for inspection.</p><a href="/workspace">Open the workbench <ArrowUpRight size={16} /></a></div>
          <WorkflowReveal className="preview" scroll="rise">
            <div className="preview-head"><span>Describe a change</span><span>Example</span></div>
            <div className="composer">
              <p>Fix the addition function so <code>add(2, 3)</code> returns 5, and keep the existing tests passing</p>
              <div className="composer-foot"><span><GitBranch size={16} />Changes use a separate branch</span><span className="composer-run">Run task <ArrowRight size={14} /></span></div>
            </div>
            <ol className="phase-line">
              {phases.slice(0, 7).map((phase, index) => <li key={phase} data-state={index < 4 ? "done" : index === 4 ? "active" : undefined}>{phase}</li>)}
            </ol>
          </WorkflowReveal>
        </article>

        <article className="workflow-step" id="workflow-review">
          <div className="step-index">03<span>Review</span></div>
          <div className="step-content"><h3>See what supports the result</h3><p>Inspect the patch, recorded checks and reviewer findings alongside the candidate. Decide what to keep and what to do next.</p><a href="/workspace">Review your runs <ArrowUpRight size={16} /></a></div>
          <WorkflowReveal className="preview" scroll="rise">
            <div className="preview-head"><span>Candidate evidence</span><Stamp sha="a41c9e2" /></div>
            <dl className="ledger">
              <div><dt>Patch</dt><dd>1 file · <b>+1</b> <i>−1</i></dd></div>
              <div><dt>Baseline</dt><dd><code>pytest</code> 1 failed · <code>ruff</code> passed</dd></div>
              <div><dt>Candidate</dt><dd><code>pytest</code> passed · <code>ruff</code> passed</dd></div>
              <div><dt>Review</dt><dd>0 findings on a41c9e2</dd></div>
              <div><dt>Memory</dt><dd>Recalled from an earlier run</dd></div>
            </dl>
            <div className="decision"><span>The decision stays with you</span><div><span className="decision-quiet">Discard</span><span className="decision-keep">Keep evidence</span></div></div>
          </WorkflowReveal>
        </article>
      </WorkflowNarrative>
    </section>

    <section className="landing-approach" id="approach" data-scroll="rise">
      <img className="approach-scene" src="/landing-dawn.png" alt="" aria-hidden="true" width={1672} height={941} loading="lazy" />
      <div className="section-kicker"><span>02</span>The approach</div>
      <div><h2><span>Context that carries forward</span> <span>Decisions that stay yours</span></h2><p>Project memory keeps useful context and run evidence available for future work. AutomateCLI is a working prototype: inspect the evidence and review each change before accepting it.</p><a className="landing-primary" href="/workspace">Go to your workspace <ArrowRight size={16} /></a></div>
    </section>
    <footer className="landing-footer"><a className="landing-brand" href="#top"><Stack size={18} />AutomateCLI</a><span>Understand, change, review</span><a href="#top">Back to top</a></footer>
  </main>;
}
