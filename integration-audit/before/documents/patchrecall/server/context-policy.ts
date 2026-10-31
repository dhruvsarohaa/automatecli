import type { CodingConnection, Project, Settings } from "./types";

export function loopbackModel(connection?: CodingConnection) {
  if (connection?.mode !== "local" || !["ollama", "compatible"].includes(connection.provider) || !connection.baseUrl) return false;
  try { const url = new URL(connection.baseUrl); return ["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.username && !url.password; } catch { return false; }
}
export function assertModelAccess(project: Project, settings: Settings) {
  if (project.contextPolicy === "local-only" && !loopbackModel(settings.codingConnection)) throw new Error("This project is local-only. Choose a loopback local model in Engines, or explicitly allow scoped external access in Project context.");
  if (project.contextPolicy === "local-only" && settings.aiderArchitect && settings.editorModel && settings.editorModel !== settings.model) {
    const prefix = settings.codingConnection?.provider === "ollama" ? /^(?:ollama_chat|ollama)\// : /^openai\//;
    if (!prefix.test(settings.editorModel)) throw new Error("A local-only project also requires a local editor model. Remote architect/editor routes are blocked.");
  }
  if (project.contextPolicy === "public" && project.visibility !== "public") throw new Error("Public-source access requires verified public GitHub visibility. Use scoped access or local-only for this repository.");
  if (project.contextPolicy === "scoped" && !project.contextPaths?.length) throw new Error("Choose the repository paths that external models may receive in Project context.");
  if (project.contextPolicy === "scoped" && settings.codingConnection?.mode === "account") throw new Error("Account CLIs can inspect more than attached files. Scoped private work requires an API or local model; use local-only for company code that must remain on this machine.");
}
export function allowedContextFile(project: Project, file: string) {
  if (project.contextPolicy !== "scoped") return true;
  return (project.contextPaths || []).some(scope => file === scope || file.startsWith(scope.replace(/\/$/, "") + "/"));
}
export function graphAllowed(project: Project) { return project.contextPolicy === "public" && project.visibility === "public"; }
