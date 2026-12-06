"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hostedFetch, failureCode, networkFailure, readFailure, reportDenied, type Access, type Query } from "./http";

export type LiveQuery<T> = Query<T> & { retry(): void };

/** Reads one path. A newer request (path, token, revision or retry) cancels the older one, and a late answer to the older
 * one is never shown. A 401 ends the session and an `access_denied` 403 reports changed membership. */
export function useHostedQuery<T>(path: string, { token, revision, onExpired, onForbidden }: Access): LiveQuery<T> {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ path, token, revision, attempt, onExpired, onForbidden }), [path, token, revision, attempt, onExpired, onForbidden]);
  const [settled, setSettled] = useState<{ request: typeof request; result: Query<T> }>();
  const retry = useCallback(() => setAttempt(value => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const finish = (result: Query<T>) => { if (!controller.signal.aborted) setSettled({ request, result }); };
    async function read() {
      try {
        const response = await hostedFetch(request.path, request.token, controller.signal);
        if (controller.signal.aborted) return;
        if (response.ok) {
          finish({ state: "ready", data: await response.json() as T });
          return;
        }
        const error = await failureCode(response);
        if (controller.signal.aborted) return;
        reportDenied(request, response.status, error);
        finish({ state: "error", ...readFailure(response.status, error) });
      } catch (cause) {
        finish({ state: "error", ...networkFailure(cause) });
      }
    }
    void read();
    return () => controller.abort();
  }, [request]);

  const result: Query<T> = settled?.request === request ? settled.result : { state: "loading" };
  return { ...result, retry };
}

/** Runs one cancellable write at a time. Leaving the view cancels it. `run` resolves undefined when another write is
 * already running or this one was cancelled, and rejects with whatever the task threw. */
export function useHostedAction() {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => () => active.current?.abort(), []);
  const run = useCallback(async <T,>(task: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
    if (active.current) return undefined;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    try {
      const value = await task(controller.signal);
      return controller.signal.aborted ? undefined : value;
    } catch (cause) {
      if (controller.signal.aborted) return undefined;
      throw cause;
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }, []);
  return { pending, run };
}
