"use client";

import { GearSix } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import type { Run, Settings } from "../../server/types";
import { effectiveCodingConnection, graphMemoryEnabled, graphRecallEnabled } from "../../server/context-policy";
import { bareModelName, canonicalEndpoint } from "../../server/endpoint-forms";

/** The reviewer that runs: a registered engine id, or "selected-model" when Greptile is saved but review is routed to the coding model. */
export function reviewSelection(settings: Settings): string {
  const id = settings.engineRegistry?.review || "greptile";
  return id !== "greptile" ? id : settings.reviewMode === "greptile" || !settings.reviewMode && settings.memoryMode === undefined ? "greptile" : "selected-model";
}

export function reviewerName(settings: Settings): string {
  if (reviewSelection(settings) === "selected-model") return "Selected coding model";
  if (settings.engineRegistry?.review === "automatecli-reviewer") return "AutomateCLI reviewer · configured model";
  return settings.engineRegistry?.review === "local-model" ? "Model reviewer" : settings.engineRegistry?.review === "none" ? "Review skipped" : settings.engineRegistry?.review && settings.engineRegistry.review !== "greptile" ? settings.engineRegistry.review : "Greptile hosted review";
}

function endpointLabel(value: string): string {
  try {
    const url = new URL(value);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? "Loopback endpoint" : "Remote endpoint";
  } catch { return "Provider default"; }
}

export function ExecutionProfile({ settings, runtime, onConfigure }: { settings: Settings; runtime?: string; onConfigure?: () => void }) {
  const review = settings.engineRegistry?.review || "greptile";
  const endpointReview = review === "local-model" || review === "automatecli-reviewer";
  const codingEndpoint = effectiveCodingConnection(settings)?.baseUrl || (settings.model.startsWith("ollama") ? "http://127.0.0.1:11434" : "");
  const memory = settings.memoryPolicy || "required";
  const codingName = settings.codingConnection?.mode === "account" ? ({ codex: "Codex CLI", claude: "Claude Code", antigravity: "Antigravity" })[settings.codingConnection.tool || "codex"] : settings.model || "Choose a coding model";
  return <section className="execution-profile" aria-label="Execution profile"><div className="execution-profile-heading"><h3>Execution profile</h3>{onConfigure && <Button variant="ghost" size="small" onClick={onConfigure}><GearSix size={16} weight="regular" />Configure</Button>}</div>
    <dl className="execution-profile-grid">
      <div><dt>Editor</dt><dd>{codingName}<small>{settings.codingConnection?.mode === "account" ? "Local CLI sign-in · account limits apply" : endpointLabel(codingEndpoint)}{codingEndpoint && <code>{codingEndpoint}</code>}</small></dd></div>
      <div><dt>Reviewer</dt><dd>{reviewerName(settings)}<small>{endpointReview ? settings.modelReview?.model || "Choose a reviewer model" : review === "none" ? "Candidate remains unreviewed" : settings.reviewPolicy === "best_effort" ? "Best effort; unavailable stays unreviewed" : "Required before acceptance"}</small>{endpointReview && <small>{endpointLabel(settings.modelReview?.baseUrl || "")}<code>{settings.modelReview?.baseUrl || "Endpoint not configured"}</code></small>}</dd></div>
      <div><dt>Checks runtime</dt><dd>{runtime || "Project configured"}<small>Runs the project’s configured commands</small></dd></div>
      <div><dt>Project memory</dt><dd>{graphRecallEnabled(settings) ? memory === "optional" ? "Optional graph recall" : "Required graph recall" : "Persistent local recall"}<small>{graphRecallEnabled(settings) ? memory === "optional" ? "Retain local evidence if graph recall fails" : "Unavailable graph recall blocks permitted public-source repairs" : graphMemoryEnabled(settings) ? "Graph synchronization for permitted public-source records" : "No graph requests or synchronization"}</small></dd></div>
    </dl>
    {endpointReview && <p>A loopback endpoint may forward requests elsewhere. Offline operation requires downloaded models and local services. A configured model is not evidence of completed fine-tuning.</p>}
  </section>;
}

