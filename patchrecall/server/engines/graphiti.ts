import path from "node:path";
import { execute } from "../process";
import { memoryEnvironment } from "../env";
import { root } from "../store";
import { canonicalEndpoint } from "../endpoint-forms";
import type { Project, Settings } from "../types";
import type { MemoryEngine } from "./types";

/** Graphiti's OpenAI clients append their routes to these URLs, so they must include the /v1 mount even if it was left off. */
export function bridgeSettings(settings: Settings): Settings {
  return { ...settings, memoryBaseUrl: canonicalEndpoint("openai", settings.memoryBaseUrl), embeddingBaseUrl: canonicalEndpoint("openai", settings.embeddingBaseUrl) };
}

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
      input: JSON.stringify({ operation, namespace: project?.namespace, settings: bridgeSettings(settings), ...payload }),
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
    const result = await this.request<{ detail: string }>("health", null, settings, { probeWrite: Boolean(options.probeWrite) }, options.signal);
    return {
      ready: true,
      detail: result.detail,
    };
  }
}
