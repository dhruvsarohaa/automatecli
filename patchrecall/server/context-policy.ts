import type { CodingConnection, Project, Settings } from "./types";

/** A refusal by the project's model-access policy or by an unconfigured reviewer, as opposed to a failure while reviewing. */
export class ModelAccessError extends Error {}
export function loopbackModel(connection?: CodingConnection) {
  if (connection?.mode !== "local" || !["ollama", "compatible"].includes(connection.provider) || !connection.baseUrl) return false;
  try { const url = new URL(connection.baseUrl); return ["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.username && !url.password; } catch { return false; }
}
export function effectiveCodingConnection(settings: Settings): CodingConnection | undefined {
  if (settings.engineRegistry?.repair === "automatecli-fixer" && settings.codingBaseUrl) {
    const url = new URL(settings.codingBaseUrl);
    return { mode: ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? "local" : "api", provider: "compatible", baseUrl: settings.codingBaseUrl };
  }
  if (settings.codingConnection) return settings.codingConnection;
  if (!settings.codingBaseUrl) return undefined;
  const url = new URL(settings.codingBaseUrl);
  return { mode: ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? "local" : "api", provider: settings.model.startsWith("ollama") ? "ollama" : "compatible", baseUrl: settings.codingBaseUrl };
}
export function assertModelAccess(project: Project, settings: Settings) {
  const connection = effectiveCodingConnection(settings);
  if (project.contextPolicy === "local-only" && !loopbackModel(connection)) throw new ModelAccessError("This project is local-only. Choose a loopback local model in Connections, or explicitly allow scoped external access in Project context.");
  if (project.contextPolicy === "local-only" && settings.aiderArchitect && settings.editorModel && settings.editorModel !== settings.model) {
    const prefix = connection?.provider === "ollama" ? /^(?:ollama_chat|ollama)\// : /^openai\//;
    if (!prefix.test(settings.editorModel)) throw new ModelAccessError("A local-only project also requires a local editor model. Remote architect/editor routes are blocked.");
  }
  if (project.contextPolicy === "public" && project.visibility !== "public") throw new ModelAccessError("Public-source access requires verified public GitHub visibility. Use scoped access or local-only for this repository.");
  if (project.contextPolicy === "scoped" && !project.contextPaths?.length) throw new ModelAccessError("Choose the repository paths that external models may receive in Project context.");
  if (project.contextPolicy === "scoped" && settings.codingConnection?.mode === "account") throw new ModelAccessError("Account CLIs can inspect more than attached files. Scoped private work requires an API or local model; use local-only for company code that must remain on this machine.");
}
export function allowedContextFile(project: Project, file: string) {
  if (project.contextPolicy !== "scoped") return true;
  return (project.contextPaths || []).some(scope => file === scope || file.startsWith(scope.replace(/\/$/, "") + "/"));
}
export function graphAllowed(project: Project) { return project.contextPolicy === "public" && project.visibility === "public"; }
export function graphMemoryEnabled(settings: Settings) {
  const legacyGraph = settings.memoryMode === undefined && (settings.memoryPolicy !== undefined || Boolean(settings.memoryModel || settings.embeddingModel));
  return (settings.memoryMode === "hybrid" || legacyGraph) && settings.memoryPolicy !== "local_only";
}
export function graphRecallEnabled(settings: Settings) { return graphMemoryEnabled(settings) && (settings.graphRecall === true || settings.graphRecall === undefined && settings.memoryMode === undefined); }
