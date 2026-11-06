import { getDefaultRegistry } from "./registry";
import { ContextReviewEngine } from "./context-review";
import { ModelAccessError } from "../context-policy";
import { generateText, type TextGenerator } from "../text-model";
import type { Project, Settings } from "../types";
import type { ReviewEngine } from "./types";

export function selectReviewer(settings: Settings, project?: Project, generate: TextGenerator = generateText, localReview = false): ReviewEngine {
  const id = settings.engineRegistry?.review || "greptile";
  if (id !== "greptile") {
    if (["local-model", "automatecli-reviewer"].includes(id) && (project?.contextPolicy === "local-only" || project?.contextPolicy === "scoped" && !project.allowHostedReview)) {
      const endpoint = new URL(settings.modelReview?.baseUrl || "http://127.0.0.1:11434/v1");
      if (!["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)) throw new ModelAccessError("This project's review policy requires a loopback reviewer endpoint. Configure a local reviewer or explicitly permit hosted review.");
    }
    return getDefaultRegistry().getReview(id);
  }
  const mode = settings.reviewMode || (settings.memoryMode === undefined ? "greptile" : "selected-model");
  if (localReview || project?.contextPolicy === "local-only" || project?.contextPolicy === "scoped" && !project.allowHostedReview || mode !== "greptile") return new ContextReviewEngine(generate);
  return getDefaultRegistry().getReview(id);
}
