"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmAction, QueryStatus, Time } from "@/components/hosted-ui";
import { useHostedAction, useHostedQuery } from "../hosted-console/hooks";
import { postJson, type Access } from "../hosted-console/http";
import { secretFailure, unconfirmed, type SecretAction } from "../hosted-console/messages";
import type { HostedProject } from "../../server/persistence/postgres/types";
import type { HostedSecret } from "../../server/hosted/secrets/types";

const purposes = { model: "Model", repository: "Repository", check: "Check" } as const;
/** What the panel tells the user after a write. `refresh` asks the panel to reload the list because it may be out of date. */
type Report = (notice: { text: string; error?: boolean }, refresh?: boolean) => void;

/** One secret's metadata and, for writers, its rotate and revoke actions. The stored value is never loaded or shown. */
export function SecretRow({ secret, prefix, access, canWrite, report }: { secret: HostedSecret; prefix: string; access: Access; canWrite: boolean; report: Report }) {
  const [mode, setMode] = useState<"rotate" | "revoke">();
  const [error, setError] = useState("");
  const rotateButton = useRef<HTMLButtonElement>(null);
  const revokeButton = useRef<HTMLButtonElement>(null);
  const { pending, run } = useHostedAction();
  const revoked = secret.revokedAt !== null;

  function close() {
    const returnTo = mode === "rotate" ? rotateButton : revokeButton;
    setMode(undefined);
    setError("");
    requestAnimationFrame(() => returnTo.current?.focus());
  }

  async function send(action: Exclude<SecretAction, "create">, body: object, done: string, after?: () => void) {
    setError("");
    try {
      const result = await run(signal => postJson(`${prefix}/secrets/${secret.id}/${action}`, access, signal, body));
      if (!result) return;
      if (result.ok) { after?.(); report({ text: done }, true); return; }
      const failure = secretFailure(action, result.status, result.error);
      if (failure.refresh) report({ text: failure.message, error: true }, true); else setError(failure.message);
    } catch (cause) {
      report({ text: unconfirmed("secret", cause).message, error: true }, true);
    }
  }

  function rotate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = String(new FormData(form).get("value") ?? "");
    if (!value) { setError("Enter the new value."); return; }
    void send("rotate", { expectedRevision: secret.revision, value }, `Rotated ${secret.name}. The list shows its current version.`, () => form.reset());
  }

  return <li className="hc-secret">
    <div className="hc-secret-head">
      <h4>{secret.name}</h4>
      <span className="hc-pill" data-tone="neutral">{purposes[secret.purpose]}</span>
      {revoked && <span className="hc-pill" data-tone="attention">Revoked</span>}
    </div>
    <p className="hc-secret-meta">
      Version {secret.currentVersion} · {revoked ? <>Revoked <Time value={secret.revokedAt!} /></> : <>Updated <Time value={secret.updatedAt} /></>}
    </p>
    {canWrite && !revoked && !mode && <div className="hc-data-actions">
      <Button ref={rotateButton} size="small" variant="secondary" aria-label={`Rotate ${secret.name}`} onClick={() => setMode("rotate")}>Rotate</Button>
      <Button ref={revokeButton} size="small" variant="ghost" aria-label={`Revoke ${secret.name}`} onClick={() => setMode("revoke")}>Revoke</Button>
    </div>}
    {mode === "rotate" && <form className="hc-pair" method="post" onSubmit={rotate}>
      <label htmlFor={`hc-rotate-${secret.id}`}>New value for {secret.name}</label>
      <input id={`hc-rotate-${secret.id}`} name="value" type="password" autoComplete="off" spellCheck={false} maxLength={16384} required autoFocus
        aria-describedby={`hc-rotate-hint-${secret.id}`} aria-invalid={error ? true : undefined} />
      <p className="hc-hint" id={`hc-rotate-hint-${secret.id}`}>The new value replaces the stored one and cannot be viewed again.</p>
      {error && <p className="hc-notice" role="alert">{error}</p>}
      <div className="hc-pair-actions">
        <Button size="small" type="submit" disabled={pending}>{pending ? "Rotating…" : "Rotate secret"}</Button>
        <Button size="small" type="button" variant="ghost" disabled={pending} onClick={close}>Keep current value</Button>
      </div>
    </form>}
    {mode === "revoke" && <ConfirmAction
      prompt={<>Revoke <strong>{secret.name}</strong>? Runs can no longer use it, and a revoked secret cannot be restored. Add a new secret to replace it.</>}
      confirmLabel="Revoke secret" busyLabel="Revoking…" cancelLabel="Keep secret" pending={pending} error={error}
      onConfirm={() => void send("revoke", { expectedRevision: secret.revision }, `Revoked ${secret.name}.`)} onCancel={close} />}
  </li>;
}

