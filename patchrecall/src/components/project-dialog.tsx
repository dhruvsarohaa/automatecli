import { useEffect, useState } from "react";
import { Check } from "@phosphor-icons/react";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import { ErrorMessage, Field } from "./workspace-shared";
import type { Project } from "../../server/types";

export function ProjectDialog({ open, onOpenChange, project, onSave }: { open: boolean; onOpenChange: (value: boolean) => void; project: Project; onSave: (value: unknown) => Promise<void> }) {
  const [name, setName] = useState(project.name); const [base, setBase] = useState(project.baseBranch);
  const [runtime, setRuntime] = useState<"host" | "container">(project.runtime?.mode || "host"); const [image, setImage] = useState(project.runtime?.image || "");
  const [checks, setChecks] = useState(JSON.stringify(project.checks, null, 2)); const [setup, setSetup] = useState(JSON.stringify(project.setup, null, 2));
  const [error, setError] = useState(""); const [pending, setPending] = useState(false);
  useEffect(() => { setName(project.name); setBase(project.baseBranch); setRuntime(project.runtime?.mode || "host"); setImage(project.runtime?.image || ""); setChecks(JSON.stringify(project.checks, null, 2)); setSetup(JSON.stringify(project.setup, null, 2)); setError(""); }, [project.id, open]);
  return <Modal open={open} onOpenChange={onOpenChange} title="Repository settings" description={project.path}><form onSubmit={async event => { event.preventDefault(); setError(""); setPending(true); try { await onSave({ name, baseBranch: base, setup: JSON.parse(setup), checks: JSON.parse(checks), runtime: { mode: runtime, image: runtime === "container" ? image.trim() : undefined } }); } catch (error) { setError((error as Error).message); } finally { setPending(false); } }}>
    <div className="form-grid"><Field label="Display name"><input value={name} onChange={event => setName(event.target.value)} required /></Field><Field label="Repository branch" hint="Each task captures committed HEAD and creates a fixed comparison branch automatically."><input value={base} readOnly /></Field></div>
    <div className="form-grid"><Field label="Validation runtime"><select value={runtime} onChange={event => setRuntime(event.target.value as "host" | "container")}><option value="host">Local toolchain</option><option value="container">Docker container</option></select></Field>{runtime === "container" && <Field label="Container image" hint="Commands must use executable paths available inside this image."><input value={image} onChange={event => setImage(event.target.value)} placeholder="image:version" required /></Field>}</div>
    <Field label="Validation commands" hint='JSON array, for example [{"command":"cargo","args":["test"]}]. Commands must exit; avoid watch mode.'><textarea className="code-input" rows={7} value={checks} onChange={event => setChecks(event.target.value)} spellCheck={false} /></Field>
    <Field label="Worktree setup commands" hint="Detected dependency installation runs automatically before coding. Use {worktree} for the run directory. Saving preserves these commands until you choose Detect setup again."><textarea className="code-input" rows={4} value={setup} onChange={event => setSetup(event.target.value)} spellCheck={false} /></Field>
    {error && <ErrorMessage message={error} />}<div className="modal-actions"><Button variant="secondary" type="button" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={pending}>{pending ? "Saving…" : "Save settings"}<Check size={16} weight="regular" /></Button></div>
  </form></Modal>;
}
