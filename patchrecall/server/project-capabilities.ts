import type { Capability, Project, ProjectCapabilities, ProjectSource, Settings } from "./types";
import { graphAllowed, graphRecallEnabled } from "./context-policy";

// Pure presentation logic: never probes models or assumes a successful repair.
export function projectSource(project: Project): ProjectSource {
  return project.source || {
    kind: project.sourceUrl ? "remote_git" : "local_git",
    location: project.sourceUrl || project.path,
    ownership: project.managed ? "unknown" : "user",
    ...(project.sourceUrl?.startsWith("https://github.com/") ? { provider: "github" as const } : {}),
  };
}

export function projectCapabilities(project: Project, settings: Settings): ProjectCapabilities {
  const report = project.readiness;
  const checked = (ids: string[], detail: string, action: Capability["action"], successDetail: string): Capability => {
    const items = report?.items.filter(item => ids.includes(item.id)) || [];
    const blocker = items.find(item => item.status === "action_required");
    if (blocker) return { status: "needs_action", detail: blocker.detail, action };
    // Warnings describe actual untested entitlement/provider requests; never call them verified.
    if (items.length !== ids.length || items.some(item => item.status === "not_checked" || item.status === "warning")) {
      return { status: "not_checked", detail: items.find(item => item.status === "warning")?.detail || detail, action: "check" };
    }
    return { status: "ready", detail: successDetail };
  };
  const review: Capability = settings.engineRegistry?.review === "none"
    ? { status: "unavailable", detail: "Review is explicitly skipped. Checked candidates remain unreviewed and cannot produce approved conventions.", action: "engines" }
    : checked(["greptile"], "Review access has not been checked. Configure the reviewer or check its access before a repair.", "engines", "Reviewer access preflight succeeded. Each candidate still requires its own review.");
  const graphRecall = graphRecallEnabled(settings) && graphAllowed(project);
  const memory: Capability = graphRecall
    ? checked(["memory", "models"], "Graph recall has not been checked. Repository context and run outcomes also remain in persistent local memory.", "engines", "Graph and configured memory model access checks succeeded. Retrieved facts keep their source and validity details.")
    : checked(["memory"], "Persistent local memory has not been checked for this project. Graph services are not required for local recall.", "check", "Persistent local memory is available. Repository context, outcomes and accepted conventions keep their source and verification details.");
  const codingConfigured = settings.codingConnection?.mode === "account" || Boolean(settings.model.trim());
  let repair: Capability = !project.checks.length
    ? { status: "needs_action", detail: "No validation commands are configured. Inspect the project or add a check before repairing.", action: "settings" }
    : !codingConfigured
      ? { status: "needs_action", detail: "Choose a coding model in Connections before starting a repair.", action: "engines" }
      : checked(["repository", "toolchain", "validation", "aider"], "Run a preflight to verify coding access and the configured toolchain. Configured checks have not been run.", "check", "Coding prerequisites checked. The repair still needs validation and review under the selected policy.");
  if (project.checks.length && codingConfigured && report?.scope === "repair" && report.ready) repair = {
    status: "ready", detail: "Preflight requirements are satisfied under the selected policy. Actual check and review outcomes are recorded during the run.",
  };
  if (repair.status === "ready" && report?.scope !== "repair") repair = { status: "not_checked", detail: "Run a preflight before coding.", action: "check" };
  if (repair.status === "ready" && !report?.ready && settings.reviewPolicy !== "best_effort" && settings.engineRegistry?.review !== "none" && review.status !== "ready") repair = {
    status: review.status === "needs_action" ? "needs_action" : "not_checked",
    detail: "Required review access needs attention. Inspect the project now or configure the reviewer.", action: "engines",
  };
  if (repair.status === "ready" && !report?.ready && graphRecall && (settings.memoryPolicy || "required") === "required" && memory.status !== "ready") repair = {
    status: memory.status === "needs_action" ? "needs_action" : "not_checked",
    detail: "Graph memory access needs attention under the current recall policy. Source inspection remains available.", action: "engines",
  };
  return {
    inspection: report?.inspection?.ready === false
      ? { status: "needs_action", detail: "The source is unavailable. Reconnect the project or restore its directory.", action: "check" }
      : report?.inspection?.ready
        ? { status: "ready", detail: "Source inspection is available without hosted review or graph memory." }
        : { status: "not_checked", detail: "Inspect the source to confirm its current availability.", action: "check" },
    repair,
    review,
    memory,
    publication: { status: "unavailable", detail: "Publishing pull or merge requests is not available. After a repair, you can download the candidate patch." },
  };
}

export function presentProject(project: Project, settings: Settings): Project {
  return { ...project, source: projectSource(project), capabilities: projectCapabilities(project, settings) };
}
