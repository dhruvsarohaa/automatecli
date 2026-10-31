import path from "node:path";
import { execute } from "../process";
import { memoryEnvironment } from "../env";
import { root } from "../store";
import type { Project, Settings } from "../types";
import type { MemoryEngine } from "./types";

export class GraphitiMemoryEngine implements MemoryEngine {
  readonly id = "graphiti";
  readonly name = "Temporal Context & Memory Graph Bridge";

  async request<T>(
    operation: string,
    project: Project | null,
    settings: Settings,
    payload: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<T> {
    const result = await execute({
      command: settings.python.command,
      args: [...(settings.python.args || []), path.join(root, "python", "memory_bridge.py")],
    }, {
      cwd: root,
      input: JSON.stringify({ operation, namespace: project?.namespace, settings, ...payload }),
      timeoutMs: operation === "health" ? 20_000 : settings.timeoutSeconds * 1000,
      signal,
      inheritEnv: false,
      env: memoryEnvironment(settings),
    });

    const line = result.output.split(/\r?\n/).findLast(line => line.startsWith("PATCHRECALL_RESULT="));
    if (!line) throw new Error(`Graphiti bridge failed: ${result.output.slice(-1800) || "no response"}`);
    const response = JSON.parse(line.slice("PATCHRECALL_RESULT=".length));
    if (!response.ok || result.code !== 0) throw new Error(response.error || "Graphiti request failed.");
    return response.data as T;
  }

  async checkReadiness(settings: Settings, options: { probeWrite?: boolean; signal?: AbortSignal } = {}): Promise<{ ready: boolean; detail: string }> {
    await this.request("health", null, settings, { probeWrite: Boolean(options.probeWrite) }, options.signal);
    return {
      ready: true,
      detail: options.probeWrite
        ? "Graphiti configuration, database connectivity, and graph write verification succeeded."
        : "Graphiti configuration and database connectivity are available. Important run outcomes also enter a durable local journal with retryable graph synchronization.",
    };
  }
}
