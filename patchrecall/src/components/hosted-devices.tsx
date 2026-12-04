"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmAction, QueryStatus, Time } from "@/components/hosted-ui";
import { useHostedAction, useHostedQuery } from "../hosted-console/hooks";
import { hostedFetch, postJson, type Access, type Query } from "../hosted-console/http";
import { revokeDeviceFailure, unconfirmed } from "../hosted-console/messages";
import type { HostedRunnerDevice, HostedRunnerPairing } from "../../server/persistence/postgres/types";

const deviceStates = { pending: "Pairing pending", online: "Online", offline: "Offline", expired: "Expired", revoked: "Revoked" };

function PairDevice({ prefix, access, onPaired, onClose }: { prefix: string; access: Access; onPaired: () => void; onClose: () => void }) {
  const pending = useRef<AbortController | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<Query<HostedRunnerPairing> | null>(null);
  const codeReady = state?.state === "ready";
  useEffect(() => {
    if (codeReady) codeField.current?.focus();
    else nameField.current?.focus();
  }, [codeReady]);
  useEffect(() => () => { pending.current?.abort(); }, []);

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const label = String(new FormData(event.currentTarget).get("label") ?? "").trim();
    if (!label) { setState({ state: "error", message: "Enter a device name.", retryable: false }); return; }
    const controller = new AbortController();
    pending.current = controller;
    setState({ state: "loading" });
    const finish = (result: Query<HostedRunnerPairing>) => { if (!controller.signal.aborted) setState(result); };
    try {
      const reply = await hostedFetch(`${prefix}/runner-pairings`, access.token, controller.signal, { label });
      const body = await reply.json();
      if (controller.signal.aborted) return;
      if (reply.ok) {
        finish({ state: "ready", data: body });
        onPaired();
      } else {
        if (reply.status === 401) access.onExpired();
        if (reply.status === 403 && body.error === "access_denied") access.onForbidden?.();
        const message = reply.status === 429 ? "This workspace has reached its device enrollment limit."
          : reply.status === 400 ? "Use a shorter device name without control characters."
          : "The service could not issue a pairing code.";
        finish({ state: "error", message, retryable: false });
      }
    } catch {
      finish({ state: "error", message: "The service did not confirm a pairing code. Refresh the device list before trying again.", retryable: false });
    } finally { pending.current = null; }
  }

  if (state?.state === "ready") return <div className="hc-pair" aria-labelledby="hc-pair-title">
    <h3 id="hc-pair-title">Pairing code</h3>
    <input ref={codeField} aria-labelledby="hc-pair-title" className="hc-mono" value={state.data.pairingCode} readOnly autoComplete="off" onFocus={event => event.currentTarget.select()} />
    <p>Expires <Time value={state.data.expiresAt} />.</p>
    <p>On your runner, run this command from the launcher directory.</p>
    <code className="hc-pair-command">node runner-launcher.mjs run register --origin {window.location.origin}</code>
    <p>Enter the pairing code, then confirm this workspace ID.</p>
    <label htmlFor="hc-pair-workspace">Workspace ID</label>
    <textarea id="hc-pair-workspace" className="hc-mono hc-pair-identity" rows={2} value={state.data.workspaceId} readOnly onFocus={event => event.currentTarget.select()} />
    <Button size="small" variant="secondary" onClick={onClose}>Done</Button>
  </div>;

  const failed = state?.state === "error";
  return <form className="hc-pair" method="post" onSubmit={pair}>
    <label htmlFor="hc-device-name">Device name</label>
    <input ref={nameField} id="hc-device-name" name="label" autoComplete="off" maxLength={120} required aria-invalid={failed || undefined} aria-describedby={failed ? "hc-device-error" : undefined} />
    {failed && <p className="hc-notice" id="hc-device-error" role="alert">{state.message}</p>}
    <div className="hc-pair-actions">
      <Button size="small" type="submit" disabled={state?.state === "loading"}>{state?.state === "loading" ? "Issuing code…" : "Get pairing code"}</Button>
      <Button size="small" type="button" variant="ghost" onClick={onClose} disabled={state?.state === "loading"}>Cancel</Button>
    </div>
  </form>;
}