function NewSecret({ project, prefix, access, report }: { project: HostedProject; prefix: string; access: Access; report: Report }) {
  const [error, setError] = useState("");
  const nameField = useRef<HTMLInputElement>(null);
  const { pending, run } = useHostedAction();

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name") ?? "").trim(), value = String(data.get("value") ?? ""), purpose = String(data.get("purpose") ?? "");
    if (!name) { setError("Enter a secret name."); return; }
    if (!value) { setError("Enter the secret value."); return; }
    setError("");
    try {
      const result = await run(signal => postJson(`${prefix}/secrets`, access, signal, { projectId: project.id, name, purpose, value }));
      if (!result) return;
      if (result.ok) {
        form.reset();
        report({ text: `Saved ${name}. The value cannot be viewed again.` }, true);
        nameField.current?.focus();
        return;
      }
      const failure = secretFailure("create", result.status, result.error);
      if (failure.refresh) report({ text: failure.message, error: true }, true); else setError(failure.message);
    } catch (cause) {
      report({ text: unconfirmed("secret", cause).message, error: true }, true);
    }
  }

  return <form className="hc-pair hc-secret-form" method="post" onSubmit={create}>
    <h4>Add a secret</h4>
    <label htmlFor="hc-secret-name">Name</label>
    <input ref={nameField} id="hc-secret-name" name="name" autoComplete="off" maxLength={160} required />
    <label htmlFor="hc-secret-purpose">Purpose</label>
    <select id="hc-secret-purpose" name="purpose" defaultValue="model">
      <option value="model">Model credential</option>
      <option value="repository">Repository credential</option>
      <option value="check">Check credential</option>
    </select>
    <label htmlFor="hc-secret-value">Value</label>
    <input id="hc-secret-value" name="value" type="password" autoComplete="off" spellCheck={false} maxLength={16384} required aria-describedby="hc-secret-hint" aria-invalid={error ? true : undefined} />
    <p className="hc-hint" id="hc-secret-hint">Stored encrypted. Once saved, the value cannot be viewed again; replace it by rotating.</p>
    {error && <p className="hc-notice" role="alert">{error}</p>}
    <Button size="small" type="submit" disabled={pending}>{pending ? "Saving…" : "Save secret"}</Button>
  </form>;
}

function SecretsBody({ project, prefix, access, canWrite }: { project: HostedProject; prefix: string; access: Access; canWrite: boolean }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const secrets = useHostedQuery<HostedSecret[]>(`${prefix}/secrets?projectId=${project.id}`, { ...access, revision: access.revision + revision });
  const report: Report = (next, refresh) => { setNotice(next); if (refresh) setRevision(value => value + 1); };
  return <div className="hc-secrets-body">
    {notice && <p className="hc-notice" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    {secrets.state !== "ready" ? <QueryStatus query={secrets} loading="Loading secrets…" /> : <>
      {secrets.data.length
        ? <ul className="hc-rows">{secrets.data.map(secret => <SecretRow key={secret.id} secret={secret} prefix={prefix} access={access} canWrite={canWrite} report={report} />)}</ul>
        : <p className="hc-notice">No secrets for this project yet.</p>}
      {canWrite ? <NewSecret project={project} prefix={prefix} access={access} report={report} />
        : <p className="hc-hint">Your access is read-only. Members and owners can add, rotate and revoke secrets.</p>}
    </>}
  </div>;
}

/** Project secrets. Values go in but never come back: the list shows names, purposes and versions only. */
export function ProjectSecrets({ project, prefix, access, canWrite }: { project: HostedProject; prefix: string; access: Access; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  return <details className="hc-data hc-secrets" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Secrets</summary>
    {open && <SecretsBody project={project} prefix={prefix} access={access} canWrite={canWrite} />}
  </details>;
}
