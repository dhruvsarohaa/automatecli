import { z } from "zod";
import { generateText, jsonResponse, type TextGenerator } from "../text-model";
import type { ReviewEngine } from "./types";
import type { Project, ReadinessItem, Settings } from "../types";
import { providerlessModelName, codingModelIsLocal, probeCodingModel } from "../model-probe";
import { allowedContextFile, assertModelAccess } from "../context-policy";
const findings = z.array(z.object({ file: z.string(), line: z.number().int().positive().optional(), severity: z.string().max(50), body: z.string().min(1).max(6000) })).max(40);
export class ContextReviewEngine implements ReviewEngine {
  readonly id = "context-review";
  readonly name = "Review with the selected context policy";
  constructor(private generate: TextGenerator = generateText) {}
  /** This reviewer asks the coding model, so it is ready exactly when the coding model answers. Only a local model is asked here: that costs nothing. */
  async checkReadiness(_project: Project, settings: Settings, signal?: AbortSignal, options: { probeModel?: boolean; probeLocal?: boolean } = {}): Promise<ReadinessItem> {
    const model = providerlessModelName(settings.model.trim());
    const name = model ? `Review by ${model}` : this.name;
    if (!model) return { id: "greptile", name, status: "action_required", detail: "Choose a coding model in Connections; this reviewer uses it.", action: "Configure engines" };
    // A hosted coding model is never asked from here: that would cost money, and the coding check already covers the same model.
    if (!(codingModelIsLocal(settings) && (options.probeModel || options.probeLocal))) return { id: "greptile", name, status: "warning", detail: `Review uses the coding model (${model}). It was not asked anything here, so whether it answers a review is not known until a run needs it.`, action: "Check readiness" };
    const probe = await probeCodingModel(settings, { signal, generate: this.generate });
    return probe.ok
      ? { id: "greptile", name, status: "ready", detail: `Review uses the coding model. ${probe.detail}` }
      : { id: "greptile", name, status: "action_required", detail: probe.detail, action: "Configure engines" };
  }
  async review(run: Parameters<ReviewEngine["review"]>[0], project: Parameters<ReviewEngine["review"]>[1], options: Parameters<ReviewEngine["review"]>[2] = {}) {
    assertModelAccess(project, run.settings);
    if (run.changedFiles.some(file => !allowedContextFile(project, file))) throw new Error("Candidate changed a file outside the allowed context paths. Review is blocked.");
    if (run.diff.length > 60000) throw new Error("Split this candidate: it exceeds the complete review budget.");
    const text = await this.generate(run.settings, `Review this candidate diff for actionable bugs, regressions and missing validation. Return JSON only: {"findings":[{"file":"existing changed relative path","line":1,"severity":"high or medium or low","body":"concrete defect and evidence"}]}. Report defects only; successful behavior and informational observations belong outside findings. If no defects are found, return {"findings":[]} exactly. This means no findings in this bounded review, not guaranteed correctness. Use no tools.\nTask: ${run.task}\nConfigured results: ${JSON.stringify(run.checks.map(check => ({ command: check.command.command, code: check.code, error: Boolean(check.error) })))}\nChanged paths: ${JSON.stringify(run.changedFiles)}\nDiff:\n${run.diff.slice(0, 60000)}` + `
Phase acceptance criteria (check the diff against these too): ${JSON.stringify(run.implementationPhases?.map(phase => ({ id: phase.id, title: phase.title, criteria: phase.acceptanceCriteria })) || [])}`, options.signal, { step: "Review", onModelCall: options.onModelCall, onRetry: options.onRetry });
    const result = findings.parse(jsonResponse(text).findings);
    if (result.some(finding => !run.changedFiles.includes(finding.file))) throw new Error("Review cited a file outside the candidate.");
    return { findings: result.map((finding, index) => ({ ...finding, id: `context-review-${index}` })), raw: { findings: result }, reviewedSha: run.candidateSha };
  }
}
