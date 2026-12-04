"use client";

import { Button } from "@/components/ui/button";
import type { WorkspaceMembership } from "../../server/persistence/postgres/types";

type Role = WorkspaceMembership["role"];

/** First-run guidance for a workspace with no project. It states only what the console knows (the role, and that no project
 * exists) and marks no step done, because the console cannot see a runner's state unless the user is an owner. */
export function FirstRunGuide({ role, creating, onCreateProject }: { role: Role; creating: boolean; onCreateProject: () => void }) {
  const writer = role !== "viewer";
  return <section className="hc-first-run" aria-labelledby="hc-first-run-title">
    <h2 id="hc-first-run-title">Set up this workspace</h2>
    <ol>
      <li>
        <strong>Create a project</strong>
        {writer
          ? <><p>A project groups the runs for one repository.</p>{!creating && <Button size="small" onClick={onCreateProject}>Create the first project</Button>}</>
          : <p>A workspace member or owner needs to create one. You have read-only access.</p>}
      </li>
      <li>
        <strong>Pair a runner device</strong>
        <p>{role === "owner" ? "Use Pair a device under Runner devices. Task text, checkout paths and credentials stay on the device." : "Runners are paired by a workspace owner. Ask an owner to pair one."}</p>
      </li>
      <li>
        <strong>Stage a repair on the device</strong>
        <p>The run appears here once the runner reports it. You review the runner configuration before anything is queued, and nothing is published without your approval.</p>
      </li>
    </ol>
  </section>;
}

/** Shown to a viewer so missing buttons read as a role, not as a fault. */
export function ReadOnlyNotice() {
  return <p className="hc-hint hc-readonly">You have read-only access to this workspace. You can view projects, runs and publication activity, and download exports. Ask a workspace owner if you need a different role.</p>;
}
