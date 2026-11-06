"use client";
import { useState, type FormEvent } from "react";
import { ArrowRight, GitBranch, WarningCircle } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { api } from "@/lib/api";
import { verifyErrorMessage, verifyRequest } from "@/lib/verify-presentation";
import type { Project, Run } from "../../server/types";

/** Start of a verify run inside the composer: the head to judge and, optionally, the base to compare it with. */
export function VerifyEntry({ project, disabled, onStarted }: { project: Project; disabled: boolean; onStarted: (run: Run) => Promise<void> | void }) {
  const [head, setHead] = useState(""), [base, setBase] = useState("");
  const [error, setError] = useState(""), [pending, setPending] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const request = verifyRequest({ head, base });
    if (!request.ok) { setError(request.error); return; }
    setPending(true); setError("");
    try {
      const run = await api<Run>("runs/verify", { projectId: project.id, head: request.head, ...(request.base ? { base: request.base } : {}) });
      setHead(""); setBase(""); await onStarted(run);
    } catch (caught) { setError(verifyErrorMessage((caught as Error).message)); } finally { setPending(false); }
  }
  return <form onSubmit={submit} noValidate>
    <div className="verify-fields">
      <label className="field"><span>Branch, tag or commit to verify</span><input id="verify-head" className="code-input" value={head} onChange={event => setHead(event.target.value)} placeholder="fix/login-timeout" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={200} disabled={disabled} aria-invalid={error ? true : undefined} aria-describedby={error ? "verify-error" : undefined} required /></label>
      <label className="field"><span>Compare against (optional)</span><input id="verify-base" className="code-input" value={base} onChange={event => setBase(event.target.value)} placeholder="Leave empty to use the merge base" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={200} disabled={disabled} /><small>Defaults to the merge base with the branch you have checked out.</small></label>
    </div>
    {error && <div className="verify-form-error"><div className="error-message" id="verify-error" role="alert"><WarningCircle size={18} weight="regular" /><span>{error}</span></div></div>}
    <div className="composer-footer"><span><GitBranch size={16} weight="regular" />Checked in a separate worktree · nothing is merged</span><Button type="submit" disabled={!head.trim() || disabled || pending}>{pending ? "Starting…" : "Verify branch"}<ArrowRight size={16} weight="regular" /></Button></div>
  </form>;
}