export function ExecutionSettings({ settings, onChange, reviewers }: { settings: Settings; onChange: (settings: Settings) => void; reviewers: string[] }) {
  const review = reviewSelection(settings);
  const endpointReview = review === "local-model" || review === "automatecli-reviewer";
  const modelReview = settings.modelReview || { baseUrl: "http://127.0.0.1:11434/v1", model: "" };
  return <section><h2>Review & memory policy</h2><p>Choose the services each new repair will use. Every outcome is saved locally.</p>
    <label className="field"><span>Review mode</span><select aria-label="Review mode" value={review} onChange={event => onChange({ ...settings, reviewMode: event.target.value === "greptile" ? "greptile" : "selected-model", engineRegistry: { ...settings.engineRegistry, review: event.target.value === "selected-model" ? "greptile" : event.target.value } })}>{Array.from(new Set(["selected-model", "greptile", "local-model", "automatecli-reviewer", "none", ...reviewers])).map(id => <option value={id} key={id}>{id === "selected-model" ? "Selected coding model" : id === "greptile" ? "Hosted review · Greptile" : id === "local-model" ? "Model endpoint · local or remote" : id === "automatecli-reviewer" ? "AutomateCLI reviewer · configured model" : id === "none" ? "Explicitly skip review" : id}</option>)}</select></label>
    {endpointReview && <><div className="form-grid"><label className="field"><span>Reviewer endpoint</span><input aria-label="Reviewer endpoint" type="url" value={modelReview.baseUrl} onChange={event => onChange({ ...settings, modelReview: { ...modelReview, baseUrl: event.target.value } })} onBlur={() => { const baseUrl = canonicalEndpoint("openai", modelReview.baseUrl); if (baseUrl && baseUrl !== modelReview.baseUrl) onChange({ ...settings, modelReview: { ...modelReview, baseUrl } }); }} placeholder="http://127.0.0.1:11434/v1" /><small>OpenAI-compatible address, ending in /v1 (added if left off). Ollama: http://127.0.0.1:11434/v1. LM Studio: http://127.0.0.1:1234/v1. Chat completions with JSON output; no edit tools are provided.</small></label><label className="field"><span>Reviewer model</span><input aria-label="Reviewer model" value={modelReview.model} onChange={event => onChange({ ...settings, modelReview: { ...modelReview, model: event.target.value } })} onBlur={() => { const model = bareModelName(modelReview.model); if (model !== modelReview.model) onChange({ ...settings, modelReview: { ...modelReview, model } }); }} placeholder="Exact model ID, e.g. qwen2.5-coder:7b" /><small>The bare name your server lists, without an ollama_chat/ prefix. Load a suitable model before checking access.</small></label></div><p>For an authenticated endpoint, set AUTOMATECLI_REVIEW_API_KEY in the local environment and restart. The key is never stored in this form.</p></>}
    {review === "none" ? <p className="execution-policy-warning">Checks still run. The result stays unreviewed and cannot become an approved project convention.</p> : <label className="field"><span>When the reviewer is unavailable</span><select aria-label="When the reviewer is unavailable" value={settings.reviewPolicy || "required"} onChange={event => onChange({ ...settings, reviewPolicy: event.target.value as Settings["reviewPolicy"] })}><option value="required">Block until a complete review succeeds</option><option value="best_effort">Keep checked changes explicitly unreviewed</option></select></label>}
    <label className="field"><span>Recall policy</span><select aria-label="Recall policy" value={settings.memoryPolicy === "local_only" ? "local_only" : graphRecallEnabled(settings) ? settings.memoryPolicy || "required" : "local"} onChange={event => { const value = event.target.value; onChange({ ...settings, graphRecall: value === "required" || value === "optional", memoryMode: value === "required" || value === "optional" ? "hybrid" : value === "local_only" ? "local" : settings.memoryMode, memoryPolicy: value === "local" ? settings.memoryPolicy === "local_only" ? "optional" : settings.memoryPolicy : value as Settings["memoryPolicy"] }); }}><option value="local">Local persistent recall</option><option value="required">Require graph recall for permitted public sources</option><option value="optional">Try graph recall; retain local evidence if unavailable</option><option value="local_only">Local only · no graph access</option></select><small>Local-only records are not silently synchronized later. Private and scoped sources stay local. Graph synchronization is configured under Project memory.</small></label>
    <label className="field"><span>Learning capture</span><select aria-label="Learning capture" value={settings.learning?.enabled === false ? "off" : "on"} onChange={event => onChange({ ...settings, learning: { enabled: event.target.value === "on" } })}><option value="on">Collect local examples · approve before training</option><option value="off">Do not collect new learning examples</option></select><small>Attempt and review records enter a local quarantine inbox. Rights approval, independent checks and human labels are required. Queries do not automatically update model weights.</small></label>
  </section>;
}

export function ReviewCoverage({ run }: { run: Run }) {
  if (!run.reviewEvidence) return null;
  const evidence = run.reviewEvidence;
  return <div role="region" className="review-coverage" aria-label="Model review coverage"><div className="evidence-provenance"><span className="source-badge">Model interpretation</span><code className="commit-tag" title={evidence.commit}>{evidence.commit.slice(0, 12)}</code></div><strong>{evidence.coverage === "complete" ? "Complete supplied-change review" : "Incomplete review · no clean result"}</strong><p>{evidence.summary || evidence.reason || "Review has not completed."}</p><dl><div><dt>Model</dt><dd>{evidence.model || "Not configured"}</dd></div><div><dt>Candidate</dt><dd><code>{evidence.commit.slice(0, 12)}</code></dd></div><div><dt>Endpoint</dt><dd><code>{evidence.endpoint || "Not configured"}</code></dd></div></dl>{!!evidence.files.length && <details><summary>{evidence.files.length} supplied file(s)</summary><ul>{evidence.files.map(file => <li key={file}><code>{file}</code></li>)}</ul></details>}<p className="evidence-qualifier">Coverage applies to the supplied diff and source. Model review is feedback, not a correctness guarantee.</p></div>;
}
