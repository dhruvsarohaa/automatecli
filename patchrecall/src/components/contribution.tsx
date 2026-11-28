"use client";
import { useEffect, useState } from "react";
import { ArrowClockwise, ArrowRight, ArrowUpRight, GitPullRequest } from "@phosphor-icons/react";
import type { Run } from "../../server/types";
import type { Contribution, ContributionPreview, UpdatePreview, PublicationOperation } from "../../server/contribution";
import type { ContributionStatus } from "../../server/contribution-status";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";

async function request<T>(route: string, data?: unknown): Promise<T> {
  const response = await fetch(`/api/${route}`, data === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error || "The request could not be completed.");
  return value as T;
}
const when = (value?: string) => value ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/** A verified candidate can be opened upstream as a draft pull request, or added to the one it follows. Nothing is sent until the dialog's final button. */
export function ContributionAction({ run }: { run: Run }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState<Contribution | undefined>(run.contribution);
  const [pushed, setPushed] = useState(Boolean(run.contributionUpdate));
  useEffect(() => { setOpened(run.contribution); setPushed(Boolean(run.contributionUpdate)); }, [run.id, run.contribution?.url, run.contributionUpdate?.sha]);
  const followUp = Boolean(run.followUpOf);
  return <div className="contribution-row">
    <GitPullRequest size={18} weight="regular" aria-hidden="true" />
    {followUp
      ? pushed
        ? <div><strong>Pushed to the pull request</strong><p>This run&apos;s commit is on the pull request it follows. Open Contributions to see its checks and review.</p></div>
        : <><div><strong>Add this to the pull request</strong><p>Push it as one more commit on the pull request this run follows. You approve the commit message first.</p></div><Button size="small" variant="secondary" onClick={() => setOpen(true)}>Prepare update</Button></>
      : opened
        ? <><div><strong>Draft pull request #{opened.number}</strong><p>{opened.upstream} · from {opened.head}</p></div><a className="text-link" href={opened.url} target="_blank" rel="noreferrer">Open on GitHub<ArrowUpRight size={16} weight="regular" /></a></>
        : <><div><strong>Contribute this change</strong><p>Open it as a draft pull request on the upstream repository. You approve the title and text first.</p></div><Button size="small" variant="secondary" onClick={() => setOpen(true)}>Prepare pull request</Button></>}
    {open && !followUp && <ContributionDialog run={run} onOpenChange={setOpen} onOpened={value => { setOpened(value); setOpen(false); }} />}
    {open && followUp && <UpdateDialog run={run} onOpenChange={setOpen} onPushed={() => { setPushed(true); setOpen(false); }} />}
  </div>;
}

/** The project's own rules, each with the line it was read from, so the person approving can check it. */
function PolicySummary({ preview }: { preview: Pick<ContributionPreview, "policy" | "signOff"> }) {
  const policy = preview.policy!;
  const source = (evidence?: { file: string; line: number; quote: string }) => evidence ? <small title={evidence.quote}>{evidence.file}:{evidence.line} · “{evidence.quote.length > 140 ? `${evidence.quote.slice(0, 140)}…` : evidence.quote}”</small> : null;
  return <dl className="contribution-facts contribution-policy" aria-label="This project's contributor rules">
    <div><dt>Contributing guide</dt><dd>{policy.contributing ? <code>{policy.contributing}</code> : "None found in the repository. Check the project's website or README yourself."}</dd></div>
    <div data-attention={["conditional", "unknown"].includes(policy.ai.stance) || undefined}><dt>AI assistance</dt><dd>{policy.ai.stance === "conditional" ? "Conditional rule. Confirm that this contribution meets it." : policy.ai.stance === "unknown" ? "The rule is ambiguous. Read it and confirm that this contribution is permitted." : policy.ai.stance === "disclosure" ? "Must be disclosed. Keep the disclosure in the description." : policy.ai.stance === "permitted" ? "The inspected rule permits AI assistance." : "No rule found in the inspected files. Check the project's other published rules."}{source(policy.ai.evidence)}</dd></div>
    {policy.signOff.required && <div><dt>Sign-off</dt><dd>Required. The commit will end with <code>{preview.signOff}</code>{source(policy.signOff.evidence)}</dd></div>}
    {policy.cla.required && <div data-attention><dt>Contributor agreement</dt><dd>Required before a pull request can be merged. Sign it first, then confirm below.{source(policy.cla.evidence)}</dd></div>}
    {policy.conventionalCommits && <div><dt>Commit style</dt><dd>This project uses Conventional Commits. Start the title with a type, for example <code>fix:</code></dd></div>}
    {policy.template && <div><dt>Template</dt><dd>The description starts with the project&apos;s own template from <code>{policy.template.file}</code>. Fill in its sections before sending.</dd></div>}
  </dl>;
}

