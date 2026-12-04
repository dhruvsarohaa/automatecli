import type { CSSProperties } from "react";
import { ArrowRight, List } from "@phosphor-icons/react/dist/ssr";
import { CopyStartCommand } from "@/components/copy-start-command";
import { BenchmarkProofCells } from "@/components/benchmark-proof";
import { LandingThemeToggle } from "@/components/landing-theme-toggle";
import { LandingAutomates } from "@/components/landing-automates";
import { LandingSmoothScroll } from "@/components/landing-smooth-scroll";

/* Unslop by Damir Sokolovsky (@heydamir), CC BY 4.0.
   Direction: a run receipt on an engineer's desk. Exact, unhurried, a little warm.
   Light mode: warm paper and green field panels. Dark mode: warm graphite, cream evidence cards, and lamp light
   that travels the page as you scroll. Two moments carry the colour: the hero run and the workspace preview.
   Signature: the commit stamp, wherever evidence is tied to a commit. */

const navLinks = [["#automates", "What it automates"], ["#what-it-catches", "What it catches"], ["#how-it-works", "How it works"], ["#guardrails", "Guardrails"]];

/* Lines from the example run, scrolled faintly behind the hero in dark mode. */
const streams = [
  ["$ automatecli run \"fix: slugify drops accents\"", "worktree  automatecli/fix-accents", "prepare   source mapped", "baseline  node --test   1 failed", "recall    project memory", "plan      src/slug.mjs", "edit      +2 −1", "checks    node --test   passed", "integrity tests intact", "review    9c2e7a1   0 findings", "outcome   waiting for you", ""],
  ["src/slug.mjs", "export function slugify(title) {", "-  return title.toLowerCase()", "+  const plain = title.normalize(\"NFD\")", "+  return plain.toLowerCase()", "}", "candidate 9c2e7a1", "node --test   passed", "review bound to 9c2e7a1", "checkout untouched", ""],
  ["queue", "issue #12   slugify drops accented letters", "npm audit   lockfile scan", "TODO        src/slug.mjs", "limit       24 files", "limit       48,000 bytes of diff", "limit       128,000 bytes of review", "phases      Prepare  Baseline  Recall", "phases      Plan  Edit  Checks", "phases      Review  Save outcome", ""],
];

/** Repeats a column until it is taller than the hero, then doubles it so the scroll loops without a seam. */
function loop(lines: string[]) {
  let out: string[] = [];
  while (out.length < 30) out = out.concat(lines);
  return out.concat(out);
}

const order = (index: number) => ({ "--i": index }) as CSSProperties;

function Brand() {
  return <a className="lp-brand" href="#top"><i aria-hidden="true" />AutomateCLI</a>;
}

/** The signature: a commit stamp beside whatever it proves. */
function Stamp({ sha }: { sha: string }) {
  return <span className="lp-stamp">{sha}</span>;
}

/** Dark mode only: lamp light behind the whole page. Each light drifts on its own and travels as the page scrolls. */
function Ambient() {
  return <div className="lp-ambient" aria-hidden="true">
    <span className="lp-light lp-light-a"><i /></span>
    <span className="lp-light lp-light-b"><i /></span>
    <span className="lp-light lp-light-c"><i /></span>
  </div>;
}

/** Dark mode only: the example run's log, scrolling faintly behind the hero. */
function RunLog() {
  return <div className="lp-fx" aria-hidden="true">
    <div className="lp-stream">
      {streams.map((lines, column) => <div className="lp-stream-col" key={column}>
        <div className="lp-stream-roll">{loop(lines).map((line, index) => <div key={index}>{line || " "}</div>)}</div>
      </div>)}
    </div>
  </div>;
}

