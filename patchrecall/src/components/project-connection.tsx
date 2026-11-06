"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowClockwise, ArrowRight, FolderSimple, GitBranch, GithubLogo, WarningCircle } from "@phosphor-icons/react";
import { api } from "@/lib/api";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import { FolderImportForm } from "./folder-source";
import type { ImportOperation } from "../../server/types";

type Attempt = { id?: string; cancelled: boolean; controller: AbortController };

export function ConnectProjectDialog({ open, onOpenChange, onConnected, onProgress }: {
  open: boolean; onOpenChange: (open: boolean) => void;
  onConnected: (projectId: string) => Promise<void>; onProgress: () => void;
}) {
  const [source, setSource] = useState<"github" | "local" | "folder">("github");
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<Attempt | null>(null);
  const cancel = async (attempt: Attempt) => {
    attempt.cancelled = true; attempt.controller.abort();
    if (attempt.id) await api(`imports/${attempt.id}/cancel`, {});
    onProgress();
  };
  useEffect(() => () => {
    const attempt = active.current;
    if (attempt) { attempt.cancelled = true; attempt.controller.abort(); if (attempt.id) void api(`imports/${attempt.id}/cancel`, {}).catch(() => {}); }
  }, []);
  const close = (next: boolean) => {
    if (!next && active.current) void cancel(active.current).catch(err => setError(err.message));
    setPending(false); onOpenChange(next);
  };
  return <Modal open={open} onOpenChange={close} title="Add a project" description="Connect Git source or inspect a local folder without Git. No model requests run during connection.">
      <div className="source-switch folder-source-switch" role="group" aria-label="Project source">
        <button type="button" aria-pressed={source === "github"} disabled={pending} onClick={() => { setSource("github"); setValue(""); setError(""); }}><GithubLogo size={18} weight="regular" />GitHub URL</button>
        <button type="button" aria-pressed={source === "local"} disabled={pending} onClick={() => { setSource("local"); setValue(""); setError(""); }}><GitBranch size={18} weight="regular" />Local Git folder</button>
        <button type="button" aria-pressed={source === "folder"} disabled={pending} onClick={() => { setSource("folder"); setValue(""); setError(""); }}><FolderSimple size={18} weight="regular" />Folder without Git</button>
      </div>
    {source === "folder" ? <FolderImportForm onCancel={() => close(false)} onConnected={async id => { await onConnected(id); onOpenChange(false); }} /> : <form aria-busy={pending} onSubmit={async event => {
      event.preventDefault();
      const attempt: Attempt = { cancelled: false, controller: new AbortController() };
      active.current = attempt; setPending(true); setError("");
      try {
        let operation = await api<ImportOperation>("imports", source === "github" ? { url: value.trim() } : { path: value.trim() });
        attempt.id = operation.id; onProgress();
        if (attempt.cancelled) { await cancel(attempt); return; }
        while (operation.status === "running") {
          await new Promise(resolve => setTimeout(resolve, 400));
          attempt.controller.signal.throwIfAborted();
          operation = await api<ImportOperation>(`imports/${operation.id}`, undefined, attempt.controller.signal);
        }
        if (attempt.cancelled) return;
        if (operation.status !== "completed" || !operation.projectId) throw new Error(operation.error || "The project connection did not complete.");
        await onConnected(operation.projectId);
        setValue(""); setPending(false); active.current = null; onOpenChange(false);
      } catch (err) {
        if (!attempt.cancelled && active.current === attempt) setError((err as Error).message);
      } finally {
        if (active.current === attempt) { active.current = null; setPending(false); onProgress(); }
      }
    }}>
      <label className="field"><span>{source === "github" ? "GitHub repository URL" : "Project directory"}</span>
        <input autoFocus key={source} disabled={pending} value={value} onChange={event => setValue(event.target.value)} placeholder={source === "github" ? "https://github.com/owner/repository" : "C:/Projects/your-project"} required maxLength={2000} />
        <small>{source === "github" ? "Private repositories use your existing Git credentials. The app owns the separate clone." : "Use the absolute Git-root path on the machine running AutomateCLI. Repair starts from committed HEAD; local edits stay in your original folder."}</small>
      </label>
      <div className="connection-explainer"><GitBranch size={18} weight="regular" /><div><strong>Inspect first and set up engines when you need them</strong><p>We identify the source revision, toolchain, and available checks. Connecting never installs dependencies or runs project scripts.</p></div></div>
      {pending && <p className="connection-progress" role="status"><ArrowClockwise className="rotating" size={16} weight="regular" />{source === "github" ? "Cloning and inspecting source. You can cancel this connection." : "Inspecting the project on this machine."}</p>}
      {error && <div className="error-message" role="alert"><WarningCircle size={18} weight="regular" /><span>{error}</span></div>}
      <div className="modal-actions"><Button variant="secondary" type="button" onClick={() => close(false)}>{pending ? "Cancel connection" : "Cancel"}</Button><Button disabled={pending || !value.trim()}>{pending ? "Connecting…" : source === "github" ? "Clone & inspect" : "Connect & inspect"}<ArrowRight size={16} weight="regular" /></Button></div>
    </form>}
  </Modal>;
}