function Blockers({ blockers, onClose }: { blockers: string[]; onClose: () => void }) {
  return <><div className="contribution-blockers" role="alert"><strong>This cannot be sent yet</strong><ul>{blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ul></div><div className="modal-actions"><Button variant="secondary" type="button" onClick={onClose}>Close</Button></div></>;
}

function PreparedCommit({ operation }: { operation: PublicationOperation }) {
  const stages: Record<PublicationOperation["stage"], string> = { intent: "Preparing commit", prepared: "Final commit checked and reviewed", "branch-confirmed": "Branch confirmed", "pr-confirmed": "Pull request confirmed", complete: "Publication confirmed", "reconciliation-required": "Publication needs reconciliation" };
  return <div role="status" className="insight-caption"><strong>{stages[operation.stage]}</strong><p>Commit <code>{operation.sha?.slice(0, 12)}</code> · approval expires {when(operation.expiresAt)}{operation.evidence && <> · <a className="text-link" href={`/api/runs/${operation.evidence.runId}/evidence.md`} download>Verification evidence</a></>}</p>{operation.error && <p>{operation.error}</p>}</div>;
}

function ContributionDialog({ run, onOpenChange, onOpened }: { run: Run; onOpenChange: (open: boolean) => void; onOpened: (value: Contribution) => void }) {
  const [preview, setPreview] = useState<ContributionPreview | null>(null);
  const [title, setTitle] = useState(""), [body, setBody] = useState("");
  const [error, setError] = useState(""), [pending, setPending] = useState(false), [approved, setApproved] = useState(false), [claSigned, setClaSigned] = useState(false);
  const [policyConfirmed, setPolicyConfirmed] = useState(false);
  const [operation, setOperation] = useState<PublicationOperation | null>(null);
  useEffect(() => {
    let live = true;
    request<ContributionPreview>(`runs/${run.id}/contribution`).then(value => { if (!live) return; setPreview(value); setTitle(value.operation?.title || value.title); setBody(value.operation?.body || value.body); setOperation(value.operation?.digest ? value.operation : null); setClaSigned(Boolean(value.operation?.claSigned)); setPolicyConfirmed(Boolean(value.operation?.policyConfirmed)); }).catch(failure => { if (live) setError((failure as Error).message); });
    return () => { live = false; };
  }, [run.id]);
  const needsCla = Boolean(preview?.policy?.cla.required);
  const needsPolicy = ["conditional", "unknown"].includes(preview?.policy?.ai.stance ?? "");
  async function prepare() {
    if (pending) return; setPending(true); setApproved(false); setError("");
    try { const prepared = await request<PublicationOperation>(`runs/${run.id}/contribution`, { action: "prepare", title, body, policyDigest: preview?.policy?.digest, policyConfirmed, claSigned }); setOperation(prepared); setTitle(prepared.title); setBody(prepared.body); }
    catch (failure) { setOperation(null); setError((failure as Error).message); } finally { setPending(false); }
  }
  async function publish() {
    if (pending || !operation?.digest || !approved || (needsCla && !claSigned) || (needsPolicy && !policyConfirmed)) return; setPending(true); setError("");
    try { onOpened(await request<Contribution>(`runs/${run.id}/contribution`, { title, body, confirm: true, operationDigest: operation.digest, claSigned, policyDigest: preview?.policy?.digest, policyConfirmed })); }
    catch (failure) { setApproved(false); setError((failure as Error).message); const current = await request<ContributionPreview>(`runs/${run.id}/contribution`).catch(() => null); if (current) { setPreview(current); setOperation(current.operation?.digest ? current.operation : null); } } finally { setPending(false); }
  }
  return <Modal open onOpenChange={value => { if (!pending) onOpenChange(value); }} title="Open a draft pull request" description="Check the final commit, then approve its exact title and description. Publication starts with the last button.">
    {!preview && !error && <p className="insight-caption" role="status">Checking the repository and your GitHub sign-in…</p>}
    {preview && !preview.ready && <Blockers blockers={preview.blockers} onClose={() => onOpenChange(false)} />}
    {preview?.ready && <form className="contribution-form" onSubmit={event => { event.preventDefault(); void (operation?.digest ? publish() : prepare()); }}>
      <dl className="contribution-facts">
        <div><dt>Into</dt><dd><code>{preview.upstream}</code> · <code>{preview.base}</code></dd></div>
        <div><dt>From</dt><dd><code>{preview.login}:{preview.head}</code>{preview.needsFork ? " · a fork is created under your account if you do not have one" : ""}</dd></div>
        <div><dt>Commit author</dt><dd>{preview.identity!.name} · {preview.identity!.email}</dd></div>
        <div><dt>Files</dt><dd>{preview.files.length} changed{preview.files.length ? ` · ${preview.files.slice(0, 3).join(", ")}${preview.files.length > 3 ? "…" : ""}` : ""}</dd></div>
      </dl>
      {preview.policy && <PolicySummary preview={preview} />}
      <label htmlFor="contribution-title">Title</label>
      <input id="contribution-title" value={title} disabled={pending} maxLength={200} onChange={event => { setTitle(event.target.value); setApproved(false); setOperation(null); }} />
      <label htmlFor="contribution-body">Description</label>
      <textarea id="contribution-body" rows={12} value={body} disabled={pending} maxLength={20000} onChange={event => { setBody(event.target.value); setApproved(false); setOperation(null); }} />
      {needsCla && <label className="context-check contribution-approve"><input type="checkbox" disabled={pending} checked={claSigned} onChange={event => { setClaSigned(event.target.checked); setApproved(false); setOperation(null); }} /><span>I have signed this project&apos;s contributor agreement.</span></label>}
      {needsPolicy && <label className="context-check contribution-approve"><input type="checkbox" disabled={pending} checked={policyConfirmed} onChange={event => { setPolicyConfirmed(event.target.checked); setApproved(false); setOperation(null); }} /><span>I have read the AI rule above and confirmed that this contribution is permitted and meets its conditions.</span></label>}
      {operation?.digest && <><PreparedCommit operation={operation} /><label className="context-check contribution-approve"><input type="checkbox" disabled={pending} checked={approved} onChange={event => setApproved(event.target.checked)} /><span>I have read the diff and this text, and I have checked the project&apos;s contributing rules. Publish this checked commit under my GitHub account.</span></label></>}
      {error && <p className="insight-notice" role="alert">{error}</p>}
      <div className="modal-actions"><Button variant="secondary" type="button" disabled={pending} onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="secondary" type="button" disabled={pending || (needsCla && !claSigned) || (needsPolicy && !policyConfirmed) || title.trim().length < 5 || body.trim().length < 20} onClick={() => void prepare()}>{pending && !operation ? "Checking final commit…" : operation ? "Refresh preparation" : "Check final commit"}</Button>{operation?.digest && <Button disabled={pending || !approved || (needsCla && !claSigned) || (needsPolicy && !policyConfirmed)}>{pending ? "Publishing…" : operation.stage === "reconciliation-required" ? "Resume publication" : "Open draft pull request"}</Button>}</div>
    </form>}
    {error && !preview?.ready && <p className="insight-notice" role="alert">{error}</p>}
  </Modal>;
}

function UpdateDialog({ run, onOpenChange, onPushed }: { run: Run; onOpenChange: (open: boolean) => void; onPushed: () => void }) {
  const [preview, setPreview] = useState<UpdatePreview | null>(null);
  const [title, setTitle] = useState(""), [error, setError] = useState(""), [pending, setPending] = useState(false), [approved, setApproved] = useState(false);
  const [policyConfirmed, setPolicyConfirmed] = useState(false), [claSigned, setClaSigned] = useState(false);
  const [operation, setOperation] = useState<PublicationOperation | null>(null);
  const needsPolicy = ["conditional", "unknown"].includes(preview?.policy?.ai.stance ?? ""), needsCla = Boolean(preview?.policy?.cla.required);
  useEffect(() => {
    let live = true;
    request<UpdatePreview>(`runs/${run.id}/contribution`).then(value => { if (!live) return; setPreview(value); setTitle(value.operation?.title || value.title); setOperation(value.operation?.digest ? value.operation : null); setClaSigned(Boolean(value.operation?.claSigned)); setPolicyConfirmed(Boolean(value.operation?.policyConfirmed)); }).catch(failure => { if (live) setError((failure as Error).message); });
    return () => { live = false; };
  }, [run.id]);
  async function prepare() {
    if (pending) return; setPending(true); setApproved(false); setError("");
    try { const prepared = await request<PublicationOperation>(`runs/${run.id}/contribution`, { action: "prepare", title, policyDigest: preview?.policy?.digest, policyConfirmed, claSigned }); setOperation(prepared); setTitle(prepared.title); }
    catch (failure) { setOperation(null); setError((failure as Error).message); } finally { setPending(false); }
  }
  async function push() {
    if (pending || !operation?.digest || !approved || (needsPolicy && !policyConfirmed) || (needsCla && !claSigned)) return; setPending(true); setError("");
    try { await request(`runs/${run.id}/contribution`, { title, confirm: true, operationDigest: operation.digest, policyDigest: preview?.policy?.digest, policyConfirmed, claSigned }); onPushed(); }
    catch (failure) { setApproved(false); setError((failure as Error).message); const current = await request<UpdatePreview>(`runs/${run.id}/contribution`).catch(() => null); if (current) { setPreview(current); setOperation(current.operation?.digest ? current.operation : null); } } finally { setPending(false); }
  }
  return <Modal open onOpenChange={value => { if (!pending) onOpenChange(value); }} title="Add a commit to the pull request" description="This pushes one commit to the pull request's branch. Reviewers are notified.">
    {!preview && !error && <p className="insight-caption" role="status">Checking the pull request and this run…</p>}
    {preview && !preview.ready && <Blockers blockers={preview.blockers} onClose={() => onOpenChange(false)} />}
    {preview?.ready && <form className="contribution-form" onSubmit={event => { event.preventDefault(); void (operation?.digest ? push() : prepare()); }}>
      <dl className="contribution-facts">
        <div><dt>Pull request</dt><dd><code>{preview.parent!.upstream}#{preview.parent!.number}</code> · branch <code>{preview.parent!.head}</code></dd></div>
        <div><dt>Commit author</dt><dd>{preview.identity!.name} · {preview.identity!.email}</dd></div>
        <div><dt>Files</dt><dd>{preview.files.length} changed{preview.files.length ? ` · ${preview.files.slice(0, 3).join(", ")}${preview.files.length > 3 ? "…" : ""}` : ""}</dd></div>
        {preview.signOff && <div><dt>Sign-off</dt><dd>The commit will end with <code>{preview.signOff}</code></dd></div>}
      </dl>
      <label htmlFor="update-title">Commit message</label>
      {preview.policy && <PolicySummary preview={preview} />}
      {needsPolicy && <label className="context-check contribution-approve"><input type="checkbox" disabled={pending} checked={policyConfirmed} onChange={event => { setPolicyConfirmed(event.target.checked); setOperation(null); setApproved(false); }} /><span>I have read the AI rule above and confirmed that this contribution is permitted and meets its conditions.</span></label>}
      {needsCla && <label className="context-check contribution-approve"><input type="checkbox" disabled={pending} checked={claSigned} onChange={event => { setClaSigned(event.target.checked); setOperation(null); setApproved(false); }} /><span>I have signed this project&apos;s contributor agreement.</span></label>}
      <input id="update-title" value={title} disabled={pending} maxLength={200} onChange={event => { setTitle(event.target.value); setApproved(false); setOperation(null); }} />
      {operation?.digest && <><PreparedCommit operation={operation} /><label className="context-check contribution-approve"><input type="checkbox" disabled={pending} checked={approved} onChange={event => setApproved(event.target.checked)} /><span>I have read this run&apos;s diff. Push this checked commit to the pull request under my GitHub account.</span></label></>}
      {error && <p className="insight-notice" role="alert">{error}</p>}
      <div className="modal-actions"><Button variant="secondary" type="button" disabled={pending} onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="secondary" type="button" disabled={pending || (needsCla && !claSigned) || (needsPolicy && !policyConfirmed) || title.trim().length < 5} onClick={() => void prepare()}>{pending && !operation ? "Checking final commit…" : operation ? "Refresh preparation" : "Check final commit"}</Button>{operation?.digest && <Button disabled={pending || !approved || (needsCla && !claSigned) || (needsPolicy && !policyConfirmed)}>{pending ? "Pushing…" : operation.stage === "reconciliation-required" ? "Resume update" : "Push commit"}</Button>}</div>
    </form>}
    {error && !preview?.ready && <p className="insight-notice" role="alert">{error}</p>}
  </Modal>;
}

type Item = { runId: string; projectId: string; projectName: string; task: string; contribution: Contribution; followUpTask: string; error?: string };
const goal = 50;
const stateLabel: Record<ContributionStatus["state"], string> = { draft: "Draft", open: "Open", merged: "Merged", closed: "Closed" };
const ciLabel: Record<ContributionStatus["ci"]["state"], string> = { passing: "CI passing", failing: "CI failing", pending: "CI running", none: "No CI" };

/** Every pull request opened from this workspace, and how far the count of merged ones is from the goal. */
export function ContributionsView({ onFollowUp, onRun }: { onFollowUp: (task: string, runId: string, projectId: string) => void; onRun: (runId: string, projectId: string) => void }) {
  const [items, setItems] = useState<Item[] | null>(null), [error, setError] = useState(""), [refreshing, setRefreshing] = useState(false);
  useEffect(() => { request<{ items: Item[] }>("contributions").then(value => setItems(value.items)).catch(failure => setError((failure as Error).message)); }, []);
  async function refresh() {
    if (refreshing) return; setRefreshing(true); setError("");
    try { setItems((await request<{ items: Item[] }>("contributions/refresh", {})).items); } catch (failure) { setError((failure as Error).message); } finally { setRefreshing(false); }
  }
  const merged = items?.filter(item => item.contribution.status?.state === "merged").length || 0;
  const open = items?.filter(item => !["merged", "closed"].includes(item.contribution.status?.state || "")).length || 0;
  const checked = items?.map(item => item.contribution.status?.checkedAt || "").sort().at(-1);
  return <>
    <div className="page-title"><div><h1>Contributions</h1><p>Pull requests opened from this workspace, and what happened to them</p></div><Button variant="secondary" disabled={refreshing || !items?.length} onClick={() => void refresh()}><ArrowClockwise size={16} weight="regular" />{refreshing ? "Checking GitHub…" : "Check GitHub"}</Button></div>
    <section className="contribution-progress" aria-label="Progress to the goal">
      <div className="contribution-figure"><span>Merged</span><strong>{merged}<i> / {goal}</i></strong></div>
      <div className="contribution-meter"><div role="progressbar" aria-valuemin={0} aria-valuemax={goal} aria-valuenow={Math.min(merged, goal)} aria-label={`${merged} of ${goal} merged`}><i style={{ width: `${Math.min(100, merged / goal * 100)}%` }} /></div>
        <p>{items?.length ? `${items.length} opened · ${open} still open${checked ? ` · checked ${when(checked)}` : " · not checked against GitHub yet"}` : "A contribution counts once the project merges it."}</p></div>
    </section>
    {error && <p className="insight-notice" role="alert">{error}</p>}
    {items && !items.length && <div className="insight-empty"><GitPullRequest size={24} weight="regular" /><h2>No pull requests yet</h2><p>Finish a verified run on a GitHub repository, then choose Prepare pull request on that run.</p></div>}
    {items && items.length > 0 && <div className="contribution-list">{items.map(item => {
      const status = item.contribution.status, asks = status?.feedback.filter(entry => !entry.bot && !entry.resolved && !entry.stale) || [];
      const canFollowUp = Boolean(status) && !["merged", "closed"].includes(status!.state) && (asks.length > 0 || status!.ci.state === "failing");
      return <article key={item.runId} className="contribution-item">
        <div className="contribution-item-head">
          <div><h2>{item.contribution.title || item.task}</h2><p><a className="text-link" href={item.contribution.url} target="_blank" rel="noreferrer">{item.contribution.upstream}#{item.contribution.number}<ArrowUpRight size={14} weight="regular" /></a><span>opened {when(item.contribution.openedAt)}</span>{item.contribution.updates?.length ? <span>{item.contribution.updates.length} follow-up {item.contribution.updates.length === 1 ? "commit" : "commits"}</span> : null}</p></div>
          <div className="contribution-chips">{status ? <><span className="state-chip" data-state={status.state}>{stateLabel[status.state]}</span><span className="state-chip" data-ci={status.ci.state}>{ciLabel[status.ci.state]}</span>{status.reviewDecision === "CHANGES_REQUESTED" && <span className="state-chip" data-ci="failing">Changes requested</span>}{status.reviewDecision === "APPROVED" && <span className="state-chip" data-ci="passing">Approved</span>}</> : <span className="state-chip">Not checked yet</span>}</div>
        </div>
        {item.error && <p className="insight-notice">{item.error}</p>}
        {status && status.ci.failing.length > 0 && <p className="insight-caption">Failing: {status.ci.failing.join(", ")}</p>}
        {asks.length > 0 && <details className="contribution-feedback"><summary>{asks.length} reviewer {asks.length === 1 ? "comment" : "comments"}</summary><ul>{asks.map(entry => <li key={entry.id}><p><strong>{entry.author}</strong>{entry.file && <code>{entry.file}{entry.line ? `:${entry.line}` : ""}</code>}<span>{when(entry.at)}</span></p><p>{entry.body}</p></li>)}</ul></details>}
        <div className="contribution-item-actions"><button className="text-link" onClick={() => onRun(item.runId, item.projectId)}>Open run<ArrowRight size={16} weight="regular" /></button>{canFollowUp && <Button size="small" variant="secondary" onClick={() => onFollowUp(item.followUpTask, item.runId, item.projectId)}>Address feedback<ArrowRight size={16} weight="regular" /></Button>}</div>
      </article>;
    })}</div>}
  </>;
}