export default function HomePage() {
  return <main className="lp" id="top">
    <LandingSmoothScroll />
    <Ambient />
    <header className="lp-hero">
      <RunLog />
      <nav className="lp-nav lp-wrap" aria-label="Main navigation">
        <div className="lp-nav-start">
          <Brand />
          <div className="lp-nav-links">{navLinks.map(([href, label]) => <a key={href} href={href}>{label}</a>)}</div>
        </div>
        <div className="lp-nav-end">
          <LandingThemeToggle />
          <a className="lp-button" href="/workspace">Open workspace</a>
          <details className="lp-menu">
            <summary aria-label="Menu"><List size={18} aria-hidden="true" /></summary>
            <div className="lp-menu-panel">{navLinks.map(([href, label]) => <a key={href} href={href}>{label}</a>)}</div>
          </details>
        </div>
      </nav>

      <div className="lp-hero-grid lp-wrap">
        <div className="lp-hero-copy">
          <h1>Automated fixes for bugs, vulnerabilities and open issues</h1>
          <p>AutomateCLI writes the patch in an isolated worktree and proves it with checks before and after, plus a review bound to the exact commit</p>
          <div className="lp-actions"><a className="lp-button lp-button-lg" href="/workspace">Open workspace <ArrowRight size={16} aria-hidden="true" /></a><CopyStartCommand /></div>
        </div>

        <div className="lp-field lp-stage lp-hero-stage">
          <div className="lp-stage-label">Example run · tiny-slug on 127.0.0.1</div>
          <div className="lp-card lp-run" role="img" aria-label="An example run on issue 12: the baseline check fails, the patch changes src/slug.mjs, the same check passes on the candidate and the review at commit 9c2e7a1 finds nothing">
            <div className="lp-run-head" aria-hidden="true"><span>slugify drops accented letters</span><span className="lp-run-issue">#12</span></div>
            <div className="lp-run-rows" aria-hidden="true">
              <div style={order(0)}><span>Baseline · node --test</span><span className="lp-chip" data-tone="bad">1 failed</span></div>
              <div style={order(1)}><span>Patch · src/slug.mjs</span><span className="lp-count"><b>+2</b> <i>−1</i></span></div>
              <div style={order(2)}><span>Candidate · node --test</span><span className="lp-chip" data-tone="ok">passed</span></div>
              <div style={order(3)}><span>Review at <Stamp sha="9c2e7a1" /></span><span className="lp-chip" data-tone="ok">0 findings</span></div>
            </div>
            <div className="lp-run-actions" aria-hidden="true" style={order(4)}><span className="lp-mock">Discard</span><span className="lp-mock" data-primary>Keep patch</span></div>
          </div>
          <dl className="lp-stage-facts">
            <div><dt>8</dt><dd>phases recorded for every run</dd></div>
            <div><dt>0</dt><dd>edits to your checkout until you keep one</dd></div>
          </dl>
        </div>
      </div>
    </header>

    <section className="landing-proof" aria-label="How it runs">
      <dl className="lp-wrap lp-proof">
        <div><dt>127.0.0.1 only</dt><dd>The dashboard never leaves your machine</dd></div>
        <div><dt>Separate worktree</dt><dd>Your checkout is never edited</dd></div>
        <div><dt>Local SQLite memory</dt><dd>No model API needed to remember</dd></div>
        <div><dt>Commit-bound review</dt><dd>A review must name the exact commit</dd></div>
        <BenchmarkProofCells />
      </dl>
    </section>

    <section className="lp-wrap lp-section" id="automates" aria-labelledby="automates-heading">
      <h2 id="automates-heading">One verified path for every kind of work</h2>
      <LandingAutomates />
    </section>

    <section className="lp-wrap lp-section" id="what-it-catches" aria-labelledby="catch-heading">
      <div className="lp-kicker">What it catches</div>
      <h2 id="catch-heading">CI went green because the agent deleted the test</h2>
      <p className="lp-lede">A real run on a small repository: the agent&apos;s branch passed by removing the failing test and declaring accents out of scope. AutomateCLI compared the tests with the baseline and did not call it verified.</p>
      <table className="lp-compare">
        <caption className="sr-only">How plain CI and AutomateCLI treat three common failures</caption>
        <thead><tr><th scope="col">What happened</th><th scope="col">Plain CI</th><th scope="col">AutomateCLI</th></tr></thead>
        <tbody>
          <tr><th scope="row">The failing test was removed by the patch</th><td data-label="Plain CI">Passed</td><td data-label="AutomateCLI"><span className="lp-status" data-tone="bad">Not verified, the test is missing against the baseline</span></td></tr>
          <tr><th scope="row">The agent edited files in your checkout</th><td data-label="Plain CI">Your branch changed</td><td data-label="AutomateCLI"><span className="lp-status" data-tone="ok">Every fix runs in a separate worktree</span></td></tr>
          <tr><th scope="row">A review of an older commit came back clean</th><td data-label="Plain CI">Counted as approval</td><td data-label="AutomateCLI"><span className="lp-status" data-tone="ok">Counts only when it names <Stamp sha="9c2e7a1" /></span></td></tr>
        </tbody>
      </table>
    </section>

    <section className="lp-wrap lp-section" id="how-it-works" aria-labelledby="how-heading">
      <div className="lp-steps-head">
        <h2 id="how-heading">From issue to verified patch in three steps</h2>
        <p>Connect a repository, describe a change, and decide with the evidence in front of you</p>
      </div>
      <ol className="lp-steps">
        <li className="lp-step">
          <div className="lp-step-visual"><div className="lp-card lp-step-card"><code>github.com/acme/tiny-slug  →  Connect</code></div></div>
          <div className="lp-step-copy"><span className="lp-step-tag">Step 1</span><h3>Connect a repository</h3><p>A GitHub URL, a local Git repository or a plain folder. It maps the source and finds your checks.</p></div>
        </li>
        <li className="lp-step">
          <div className="lp-step-copy"><span className="lp-step-tag">Step 2</span><h3>Describe the change</h3><p>The agent plans, edits and re-runs your checks on a separate branch</p></div>
          <div className="lp-step-visual"><div className="lp-card lp-step-card">Investigate and fix: slugify drops accented letters</div></div>
        </li>
        <li className="lp-step">
          <div className="lp-step-visual">
            <div className="lp-card lp-step-card lp-decide">
              <span className="lp-decide-head">Candidate <Stamp sha="9c2e7a1" /></span>
              <div><span>Checks</span><b>passed</b></div>
              <div><span>Review</span><b>0 findings</b></div>
              <div className="lp-decide-actions"><span className="lp-mock">Discard</span><span className="lp-mock" data-primary>Keep patch</span></div>
            </div>
          </div>
          <div className="lp-step-copy"><span className="lp-step-tag">Step 3</span><h3>Decide with the evidence</h3><p>Read the baseline, the candidate and the review side by side. Nothing reaches your checkout until you keep the patch.</p></div>
        </li>
      </ol>
    </section>

    <section className="lp-wrap lp-section lp-guard" id="guardrails" aria-labelledby="guard-heading">
      <div className="lp-guard-head">
        <h2 id="guard-heading">Built to be trusted with real code</h2>
        <p>Hard limits are checked before a model sees your code. A run over a limit is rejected and recorded, never cut short.</p>
      </div>
      <dl className="lp-limits">
        <div><dt>24<span>files</span></dt><dd><b>Changed files</b> in one patch</dd></div>
        <div><dt>48,000<span>bytes</span></dt><dd><b>Diff</b> sent to a model</dd></div>
        <div><dt>128,000<span>bytes</span></dt><dd><b>Review context</b>, so a review covers the whole change</dd></div>
      </dl>
    </section>

    <section className="lp-wrap lp-cta" aria-labelledby="cta-heading">
      <div className="lp-field lp-stage lp-cta-box">
        <div className="lp-cta-copy">
          <h2 id="cta-heading">Point it at your backlog</h2>
          <p>Start with one open issue and keep only what the evidence supports</p>
        </div>
        <a className="lp-button lp-button-lg lp-button-light" href="/workspace">Open workspace <ArrowRight size={16} aria-hidden="true" /></a>
      </div>
    </section>

    <footer className="lp-wrap lp-footer"><Brand /><span>Fix, verify, decide</span><a href="#top">Back to top</a></footer>
  </main>;
}
