import { ArrowRight, ArrowUpRight, Brain, Check, ClockCounterClockwise, Code, Folder, GitBranch, Gauge, Cpu, MagnifyingGlass, Stack } from "@phosphor-icons/react/dist/ssr";
import { WorkflowReveal } from "@/components/workflow-reveal";
import { WorkflowNarrative } from "@/components/workflow-narrative";
import { CopyStartCommand } from "@/components/copy-start-command";

const phases = ["Prepare", "Baseline", "Recall", "Plan", "Edit", "Checks", "Review", "Save outcome"];

/** Monospace commit stamp, the one detail that identifies a candidate across the page. */
function Stamp({ sha }: { sha: string }) {
  return <span className="stamp"><GitBranch size={16} aria-hidden="true" />{sha}</span>;
}

export default function HomePage() {
  return <main className="landing">
    <section className="landing-hero" id="top" data-scroll="leave">
      <nav className="landing-nav" aria-label="Main navigation">
        <a className="landing-brand" href="#top"><Stack size={16} aria-hidden="true" />AutomateCLI</a>
        <div className="landing-nav-links"><a href="#how-it-works">How it works</a><a href="#capabilities">Capabilities</a><a href="#approach">Our approach</a></div>
        <a className="landing-nav-action" href="/workspace">Open workspace</a>
      </nav>
      <div className="landing-hero-copy">
        <h1><span>Every patch arrives</span> <span>with its evidence</span></h1>
        <p>AutomateCLI runs your coding agent on a separate worktree, then records the checks, the review and the memory for that exact commit. Your checkout stays untouched until you decide.</p>
        <div className="landing-actions"><a className="landing-primary" href="/workspace">Open workspace <ArrowRight size={16} aria-hidden="true" /></a><CopyStartCommand /></div>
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
              <div>$ automatecli run &quot;Fix add so add(2, 3) returns 5&quot;</div>
              <div>→ worktree automatecli/fix-add · baseline pytest 1 failed</div>
              <div>→ candidate <Stamp sha="a41c9e2" /> · pytest passed · ruff passed · review 0 findings</div>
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
              <div><span className="window-label">Review</span><strong>0 findings</strong><small>on <Stamp sha="a41c9e2" /></small></div>
              <div><span className="window-label">Memory</span><strong>1 recalled</strong><small>Tests live in tests/</small></div>
            </div>
          </div>
          <aside className="window-progress" aria-hidden="true">
            <span className="window-label">Progress</span>
            {phases.map((phase, index) => <span key={phase} data-state={index < 7 ? "done" : "active"}><i>{index < 7 ? <Check size={16} /> : null}</i>{phase}</span>)}
          </aside>
        </div>
      </WorkflowReveal>
    </section>

    <section className="landing-proof" aria-label="Local workbench guarantees">
      <dl className="proof-grid">
        <div><dt>127.0.0.1 only</dt><dd>The dashboard never leaves your machine</dd></div>
        <div><dt>Separate worktree</dt><dd>Your checkout is never edited</dd></div>
        <div><dt>Local SQLite memory</dt><dd>No model API needed to remember</dd></div>
        <div><dt>Commit-bound review</dt><dd>A review must name the exact SHA</dd></div>
      </dl>
      <p className="works-with">Works with <span>Aider · Ollama · Greptile · account CLIs · Graphiti</span></p>
    </section>

    <section className="landing-intro" id="how-it-works">
      <div className="section-kicker">The workflow</div>
      <div><h2>One candidate, a record you can inspect</h2><p>Start with the source. Run a change in its own worktree. Compare the baseline, checks and review for the same commit.</p></div>
    </section>

    <section className="landing-steps" id="capabilities" aria-label="How the workflow works">
      <WorkflowNarrative>
        <article className="workflow-step" id="workflow-understand">
          <div className="step-content"><div className="step-index">01<span>Understand</span></div><h3>Start with the repository</h3><p>Open a GitHub URL, a local Git repository or a folder without Git. Explore the source, configured checks and memory indexed locally in SQLite.</p><p className="step-detail">Graphiti / Neo4j recall is optional. Choose <span className="mono">Local only · no graph access</span> to keep recall local.</p><a href="/workspace">Explore a project <ArrowUpRight size={16} aria-hidden="true" /></a></div>
          <WorkflowReveal className="preview" scroll="rise">
            <div className="preview-head"><span>Source map</span><span>Example</span></div>
            <div className="source-map">
              <svg viewBox="0 0 360 220" role="img" aria-label="Source map with the path from the CLI entry point through calc.py to test_calc.py highlighted">
                <g className="map-edges">
                  <path d="M68 110 C 96 110, 96 50, 124 50" /><path d="M68 110 C 96 110, 96 170, 124 170" />
                  <path d="M212 50 C 232 50, 232 110, 248 110" /><path d="M212 170 C 232 170, 232 110, 248 110" />
                </g>
                <path className="map-path" d="M68 110 C 96 110, 96 50, 124 50 M212 50 C 232 50, 232 110, 248 110" />
                <g className="map-node"><rect x="4" y="94" width="64" height="32" rx="4" /><text x="36" y="114">cli.py</text></g>
                <g className="map-node" data-on><rect x="124" y="34" width="88" height="32" rx="4" /><text x="168" y="54">calc.py</text></g>
                <g className="map-node"><rect x="124" y="154" width="88" height="32" rx="4" /><text x="168" y="174">format.py</text></g>
                <g className="map-node" data-on><rect x="248" y="94" width="108" height="32" rx="4" /><text x="302" y="114">test_calc.py</text></g>
              </svg>
            </div>
            <div className="ask">
              <div className="ask-q"><MagnifyingGlass size={16} aria-hidden="true" />Where is addition tested?</div>
              <p>In <code>tests/test_calc.py</code>, which calls <code>add</code> from <code>src/calc.py:12</code>. The configured check is <code>pytest</code>.</p>
            </div>
          </WorkflowReveal>
        </article>

        <article className="workflow-step" id="workflow-change">
          <div className="step-content"><div className="step-index">02<span>Work</span></div><h3>A separate worktree for every change</h3><p>Run Aider, a supported signed-in account CLI or the structured fixer. Models can run locally, including Ollama at <code>http://127.0.0.1:11434/v1</code>.</p><p className="step-detail">Folders without Git use managed snapshots, with a conflict-checked, explicit apply to the original.</p><a href="/workspace">Open the workbench <ArrowUpRight size={16} aria-hidden="true" /></a></div>
          <WorkflowReveal className="preview" scroll="rise">
            <div className="preview-head"><span>Describe a change</span><span>Example</span></div>
            <div className="landing-composer">
              <p>Fix the addition function so <code>add(2, 3)</code> returns 5, and keep the existing tests passing</p>
              <div className="composer-foot"><span><GitBranch size={16} aria-hidden="true" />Changes use a separate worktree</span><span className="composer-run" aria-hidden="true">Run task <ArrowRight size={16} /></span></div>
            </div>
            <ol className="phase-line">
              {phases.slice(0, 7).map((phase, index) => <li key={phase} data-state={index < 4 ? "done" : index === 4 ? "active" : undefined}>{phase}</li>)}
            </ol>
          </WorkflowReveal>
        </article>

        <article className="workflow-step" id="workflow-review">
          <div className="step-content"><div className="step-index">03<span>Review</span></div><h3>The review belongs to the commit</h3><p>A review counts only when it names the exact candidate commit and covers all supplied changes. Inspect it alongside the patch and recorded checks.</p><p className="step-detail">Choose Greptile hosted review, a model endpoint or the AutomateCLI reviewer. Review can also be explicitly skipped.</p><a href="/workspace">Review your runs <ArrowUpRight size={16} aria-hidden="true" /></a></div>
          <WorkflowReveal className="preview" scroll="rise">
            <div className="preview-head"><span>Candidate evidence</span><Stamp sha="a41c9e2" /></div>
            <dl className="ledger">
              <div><dt>Patch</dt><dd>1 file · <b>+1</b> <i>−1</i></dd></div>
              <div><dt>Baseline</dt><dd><code>pytest</code> 1 failed · <code>ruff</code> passed</dd></div>
              <div><dt>Candidate</dt><dd><code>pytest</code> passed · <code>ruff</code> passed</dd></div>
              <div><dt>Review</dt><dd>0 findings on <Stamp sha="a41c9e2" /><small>Full supplied-change coverage</small></dd></div>
              <div><dt>Memory</dt><dd>Recalled from an earlier run</dd></div>
            </dl>
            <div className="decision"><span>The decision stays with you</span><div><span className="decision-quiet">Discard</span><span className="decision-keep">Keep evidence</span></div></div>
          </WorkflowReveal>
        </article>
      </WorkflowNarrative>
    </section>

    <section className="landing-limits" aria-labelledby="limits-heading">
      <h2 id="limits-heading">What it refuses to do</h2>
      <div className="limits-surface">
        <table aria-labelledby="limits-heading">
          <tbody>
            <tr><th scope="row">Changed files</th><td>24 max</td></tr>
            <tr><th scope="row">Diff</th><td>48,000 bytes max</td></tr>
            <tr><th scope="row">Review context</th><td>128,000 bytes max</td></tr>
            <tr><th scope="row">Oversized input</th><td>rejected, never truncated</td></tr>
            <tr><th scope="row">Review without the exact commit</th><td>not counted</td></tr>
            <tr><th scope="row">Convention without passing checks and a clean review</th><td>not accepted</td></tr>
          </tbody>
        </table>
      </div>
      <p>Limits are checked before a model sees your code.</p>
    </section>

    <section className="landing-approach" id="approach" data-scroll="rise">
      <div className="section-kicker">The approach</div>
      <div><h2><span>Context that carries forward</span> <span>Decisions that stay yours</span></h2><p>Project memory keeps useful context and run evidence available for future work. AutomateCLI is a working prototype: inspect the evidence and review each change before accepting it.</p><a className="landing-primary" href="/workspace">Go to your workspace <ArrowRight size={16} aria-hidden="true" /></a></div>
    </section>
    <footer className="landing-footer"><a className="landing-brand" href="#top"><Stack size={16} aria-hidden="true" />AutomateCLI</a><span>Understand, change, review</span><a href="#top">Back to top</a></footer>
  </main>;
}
