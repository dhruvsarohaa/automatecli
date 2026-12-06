"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { RunnerDevices } from "@/components/hosted-devices";
import { FirstRunGuide, ReadOnlyNotice } from "@/components/hosted-onboarding";
import { ProjectRuns } from "@/components/hosted-runs";
import { HostedErrorBoundary, QueryStatus, Time } from "@/components/hosted-ui";
import { WorkspaceDataPanel, WorkspaceUsagePanel } from "@/components/hosted-workspace-data";
import { useHostedQuery } from "../hosted-console/hooks";
import { hostedFetch, longestTimer, reportDenied, sessionDelay, type Access } from "../hosted-console/http";
import { projectFailure, unconfirmed } from "../hosted-console/messages";
import type { HostedProject, WorkspaceDeletion, WorkspaceDirectory, WorkspaceMembership } from "../../server/persistence/postgres/types";

const directoryPath = "/hosted/v1/workspaces";
const roles = { owner: "Owner", member: "Member", viewer: "Viewer" };

function NewProjectForm({ prefix, access, onCreated, onChanged, onClose }: { prefix: string; access: Access; onCreated: (project: HostedProject) => void; onChanged: () => void; onClose: () => void }) {
  const [state, setState] = useState<{ state: "loading" } | { state: "error"; message: string }>();
  const pending = useRef<AbortController | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  // One identity per form, so a retry after an unconfirmed attempt cannot create a second project.
  const [projectId] = useState(() => globalThis.crypto?.randomUUID?.());
  useLayoutEffect(() => { nameField.current?.focus(); }, []);
  useEffect(() => () => { pending.current?.abort(); }, []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim(), description = String(form.get("description") ?? "").trim();
    if (!name) { setState({ state: "error", message: "Enter a project name." }); nameField.current?.focus(); return; }
    const controller = new AbortController();
    pending.current = controller;
    setState({ state: "loading" });
    try {
      const reply = await hostedFetch(`${prefix}/projects`, access.token, controller.signal, { ...(projectId && { id: projectId }), name, ...(description && { description }) });
      const body = await reply.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (reply.ok) { setState(undefined); onCreated(body as HostedProject); return; }
      reportDenied(access, reply.status, body.error);
      setState({ state: "error", message: projectFailure(reply.status) });
      if (reply.status === 409) onChanged();
    } catch (cause) {
      if (!controller.signal.aborted) {
        setState({ state: "error", message: unconfirmed("project", cause).message });
        onChanged();
      }
    } finally { pending.current = null; }
  }

  const failed = state?.state === "error";
  return <form className="hc-pair" method="post" onSubmit={create}>
    <label htmlFor="hc-project-name">Project name</label>
    <input ref={nameField} id="hc-project-name" name="name" autoComplete="off" maxLength={160} required aria-invalid={failed || undefined} aria-describedby={failed ? "hc-project-error" : undefined} />
    <label htmlFor="hc-project-description">Description (optional)</label>
    <input id="hc-project-description" name="description" autoComplete="off" maxLength={2000} />
    {failed && <p className="hc-notice" id="hc-project-error" role="alert">{state.message}</p>}
    <div className="hc-pair-actions">
      <Button size="small" type="submit" disabled={state?.state === "loading"}>{state?.state === "loading" ? "Creating…" : "Create project"}</Button>
      <Button size="small" type="button" variant="ghost" onClick={onClose} disabled={state?.state === "loading"}>Cancel</Button>
    </div>
  </form>;
}

