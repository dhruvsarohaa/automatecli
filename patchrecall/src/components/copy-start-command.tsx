"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "@phosphor-icons/react/dist/ssr";

export function CopyStartCommand() {
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(reset.current), []);

  async function copy() {
    clearTimeout(reset.current);
    try {
      await navigator.clipboard.writeText("npm run dev");
      setStatus("copied");
      reset.current = setTimeout(() => setStatus("idle"), 1500);
    } catch {
      setStatus("error");
    }
  }

  return <div className="command-chip">
    <code><span aria-hidden="true">$ </span>npm run dev</code>
    <button type="button" onClick={copy} aria-label="Copy start command" title="Copy npm run dev">
      {status === "copied" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      <span aria-live="polite">{status === "copied" ? "Copied" : status === "error" ? "Retry" : "Copy"}</span>
    </button>
    <span className="copy-status" role="status">{status === "error" ? "Clipboard unavailable. Select and copy npm run dev manually, or retry." : ""}</span>
  </div>;
}