/** One device. Revoking asks first, sends nothing until confirmed, and shows the device as revoked only after the service says so. */
export function DeviceRow({ device, prefix, access, onRevoked, onChanged }: { device: HostedRunnerDevice; prefix: string; access: Access; onRevoked: (label: string) => void; onChanged: (message: string) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const { pending, run } = useHostedAction();
  const revocable = device.connection !== "revoked" && device.connection !== "expired" && device.state !== "revoked";

  function close() {
    setConfirming(false);
    setError("");
    requestAnimationFrame(() => trigger.current?.focus());
  }

  async function revoke() {
    setError("");
    try {
      const result = await run(signal => postJson(`${prefix}/runner-devices/${device.id}/revoke`, access, signal));
      if (!result) return;
      if (result.ok) { onRevoked(device.label); return; }
      const failure = revokeDeviceFailure(result.status, result.error);
      // A refresh replaces this row, so a message about stale data has to live in the pane.
      if (failure.refresh) onChanged(failure.message); else setError(failure.message);
    } catch (cause) {
      onChanged(unconfirmed("device", cause).message);
    }
  }

  return <li className="hc-device">
    <h3>{device.label}</h3>
    <span className="hc-pill" data-tone={device.connection === "online" ? "success" : device.connection === "offline" ? "attention" : "neutral"}>
      {deviceStates[device.connection]}
    </span>
    {device.lastSeenAt && <p>Last seen <Time value={device.lastSeenAt} /></p>}
    {revocable && (confirming
      ? <ConfirmAction
        prompt={<>Revoke <strong>{device.label}</strong>? It loses access to this workspace and stops receiving work. To use it again, pair it as a new device.</>}
        confirmLabel="Revoke device" busyLabel="Revoking…" cancelLabel="Keep device" pending={pending} error={error}
        onConfirm={() => void revoke()} onCancel={close} />
      : <Button ref={trigger} className="hc-device-revoke" size="small" variant="ghost" aria-label={`Revoke ${device.label}`} onClick={() => setConfirming(true)}>Revoke</Button>)}
  </li>;
}

export function RunnerDevices({ prefix, access }: { prefix: string; access: Access }) {
  const [pairing, setPairing] = useState(false);
  const [deviceRevision, setDeviceRevision] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const pairButton = useRef<HTMLButtonElement>(null);
  // Device enrollment needs owner authority. A device-only denial can occur after a role change.
  const devices = useHostedQuery<HostedRunnerDevice[]>(`${prefix}/runner-devices`, { ...access, revision: access.revision + deviceRevision, onForbidden: undefined });
  const refresh = () => setDeviceRevision(value => value + 1);
  return <aside className="hc-device-pane" aria-labelledby="hc-device-title">
    <header className="hc-section-title"><h2 id="hc-device-title" ref={heading} tabIndex={-1}>Runner devices</h2></header>
    {notice && <p className="hc-notice" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    {pairing ? <PairDevice prefix={prefix} access={access} onPaired={refresh} onClose={() => {
      setPairing(false);
      requestAnimationFrame(() => (pairButton.current ?? heading.current)?.focus());
    }} /> : devices.state === "ready" && <Button ref={pairButton} className="hc-device-pair" size="small" variant="secondary" onClick={() => { setNotice(undefined); setPairing(true); }}>Pair a device</Button>}
    {devices.state !== "ready" ? <QueryStatus query={devices} loading="Loading runner devices…" />
      : devices.data.length ? <ul className="hc-rows">{devices.data.map(device => <DeviceRow key={device.id} device={device} prefix={prefix} access={access} onChanged={message => { setNotice({ text: message, error: true }); refresh(); }}
        onRevoked={label => { setNotice({ text: `Revoked ${label}.` }); refresh(); requestAnimationFrame(() => heading.current?.focus()); }} />)}</ul>
        : <div className="hc-empty"><p className="hc-notice">No devices paired yet.</p><p className="hc-hint">Pair a device to run repairs on your own machine. Task text, checkout paths and credentials stay on the device.</p></div>}
  </aside>;
}
