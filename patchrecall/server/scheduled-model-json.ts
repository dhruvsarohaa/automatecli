import { modelJson, type ModelRetry } from "./model-endpoint";
import { modelCapacity, ModelCapacityError, assertCompleteModelOutput } from "./model-capacity";
import { runModelCall, type ModelCallObserver } from "./model-scheduler";
import { isLoopbackHost, modelDeadline, settingTimeoutMs, explainModelFailure } from "./model-timeout";
import type { Settings } from "./types";

/** Direct structured adapters participate in the same lease and capacity policy
 * as planning, intelligence and scoped edits. Input is rejected whole. */
export function scheduledModelJson(endpoint: URL, settings: Settings, body: { model: string; messages: { role: string; content: string }[]; max_tokens: number; [key: string]: unknown }, headers: Record<string, string>, options: { signal?: AbortSignal; step: string; onModelCall?: ModelCallObserver; retry?: ModelRetry }) {
  const local = isLoopbackHost(endpoint.hostname), limit = { ms: settingTimeoutMs(settings), local, fromSetting: true };
  return runModelCall({ endpoint: endpoint.href, model: body.model, step: options.step, signal: options.signal, queueTimeoutMs: Math.min(limit.ms, (settings.modelCapacity?.queueTimeoutSeconds ?? 30) * 1000), onModelCall: options.onModelCall }, async call => {
    const deadline = modelDeadline(limit.ms, options.signal);
    try {
      const budget = await call.metadata(() => modelCapacity(endpoint.href, body.model, body.messages.map(message => message.content), { local, ollama: local, signal: deadline.signal, configuration: settings.modelCapacity, maxTokens: body.max_tokens }));
      call.telemetry.capacity = budget;
      const retry = options.retry || {};
      const result = await modelJson(new URL("chat/completions", endpoint), { method: "POST", headers, body: JSON.stringify({ ...body, max_tokens: budget.outputTokens }) }, deadline.signal, undefined, { ...retry, aroundAttempt: call.request, deps: { ...retry.deps, sleep: call.wait } });
      assertCompleteModelOutput("openai", result);
      return result;
    } catch (error) {
      if (error instanceof ModelCapacityError) call.telemetry.capacity = error.budget;
      throw explainModelFailure(error, deadline, { step: options.step, model: body.model, limit, settings });
    }
  });
}
