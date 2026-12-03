export type ProjectDraft = { task: string; securityPackage: string; followUpOf: string; taskKind: "change" | "ask" | "verify" };
export type ProjectDrafts = Record<string, ProjectDraft>;
export const emptyDraft: ProjectDraft = { task: "", securityPackage: "", followUpOf: "", taskKind: "change" };
export function updateProjectDraft(drafts: ProjectDrafts, projectId: string, patch: Partial<ProjectDraft>): ProjectDrafts {
  if (!projectId) return drafts;
  const next = { ...(drafts[projectId] ?? emptyDraft), ...patch };
  if (!next.task.trim() || next.taskKind !== "change") { next.securityPackage = ""; next.followUpOf = ""; }
  return { ...drafts, [projectId]: next };
}
export function retainProjectDrafts(drafts: ProjectDrafts, projectIds: string[]): ProjectDrafts {
  const ids = new Set(projectIds);
  return Object.keys(drafts).every(id => ids.has(id)) ? drafts : Object.fromEntries(Object.entries(drafts).filter(([id]) => ids.has(id)));
}
/** A delayed start response must not erase a newer edit or a different repository's draft. */
export function clearSubmittedDraft(drafts: ProjectDrafts, projectId: string, submitted: ProjectDraft): ProjectDrafts {
  if (drafts[projectId] !== submitted) return drafts;
  const next = { ...drafts }; delete next[projectId]; return next;
}
