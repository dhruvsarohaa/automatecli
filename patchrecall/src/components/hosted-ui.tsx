"use client";

import { Component, useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { formatTime } from "../hosted-console/format";
import type { LiveQuery } from "../hosted-console/hooks";

export function Time({ value }: { value: string }) {
  const text = formatTime(value);
  return text ? <time className="hc-mono" dateTime={value}>{text}</time> : <span className="hc-mono">Time unavailable</span>;
}

/** Loading and failure states of a read. A failure that can succeed on a second attempt offers that attempt next to the message. */
export function QueryStatus({ query, loading }: { query: Exclude<LiveQuery<unknown>, { state: "ready" }>; loading: string }) {
  if (query.state === "loading") return <p className="hc-notice" role="status">{loading}</p>;
  return <div className="hc-query-error">
    <p className="hc-notice" role="alert">{query.message}</p>
    {query.retryable && <Button size="small" variant="secondary" onClick={query.retry}>Try again</Button>}
  </div>;
}

export function saveHostedBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  try { anchor.click(); }
  finally { anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1_000); }
}

/** Keeps one view's rendering fault from blanking the whole console. The session and the workspace picker stay usable. */
export class HostedErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { failed: boolean; resetKey?: string }> {
  state = { failed: false, resetKey: this.props.resetKey };
  static getDerivedStateFromError() { return { failed: true }; }
  static getDerivedStateFromProps(props: { resetKey?: string }, state: { failed: boolean; resetKey?: string }) {
    return props.resetKey === state.resetKey ? null : { failed: false, resetKey: props.resetKey };
  }
  render() {
    return this.state.failed
      ? <p className="hc-notice" role="alert">This view could not be displayed. Refresh the workspace to try again, or choose another workspace.</p>
      : this.props.children;
  }
}

/** Two-step confirmation for an action that cannot be undone. The first press only asks; nothing is sent until the second. */
export function ConfirmAction({ prompt, confirmLabel, busyLabel, cancelLabel, pending, error, onConfirm, onCancel }: {
  prompt: ReactNode; confirmLabel: string; busyLabel: string; cancelLabel: string; pending: boolean; error?: string; onConfirm: () => void; onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  // Focus starts on the safe choice, so an accidental Enter keeps things as they are.
  useEffect(() => { cancel.current?.focus(); }, []);
  return <div className="hc-confirm" role="group" aria-label={confirmLabel}>
    <p>{prompt}</p>
    <div className="hc-data-actions">
      <Button size="small" variant="danger" disabled={pending} onClick={onConfirm}>{pending ? busyLabel : confirmLabel}</Button>
      <Button ref={cancel} size="small" variant="secondary" disabled={pending} onClick={onCancel}>{cancelLabel}</Button>
    </div>
    {error && <p className="hc-notice" role="alert">{error}</p>}
  </div>;
}