function WorkspaceView({ workspace, access, onDeleted }: {
  workspace: WorkspaceMembership; access: Access; onDeleted: (receipt: WorkspaceDeletion) => void;
}) {
  const prefix = `${directoryPath}/${workspace.id}`;
  const [projectRevision, setProjectRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const newProject = useRef<HTMLButtonElement>(null);
  const projectHeading = useRef<HTMLHeadingElement>(null);
  const projects = useHostedQuery<HostedProject[]>(`${prefix}/projects`, { ...access, revision: access.revision + projectRevision });
  const [projectId, setProjectId] = useState<string>();
  const project = projects.state === "ready" ? projects.data.find(value => value.id === projectId) ?? projects.data[0] : undefined;
  const writer = workspace.role !== "viewer";
  return <>
    <header className="hc-workspace-title"><p>{roles[workspace.role]}</p><h1>{workspace.name}</h1></header>
    {!writer && <ReadOnlyNotice />}
    {writer && <WorkspaceUsagePanel prefix={prefix} access={access} />}
    <WorkspaceDataPanel prefix={prefix} workspace={workspace} access={access} onDeleted={onDeleted} />
    {projects.state === "ready" && !projects.data.length && <FirstRunGuide role={workspace.role} creating={creating} onCreateProject={() => setCreating(true)} />}
    <div className="hc-workspace" data-owner={workspace.role === "owner"}>
      <nav className="hc-project-pane" aria-labelledby="hc-project-title">
        <header className="hc-section-title"><h2 id="hc-project-title" ref={projectHeading} tabIndex={-1}>Projects</h2>
          {writer && !creating && <Button ref={newProject} size="small" variant="secondary" onClick={() => setCreating(true)}>New project</Button>}</header>
        {creating && <NewProjectForm prefix={prefix} access={access} onChanged={() => setProjectRevision(value => value + 1)}
          onClose={() => { setCreating(false); requestAnimationFrame(() => (newProject.current ?? projectHeading.current)?.focus()); }}
          onCreated={created => {
            setCreating(false); setProjectId(created.id); setProjectRevision(value => value + 1);
            requestAnimationFrame(() => projectHeading.current?.focus());
          }} />}
        {projects.state !== "ready" ? <QueryStatus query={projects} loading="Loading projects…" />
          : projects.data.length ? <ul className="hc-rows">{projects.data.map(item => <li key={item.id}>
            <button type="button" className="hc-choice" aria-pressed={project?.id === item.id} onClick={() => setProjectId(item.id)}>{item.name}</button>
          </li>)}</ul> : <p className="hc-notice">No projects in this workspace yet.</p>}
      </nav>
      {project && <ProjectRuns key={project.id} project={project} prefix={prefix} access={access} canPublish={writer} owner={workspace.role === "owner"} />}
      {workspace.role === "owner" && <RunnerDevices prefix={prefix} access={access} />}
    </div>
  </>;
}

function WorkspaceSession({ token, onExpired, onDisconnect, disconnectLabel = "Disconnect" }: { token: string; onExpired: () => void; onDisconnect: () => void; disconnectLabel?: string }) {
  const [revision, setRevision] = useState(0);
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const [selected, setSelected] = useState<string>();
  const [changed, setChanged] = useState(false);
  const [deletion, setDeletion] = useState<{ name: string; receipt: WorkspaceDeletion }>();
  const receipt = useRef<HTMLParagraphElement>(null);
  const revoked = useCallback(() => {
    setChanged(true);
    setPages([null]);
    setSelected(undefined);
    setRevision(value => value + 1);
  }, []);
  const cursor = pages.at(-1);
  const directory = useHostedQuery<WorkspaceDirectory>(cursor ? `${directoryPath}?after=${cursor}` : directoryPath,
    { token, revision, onExpired, onForbidden: onExpired });
  const workspaces = directory.state === "ready" ? directory.data.workspaces : [];
  const workspace = workspaces.find(value => value.id === selected) ?? (changed ? undefined : workspaces[0]);
  // The deletion form disappears when the request succeeds, so the receipt takes focus instead of the page body.
  useEffect(() => { if (deletion) receipt.current?.focus(); }, [deletion]);

  return <>
    <header className="hc-bar">
      <Brand />
      <div className="hc-session-actions">
        <label className="hc-selector">Workspace
          <select aria-label="Workspace" value={workspace?.id ?? ""} disabled={!workspaces.length} onChange={event => { setSelected(event.target.value); setChanged(false); }}>
            {!workspace && <option value="" disabled>{workspaces.length ? "Select workspace" : "No workspace selected"}</option>}
            {workspaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <Button variant="secondary" onClick={() => setRevision(value => value + 1)}>Refresh</Button>
        <Button variant="ghost" onClick={onDisconnect}>{disconnectLabel}</Button>
      </div>
    </header>
    <main className="hc-content">
      {deletion && <p ref={receipt} tabIndex={-1} className="hc-notice hc-deletion-receipt" role="status">
        Deletion requested for {deletion.name}. {deletion.receipt.status === "local_purge_complete" ? "Local purge complete." : "Purge pending."} <Time value={deletion.receipt.requestedAt} />
      </p>}
      {changed && <p className="hc-notice hc-access-notice" role="alert">Workspace access changed. Select an available workspace.</p>}
      {directory.state !== "ready" ? <QueryStatus query={directory} loading="Loading your workspaces…" /> : <>
        {(pages.length > 1 || directory.data.nextCursor) && <nav className="hc-page-controls" aria-label="Workspace pages">
          <Button size="small" variant="secondary" disabled={pages.length <= 1} onClick={() => { setPages(value => value.slice(0, -1)); setSelected(undefined); }}>Previous workspaces</Button>
          <Button size="small" variant="secondary" disabled={!directory.data.nextCursor} onClick={() => { setPages(value => [...value, directory.data.nextCursor]); setSelected(undefined); }}>More workspaces</Button>
        </nav>}
        {!workspaces.length && (pages.length > 1 ? <p className="hc-notice">No accessible workspaces on this page.</p>
          : <section className="hc-empty" aria-labelledby="hc-no-workspace-title">
            <h2 id="hc-no-workspace-title">No workspace yet</h2>
            <p className="hc-notice">This account is not a member of any workspace. Ask a workspace owner to add it, then choose Refresh.</p>
          </section>)}
        {workspace && <HostedErrorBoundary resetKey={`${workspace.id}:${revision}`}>
          <WorkspaceView key={workspace.id} workspace={workspace} access={{ token, revision, onExpired, onForbidden: revoked }} onDeleted={receipt => {
            setDeletion({ name: workspace.name, receipt });
            setSelected(undefined);
            setChanged(false);
            setPages([null]);
            setRevision(value => value + 1);
          }} />
        </HostedErrorBoundary>}
      </>}
    </main>
  </>;
}

function Brand() { return <div className="hc-brand"><strong>AutomateCLI</strong><span>Hosted</span></div>; }

/** With `signIn`, the console uses provider sign-in instead of an operator-issued session token. `initialExpiresAt` is when
 * that token stops working (epoch milliseconds), so the console can end the session itself instead of waiting for a refusal. */
export type ConsoleSignIn = { initialToken?: string; initialExpiresAt?: number; message?: string; start(): void; end(token: string): void };

/** After a refused or ended session the provider would sign the same account straight back in, so this screen also
 * offers a provider sign-out (`onSignOut`). While a sign-out is under way it offers nothing to click. */
export function ConsoleSignInScreen({ message, leaving, onSignIn, onSignOut }: { message: string; leaving: boolean; onSignIn: () => void; onSignOut?: () => void }) {
  return <>
    <header className="hc-bar"><Brand /></header>
    <main className="hc-entry">
      {leaving ? <><h1>Signing out</h1><p role="status">Ending your session…</p></> : <>
        <h1>Sign in to your workspace</h1>
        <p>Use the account your workspace owner enrolled.</p>
        {message && <p className="hc-notice" role="alert">{message}</p>}
        <div className="hc-entry-actions">
          <Button onClick={onSignIn}>Sign in</Button>
          {onSignOut && <Button variant="secondary" onClick={onSignOut}>Sign out</Button>}
        </div>
      </>}
    </main>
  </>;
}

export function HostedConsole({ signIn }: { signIn?: ConsoleSignIn } = {}) {
  const [token, setToken] = useState(signIn?.initialToken ?? "");
  const [message, setMessage] = useState(signIn?.message ?? "");
  const [ended, setEnded] = useState("");
  const [leaving, setLeaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const expiresAt = signIn?.initialExpiresAt;
  const end = useCallback((text: string) => {
    setToken("");
    if (signIn) setEnded(token);
    setMessage(text);
  }, [signIn, token]);
  const onExpired = useCallback(() => end(signIn ? "Your session ended, or this account is not enrolled. Sign in again, or sign out to use a different account."
    : "Your workspace session ended. Connect with a current session token."), [end, signIn]);
  const leave = (current: string) => { setToken(""); setEnded(""); setMessage(""); setLeaving(true); signIn?.end(current); };

  // A provider token has a known end. Ending the session then, and when a sleeping tab wakes up, spares the user a screen
  // of failed requests that all say the same thing.
  useEffect(() => {
    if (!token || expiresAt === undefined) return;
    const expire = () => { if (sessionDelay(expiresAt, Date.now()) === 0) end("Your sign-in expired. Sign in again to continue."); };
    // The extra moment keeps a timer that fires a hair early from leaving the session open past its end.
    const timer = window.setTimeout(expire, Math.min((sessionDelay(expiresAt, Date.now()) ?? longestTimer) + 50, longestTimer));
    document.addEventListener("visibilitychange", expire);
    window.addEventListener("focus", expire);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", expire); window.removeEventListener("focus", expire); };
  }, [token, expiresAt, end]);

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!window.isSecureContext) { setMessage("Connect through a secure service address."); return; }
    const value = input.current?.value.trim() ?? "";
    if (!/^[A-Za-z0-9._~+/\-]+=*$/.test(value)) { setMessage("Enter a valid workspace session token."); return; }
    if (input.current) input.current.value = "";
    setMessage("");
    setToken(value);
  }

  return <div className="hc" data-lenis-prevent>
    {token ? <WorkspaceSession token={token} onExpired={onExpired} disconnectLabel={signIn ? "Sign out" : "Disconnect"}
      onDisconnect={() => { if (signIn) leave(token); else { setToken(""); setMessage(""); } }} /> : signIn ? <ConsoleSignInScreen message={message} leaving={leaving}
      onSignIn={() => signIn.start()} onSignOut={ended ? () => leave(ended) : undefined} /> : <>
      <header className="hc-bar"><Brand /></header>
      <main className="hc-entry">
        <h1>Connect to your workspace</h1>
        <p>Use a session token issued by your workspace operator.</p>
        <form className="hc-entry-form" method="post" onSubmit={connect}>
          <label htmlFor="hc-token">Session token</label>
          <input ref={input} id="hc-token" type="password" autoComplete="off" required maxLength={8192} spellCheck={false} aria-invalid={message ? true : undefined} aria-describedby={message ? "hc-token-error" : undefined} />
          {message && <p className="hc-notice" id="hc-token-error" role="alert">{message}</p>}
          <Button type="submit">Connect</Button>
        </form>
      </main>
    </>}
  </div>;
}
