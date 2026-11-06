"use client";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowClockwise, CheckCircle } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { resource, LoadState, useResource } from "./project-insights";
import type { Project } from "../../server/types";
import type { Analysis } from "../../server/project-intelligence";
import { RepositoryStudio } from "./repository-studio";

export function RepositoryIntelligence({ project }: { project: Project }) {
  const [analysis, setAnalysis] = useState<Analysis>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await resource<{ analysis?: Analysis }>(`projects/${project.id}/analysis`, controller.signal);
        if (controller.signal.aborted) return;
        setAnalysis(result.analysis); setError("");
        timer = setTimeout(load, ["queued", "running"].includes(result.analysis?.status || "") || result.analysis?.exploration?.status === "exploring" ? 2500 : 10000);
      } catch (error) { if (!controller.signal.aborted) setError((error as Error).message); }
    }
    void load(); return () => { controller.abort(); clearTimeout(timer); };
  }, [project.id, revision]);
  return <RepositoryStudio project={project} analysis={analysis} error={error} onRefresh={async () => { try { await resource(`projects/${project.id}/analysis`, undefined, {}); setRevision(value => value + 1); } catch (error) { setError((error as Error).message); } }} />;
}

type ContextResult = { context?: { goal: string; preferences: string; sharePreferences: number }; policy: "local-only" | "scoped" | "public"; paths: string[]; visibility: string; allowHostedReview: boolean; smartContext: boolean };
export function ProjectContext({ project }: { project: Project }) {
  const { data, error, loading } = useResource<ContextResult>(`projects/${project.id}/context`);
  return <div className="insight-content"><LoadState error={error} loading={loading} />{data && <ContextForm key={project.id} project={project} initial={data} />}</div>;
}
function ContextForm({ project, initial }: { project: Project; initial: ContextResult }) {
  const [goal, setGoal] = useState(initial.context?.goal || "");
  const [preferences, setPreferences] = useState(initial.context?.preferences || "");
  const [share, setShare] = useState(Boolean(initial.context?.sharePreferences));
  const [policy, setPolicy] = useState(initial.policy);
  const [paths, setPaths] = useState(initial.paths.join("\n"));
  const [hosted, setHosted] = useState(initial.allowHostedReview);
  const [planning, setPlanning] = useState(initial.smartContext);
  const [status, setStatus] = useState(""); const [pending, setPending] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault(); setPending(true); setStatus("");
    try { await resource(`projects/${project.id}/context`, undefined, { goal, preferences, sharePreferences: share, policy, paths: paths.split(/\r?\n/).map(line => line.trim()).filter(Boolean), allowHostedReview: hosted, smartContext: planning }); setStatus("Context and permissions saved locally."); } catch (error) { setStatus((error as Error).message); } finally { setPending(false); }
  }
  return <form onSubmit={save} className="project-context-form"><h2>Project context & privacy</h2><p className="insight-caption">Keep the project’s intent and working preferences locally. Nothing here infers a personality, sensitive traits or behaviour from your activity.</p><label className="field"><span>What are we building?</span><textarea rows={3} value={goal} maxLength={6000} onChange={event => setGoal(event.target.value)} placeholder="Product goal, current milestone and important constraints" /></label><label className="field"><span>How should the assistant work with you?</span><textarea rows={3} value={preferences} maxLength={6000} onChange={event => setPreferences(event.target.value)} placeholder="For example: explain tradeoffs briefly; preserve public APIs; propose small changes" /></label><label className="context-check"><input type="checkbox" checked={share} onChange={event => setShare(event.target.checked)} /><span>Include this goal and these preferences in external task prompts. Otherwise they stay local and are available only to local models.</span></label><label className="field"><span>Source disclosure policy</span><select value={policy} onChange={event => setPolicy(event.target.value as typeof policy)}><option value="local-only">Local-only · loopback model required</option><option value="scoped">Scoped external access · approved paths only</option><option value="public" disabled={initial.visibility !== "public"}>Public repository · external models allowed</option></select></label><p className="insight-caption">GitHub visibility: {initial.visibility}. Local-only blocks hosted coding, hosted review and graph synchronization. Scoped work uses a text-only patch adapter; account CLIs cannot be constrained to attached files and are blocked in this mode.</p>{policy === "scoped" && <label className="field"><span>Approved repository paths · one file or directory per line</span><textarea rows={4} value={paths} onChange={event => setPaths(event.target.value)} placeholder={"src/feature\ntests/feature.test.ts"} /><small>Existing files outside this scope are neither attached nor replaceable by the scoped adapter.</small></label>}{policy === "scoped" && <label className="context-check"><input type="checkbox" checked={hosted} onChange={event => setHosted(event.target.checked)} /><span>Separately allow Greptile hosted review. Its repository access can include the full repository, beyond the selected task paths.</span></label>}<label className="context-check"><input type="checkbox" checked={planning} onChange={event => setPlanning(event.target.checked)} /><span>Generate implementation phases before coding, using the local context packet and test ledger.</span></label><p className="insight-caption">Splitting work across models limits each prompt; it is not a privacy guarantee. Local-only means this app sends code only to a loopback model endpoint. You must trust that local server and its configuration.</p><div className="context-save"><p role="status">{status}</p><Button disabled={pending}>{pending ? "Saving…" : "Save context"}<CheckCircle size={16} weight="regular" /></Button></div></form>;
}
