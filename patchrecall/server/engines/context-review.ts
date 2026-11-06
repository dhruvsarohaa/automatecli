import { z } from "zod";
import { generateText, jsonResponse, type TextGenerator } from "../text-model";
import type { ReviewEngine } from "./types";
import { allowedContextFile, assertModelAccess } from "../context-policy";
const findings = z.array(z.object({ file: z.string(), line: z.number().int().positive().optional(), severity: z.string().max(50), body: z.string().min(1).max(6000) })).max(40);
export class ContextReviewEngine implements ReviewEngine {
  readonly id = "context-review";
  readonly name = "Review with the selected context policy";
  constructor(private generate: TextGenerator = generateText) {}
  async review(run: Parameters<ReviewEngine["review"]>[0], project: Parameters<ReviewEngine["review"]>[1], options: Parameters<ReviewEngine["review"]>[2] = {}) {
    assertModelAccess(project, run.settings);
    if (run.changedFiles.some(file => !allowedContextFile(project, file))) throw new Error("Candidate changed a file outside the allowed context paths. Review is blocked.");
    if (run.diff.length > 60000) throw new Error("Split this candidate: it exceeds the complete review budget.");
    const text = await this.generate(run.settings, `Review this candidate diff for concrete bugs, regressions and missing validation. Return JSON only: {"findings":[{"file":"existing changed relative path","line":1,"severity":"...","body":"concrete issue"}]}. An empty array means no findings in this bounded review, not guaranteed correctness. Use no tools.\nTask: ${run.task}\nConfigured results: ${JSON.stringify(run.checks.map(check => ({ command: check.command.command, code: check.code, error: Boolean(check.error) })))}\nChanged paths: ${JSON.stringify(run.changedFiles)}\nDiff:\n${run.diff.slice(0, 60000)}` + `
Phase acceptance criteria (check the diff against these too): ${JSON.stringify(run.implementationPhases?.map(phase => ({ id: phase.id, title: phase.title, criteria: phase.acceptanceCriteria })) || [])}`, options.signal, { step: "Review" });
    const result = findings.parse(jsonResponse(text).findings);
    if (result.some(finding => !run.changedFiles.includes(finding.file))) throw new Error("Review cited a file outside the candidate.");
    return { findings: result.map((finding, index) => ({ ...finding, id: `context-review-${index}` })), raw: { findings: result }, reviewedSha: run.candidateSha };
  }
}
