"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowClockwise, ArrowRight, ArrowUpRight, Brain, CheckCircle, Code, Copy, Cpu, Key, ListChecks, Monitor, TerminalWindow, WarningCircle } from "@phosphor-icons/react";
import { ExecutionSettings, reviewerName, reviewSelection } from "./execution-profile";
import { LearningInbox } from "./learning-inbox";
import { effectiveCodingConnection } from "../../server/context-policy";
import { canonicalEndpoint, endpointKindFor, ollamaBase } from "../../server/endpoint-forms";
import { Button } from "./ui/button";
import { cn } from "@/lib/utils";
import { connectionsRoute, timeoutSetting } from "../../server/ui-routes";
import type { CodingConnection, EngineStatus, Settings } from "../../server/types";
import type { EngineAttribution } from "../../server/engines/types";
import { SUPPORT_LABELS, type EngineRole, type SupportLevel } from "../../server/engines/support-levels";

type Credential = { name: string; present: boolean; source: string };
type ConnectionResult = { ready: boolean; detail: string; endpoint?: string; models?: string[]; executable?: { command: string; args: string[] } };
type Props = { settings: Settings; engines: EngineStatus[]; checking: boolean; onCheck: () => void; onSave: (settings: Settings) => Promise<void>; onError: (message: string) => void; onRun?: (id: string) => void };
const providers = [ ["openai", "OpenAI"], ["anthropic", "Anthropic"], ["gemini", "Google Gemini"], ["openrouter", "OpenRouter"], ["compatible", "OpenAI-compatible API"] ] as const;
const keyNames = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", gemini: "GOOGLE_API_KEY", openrouter: "OPENROUTER_API_KEY", compatible: "OPENAI_API_KEY", ollama: "" };
const tools = [ { id: "codex", name: "Codex CLI", description: "Use your ChatGPT sign-in", command: "codex login", url: "https://developers.openai.com/codex/cli/" }, { id: "claude", name: "Claude Code", description: "Use your Claude sign-in", command: "claude auth login", url: "https://code.claude.com/docs/en/overview" }, { id: "antigravity", name: "Antigravity", description: "Use your Google sign-in", command: "agy", url: "https://antigravity.google/docs/getting-started?tab=cli" } ] as const;

async function request<T>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/${route}`, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The connection request failed.");
  return data;
}
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) { return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
function inferConnection(settings: Settings): CodingConnection {
  const configured = effectiveCodingConnection(settings);
  if (configured) return configured;
  const prefix = settings.model.split("/")[0];
  if (prefix.startsWith("ollama")) return { mode: "local", provider: "ollama", baseUrl: "http://127.0.0.1:11434" };
  return { mode: "api", provider: providers.some(([id]) => id === prefix) ? prefix as CodingConnection["provider"] : "openai" };
}

function CredentialInput({ name, label, credentials, onSaved, onError }: { name: string; label: string; credentials: Credential[]; onSaved: (keys: Credential[]) => void; onError: (message: string) => void }) {
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => { setValue(""); setMessage(""); }, [name]);
  const current = credentials.find(key => key.name === name);
  async function save(next: string) {
    setPending(true); setMessage("");
    try { const result = await request<{ keys: Credential[] }>("credentials", { name, value: next }); onSaved(result.keys); setValue(""); setMessage(next ? "Saved on this machine" : "Local value removed"); }
    catch (error) { onError((error as Error).message); }
    finally { setPending(false); }
  }
  return <div className="credential-field">
    <Field label={label} hint={message || (current?.present ? current.source === "environment" ? "Configured in your server environment" : "Saved locally · value stays private" : "Not configured")}>
      <div className="credential-input"><Key size={16} weight="regular" /><input aria-label={label} type="password" autoComplete="new-password" value={value} placeholder={current?.present ? "Enter a replacement value" : `Enter ${label.toLowerCase()}`} onChange={event => { setValue(event.target.value); setMessage(""); }} disabled={pending} /><Button type="button" size="small" variant="secondary" aria-label={`Save ${label}`} disabled={!value.trim() || pending} onClick={() => void save(value.trim())}>{pending ? "Saving…" : "Save"}</Button></div>
    </Field>
    {current?.source === "local" && <button className="text-link credential-remove" type="button" aria-label={`Remove saved ${label}`} disabled={pending} onClick={() => void save("")}>Remove saved value</button>}
  </div>;
}

/** The health check reports one row per role, keyed by the role's historical engine id; name the role, not the id. */
const CHECK_LABELS: Record<string, string> = { git: "Git", aider: "Coding", greptile: "Review", graphiti: "Memory" };
/** "Ready" means the essential thing was tried and worked. "Not checked" means the tool is there but nothing was asked of the model. */
const CHECK_STATES: Record<EngineStatus["state"], string> = { ready: "Ready", not_checked: "Not checked", not_ready: "Not ready" };

export function EngineSettings({ settings, engines, checking, onCheck, onSave, onError, onRun }: Props) {
  useEffect(() => {
    if (window.location.hash !== `#${timeoutSetting.id}`) return;
    const field = document.getElementById(timeoutSetting.id);
    const disclosure = field?.closest("details");
    if (disclosure) disclosure.open = true;
    field?.focus();
    field?.scrollIntoView({ block: "center" });
  }, []);
  const [form, setForm] = useState<Settings>({ ...settings, codingConnection: inferConnection(settings) });
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [attribution, setAttribution] = useState<{ attributions: EngineAttribution[]; support?: Record<EngineRole, Record<string, SupportLevel>>; notices: { name: string; license: string; authors: string; url: string; note: string }[] } | null>(null);
  const [saving, setSaving] = useState(false);
  // "changed" is true from the first edit until a save succeeds, so the save bar only follows the page while there is something to save.
  const [saved, setSavedState] = useState(false), [changed, setChanged] = useState(false);
  const setSaved = (value: boolean) => { setSavedState(value); setChanged(!value); };
  const [connectionPending, setConnectionPending] = useState(false);
  const [result, setResult] = useState<ConnectionResult | null>(null);
  const [commands, setCommands] = useState(JSON.stringify({ aider: settings.aider, greptile: settings.greptile, python: settings.python }, null, 2));
  const [accountArgs, setAccountArgs] = useState(JSON.stringify(settings.codingConnection?.executable?.args || []));
  const connection = form.codingConnection!;
  // How much we stand behind an engine, from the server's one table. Empty until it has loaded, so nothing is guessed.
  const level = (role: EngineRole, id: string) => attribution?.support?.[role]?.[id] ? SUPPORT_LABELS[attribution.support[role][id]] : "";
  const withLevel = (text: string, role: EngineRole, id: string) => level(role, id) ? `${text} · ${level(role, id)}` : text;
  const repairId = form.engineRegistry?.repair === "automatecli-fixer" ? "automatecli-fixer" : connection.mode === "account" ? "account-cli" : "aider";
  // The level follows the reviewer that actually runs: with Greptile saved but review routed to the coding model, that is the model reviewer.
  const reviewId = reviewSelection(form);
  const accountExecutables = { ...settings.accountExecutables, ...form.accountExecutables };
  const account = tools.find(tool => tool.id === connection.tool) || tools[0];
  useEffect(() => {
    const controller = new AbortController();
    void request<{ keys: Credential[] }>("credentials").then(data => { if (!controller.signal.aborted) setCredentials(data.keys); }).catch(error => { if (!controller.signal.aborted) onError(error.message); });
    void request<typeof attribution>("engines").then(data => { if (!controller.signal.aborted) setAttribution(data); }).catch(error => { if (!controller.signal.aborted) onError(error.message); });
    return () => controller.abort();
  }, [onError]);
  function update<K extends keyof Settings>(key: K, value: Settings[K]) { setForm(current => ({ ...current, [key]: value })); setSaved(false); }
  function updateConnection(values: Partial<CodingConnection>) { update("codingConnection", { ...connection, ...values }); setResult(null); }
  /** Shows the endpoint in the form it is saved in (Ollama: server root; OpenAI-compatible: with /v1), so what is on screen is what runs use. */
  function tidyConnectionEndpoint() {
    const kind = endpointKindFor(connection.provider);
    const next = kind ? canonicalEndpoint(kind, connection.baseUrl) : "";
    if (kind && next && next !== connection.baseUrl) updateConnection({ baseUrl: next });
  }
  function mode(mode: CodingConnection["mode"]) {
    update("codingConnection", mode === "local" ? { mode, provider: "ollama", baseUrl: "http://127.0.0.1:11434" } : mode === "account" ? { mode, provider: "openai", tool: "codex", executable: accountExecutables.codex } : { mode, provider: "openai" });
    if (mode === "account" || form.engineRegistry?.repair === "account-cli") update("engineRegistry", { ...form.engineRegistry, repair: mode === "account" ? "account-cli" : "aider" });
    update("model", ""); setResult(null); setAccountArgs(JSON.stringify(mode === "account" ? accountExecutables.codex?.args || [] : []));
  }
  function selectAccount(tool: NonNullable<CodingConnection["tool"]>) {
    try {
      const current = currentConnection();
      const configured = { ...accountExecutables, ...(current.executable ? { [connection.tool || "codex"]: current.executable } : {}) };
      setForm(value => ({ ...value, accountExecutables: configured, engineRegistry: { ...value.engineRegistry, repair: "account-cli" }, codingConnection: { mode: "account", provider: "openai", tool, executable: configured[tool] }, model: "" }));
      setAccountArgs(JSON.stringify(configured[tool]?.args || [])); setSaved(false); setResult(null);
    } catch (error) { onError((error as Error).message); }
  }
  const credentialProps = { credentials, onSaved: setCredentials, onError };
  function currentConnection(): CodingConnection {
    if (connection.mode !== "account") return connection;
    let args: unknown;
    try { args = JSON.parse(accountArgs); } catch { throw new Error("CLI prefix arguments must be a JSON array of strings."); }
    if (!Array.isArray(args) || !args.every(value => typeof value === "string")) throw new Error("CLI prefix arguments must be a JSON array of strings.");
    return { ...connection, executable: connection.executable || args.length ? { command: connection.executable?.command || (account.id === "antigravity" ? "agy" : account.id), args } : undefined };
  }
  async function checkConnection() {
    setConnectionPending(true); setResult(null);
    try {
      const checked = currentConnection();
      const result = await request<ConnectionResult>("connections/check", checked);
      if (checked.mode === "account" && result.ready && result.executable) {
        const executable = result.executable;
        setForm(value => ({ ...value, codingConnection: { ...checked, executable }, accountExecutables: { ...value.accountExecutables, [checked.tool || "codex"]: executable } }));
        setAccountArgs(JSON.stringify(executable.args)); setSaved(false);
      }
      if (checked.mode === "local" && result.endpoint && result.endpoint !== checked.baseUrl) { const endpoint = result.endpoint; setForm(value => ({ ...value, codingConnection: { ...checked, baseUrl: endpoint } })); setSaved(false); }
      setResult(result);
    }
    catch (error) { setResult({ ready: false, detail: (error as Error).message }); }
    finally { setConnectionPending(false); }
  }

  return <div className="connections-page">
    <div className="page-title"><div><h1>{connectionsRoute.label}</h1><p>Choose the tools used for coding, review and memory</p></div><Button variant="secondary" size="small" onClick={onCheck} disabled={checking}><ArrowClockwise size={16} className={checking ? "rotating" : ""} weight="regular" />{checking ? "Checking…" : "Check all engines"}</Button></div>
    <div className="engine-check-results" aria-live="polite">
      {engines.length > 0 && <section className="engine-status-list" aria-label="Engine check results">
        {engines.map(engine => <div className="engine-status-row" key={engine.id}>
          <span className="engine-symbol">{engine.state === "ready" ? <CheckCircle size={18} weight="regular" /> : <WarningCircle size={18} weight="regular" />}</span>
          <div><strong>{CHECK_LABELS[engine.id] || engine.name}</strong><span>{CHECK_STATES[engine.state]} · {engine.name}</span></div>
          <p>{engine.detail}</p>
        </div>)}
      </section>}
    </div>
    <form className="connections-form" onSubmit={async event => {
      event.preventDefault(); setSaving(true); setSaved(false);
      try { const parsed = JSON.parse(commands); await onSave({ ...form, accountExecutables, codingConnection: currentConnection(), aider: parsed.aider, greptile: parsed.greptile, python: parsed.python }); setSaved(true); }
      catch (error) { onError((error as Error).message); }
      finally { setSaving(false); }
    }}>
      <section className="coding-connection">
        <div className="connection-heading"><div className="connection-heading-icon"><Code size={18} weight="regular" /></div><div><h2>Coding intelligence</h2><p>Choose how your coding tasks get done.</p></div><span className="connection-role">{withLevel("Edit & repair", "repair", repairId)}</span></div>
        <div className="connection-tabs" role="group" aria-label="Coding connection type">{[ ["api", Key, "API key"], ["local", Monitor, "Local model"], ["account", TerminalWindow, "Consumer account"] ].map(([id, Icon, label]) => { const Symbol = Icon as typeof Key; return <button type="button" disabled={connectionPending} key={String(id)} aria-pressed={connection.mode === id} className={cn("connection-tab", connection.mode === id && "selected")} onClick={() => mode(id as CodingConnection["mode"])}><Symbol size={18} weight="regular" />{String(label)}</button>; })}</div>
        <div className="connection-body" key={connection.mode}>
          {connection.mode === "api" && <>
            <div className="form-grid"><Field label="Provider"><select value={connection.provider} onChange={event => { updateConnection({ provider: event.target.value as CodingConnection["provider"], baseUrl: "" }); update("model", ""); }}>{providers.map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select></Field><Field label="Coding model" hint="Use a model ID available to your provider account."><input required value={form.model} onChange={event => update("model", event.target.value)} placeholder="Enter model ID" /></Field></div>
            {connection.provider === "compatible" && <Field label="API endpoint" hint="The provider’s OpenAI-compatible address, usually ending in /v1."><input type="url" required value={connection.baseUrl || ""} onChange={event => updateConnection({ baseUrl: event.target.value })} onBlur={tidyConnectionEndpoint} placeholder="https://your-provider.example/v1" /></Field>}
            <CredentialInput key={keyNames[connection.provider]} name={keyNames[connection.provider]} label="Provider API key" {...credentialProps} />
            <p className="connection-caption">Keys are saved locally, separately from your run history. Existing environment credentials also work.</p>
          </>}
          {connection.mode === "local" && <>
            <div className="form-grid"><Field label="Local server"><select value={connection.provider} onChange={event => { const provider = event.target.value as CodingConnection["provider"]; updateConnection({ provider, baseUrl: provider === "ollama" ? "http://127.0.0.1:11434" : "http://127.0.0.1:1234/v1" }); update("model", ""); }}><option value="ollama">Ollama</option><option value="compatible">LM Studio / OpenAI-compatible</option></select></Field><Field label="Server endpoint" hint={connection.provider === "ollama" ? "Ollama’s own address. Pasting it with /v1 also works." : "The server’s OpenAI-compatible address. /v1 is added if you leave it off."}><input type="url" required value={connection.baseUrl || ""} onChange={event => updateConnection({ baseUrl: event.target.value })} onBlur={tidyConnectionEndpoint} placeholder={connection.provider === "ollama" ? "http://127.0.0.1:11434" : "http://127.0.0.1:1234/v1"} /></Field></div>
            <Field label="Local coding model" hint="Discover models from your running server, or enter the exact model name."><input required list="local-coding-models" value={form.model.replace(/^(ollama_chat|ollama|openai)\//, "")} onChange={event => update("model", event.target.value)} placeholder="Choose a loaded model" /><datalist id="local-coding-models">{result?.models?.map(model => <option key={model} value={model} />)}</datalist></Field>
            <p className="connection-caption">Coding requests go to this server. Review and project memory are configured separately below.</p>
          </>}
          {connection.mode === "account" && <>
            <fieldset className="account-options"><legend className="sr-only">Choose a signed-in coding tool</legend>{tools.map(tool => <label key={tool.id} className={cn("account-option", account.id === tool.id && "selected")}><input type="radio" name="account-tool" value={tool.id} checked={account.id === tool.id} disabled={connectionPending} onChange={() => selectAccount(tool.id)} /><span><strong>{tool.name}</strong><small>{accountExecutables[tool.id] ? "CLI configured · uses your local sign-in" : tool.description}</small></span><TerminalWindow size={18} weight="regular" /></label>)}</fieldset>
            <div className="account-instructions"><div><strong>Sign in once in your terminal</strong><p>Then use the CLI session here. Your account’s access and usage limits apply.</p></div><div className="copy-command"><code>{account.command}</code><button type="button" className="icon-button" aria-label="Copy sign-in command" onClick={async event => { const button = event.currentTarget; try { await navigator.clipboard.writeText(account.command); button.setAttribute("aria-label", "Sign-in command copied"); } catch { onError("Copy unavailable. Select and copy the sign-in command."); } }}><Copy size={16} weight="regular" /></button></div><a className="text-link" href={account.url} target="_blank" rel="noreferrer">Setup guide<ArrowUpRight size={16} weight="regular" /></a></div>
            <details className="account-advanced"><summary>Model & executable options</summary><div className="form-grid"><Field label="Account model (optional)" hint="Leave empty to use the tool’s default."><input value={form.model} onChange={event => update("model", event.target.value)} placeholder="Tool default" /></Field><Field label="CLI executable" hint="Name on PATH, or a full executable path."><input value={connection.executable?.command || ""} onChange={event => updateConnection({ executable: event.target.value ? { command: event.target.value, args: connection.executable?.args || [] } : undefined })} placeholder={account.id === "antigravity" ? "agy" : account.id} /></Field></div><Field label="CLI prefix arguments (JSON array)" hint="For a Node-based CLI, use node as the executable and its entry point here."><input value={accountArgs} onChange={event => { setAccountArgs(event.target.value); setSaved(false); }} /></Field></details>
          </>}
          <div className="connection-check"><Button type="button" variant="secondary" size="small" disabled={connectionPending} onClick={() => void checkConnection()}><ArrowClockwise size={16} className={connectionPending ? "rotating" : ""} weight="regular" />{connectionPending ? "Checking…" : connection.mode === "local" ? "Discover models" : connection.mode === "account" ? "Check CLI connection" : "Check key configuration"}</Button><span>Checks this connection only</span></div>
          {result && <div className={cn("connection-result", !result.ready && "connection-result-error")} role="status">{result.ready ? <CheckCircle size={18} weight="regular" /> : <WarningCircle size={18} weight="regular" />}<p>{result.detail}</p></div>}
        </div>
      </section>

      <div className="supporting-connections"><div className="section-intro"><h2>The rest of your workflow</h2><p>Review and memory stay independent of your coding connection.</p></div>
        <details className="connection-disclosure"><summary><ListChecks size={18} weight="regular" /><span><strong>Review & run policies</strong><small>{withLevel(reviewerName(form), "review", reviewId)}</small></span><span className="disclosure-state">Selected<ArrowRight size={16} weight="regular" /></span></summary><div className="disclosure-content"><ExecutionSettings settings={form} reviewers={[]} onChange={value => { setForm(value); setSaved(false); }} />{form.engineRegistry?.review === "greptile" && form.reviewMode === "greptile" && <CredentialInput name="GREPTILE_API_KEY" label="Greptile API key" {...credentialProps} />}{engines.find(engine => engine.id === "greptile") && <p className="connection-caption">{engines.find(engine => engine.id === "greptile")?.detail}</p>}</div></details>
        <details className="connection-disclosure"><summary><Brain size={18} weight="regular" /><span><strong>Project memory</strong><small>{level("memory", "local-memory") ? `Local index · ${level("memory", "local-memory")} · optional graph sync · ${level("memory", "graphiti")}` : "Local index · optional graph sync"}</small></span><span className="disclosure-state">{form.memoryMode !== "hybrid" ? "Local" : "Graph sync"}<ArrowRight size={16} weight="regular" /></span></summary><div className="disclosure-content"><p>Committed context, accepted lessons and every check attempt are saved locally and searched without a model API.</p><Field label="Memory storage"><select value={form.memoryMode || "local"} onChange={event => { const memoryMode = event.target.value as Settings["memoryMode"]; setForm(value => ({ ...value, memoryMode, graphRecall: memoryMode === "local" ? false : value.graphRecall, memoryPolicy: memoryMode === "hybrid" && value.memoryPolicy === "local_only" ? "optional" : value.memoryPolicy })); setSaved(false); }}><option value="local">Local persistent index</option><option value="hybrid">Local index + Graphiti synchronization</option></select></Field>{form.memoryMode === "hybrid" && <><p>Graph synchronization needs extraction, embedding and reranking models plus Neo4j. Task recall stays local unless graph recall is selected under Review & run policies. Only permitted public-source records are synchronized.</p><Field label="Memory provider"><select value={form.memoryProvider} onChange={event => update("memoryProvider", event.target.value as Settings["memoryProvider"])}><option value="gemini">Google Gemini</option><option value="openai">OpenAI</option><option value="compatible">OpenAI-compatible endpoint</option></select></Field><div className="form-grid"><Field label="Extraction model"><input value={form.memoryModel} onChange={event => update("memoryModel", event.target.value)} placeholder="Model ID" /></Field><Field label="Embedding model"><input value={form.embeddingModel} onChange={event => update("embeddingModel", event.target.value)} placeholder="Embedding model ID" /></Field></div><Field label="Reranking model"><input value={form.rerankerModel} onChange={event => update("rerankerModel", event.target.value)} placeholder="Reranking model ID" /></Field><CredentialInput name={form.memoryProvider === "gemini" ? "GOOGLE_API_KEY" : "OPENAI_API_KEY"} label="Memory provider API key" {...credentialProps} />{form.memoryProvider !== "gemini" && <div className="form-grid"><Field label="Memory API endpoint (optional)" hint="OpenAI-compatible address. /v1 is added if left off."><input type="url" value={form.memoryBaseUrl} onChange={event => update("memoryBaseUrl", event.target.value)} onBlur={() => { const next = canonicalEndpoint("openai", form.memoryBaseUrl); if (next !== form.memoryBaseUrl) update("memoryBaseUrl", next); }} placeholder="https://…/v1" /></Field><Field label="Embedding endpoint (optional)" hint="OpenAI-compatible address, for example http://127.0.0.1:11434/v1 for Ollama."><input type="url" value={form.embeddingBaseUrl} onChange={event => update("embeddingBaseUrl", event.target.value)} onBlur={() => { const next = canonicalEndpoint("openai", form.embeddingBaseUrl); if (next !== form.embeddingBaseUrl) update("embeddingBaseUrl", next); }} placeholder="https://…/v1" /></Field></div>}<details className="account-advanced"><summary>Neo4j connection</summary>{[["NEO4J_URI", "Database URI"], ["NEO4J_USER", "Database username"], ["NEO4J_PASSWORD", "Database password"], ["NEO4J_DATABASE", "Database name"]].map(([name, label]) => <CredentialInput key={name} name={name} label={label} {...credentialProps} />)}</details>{engines.find(engine => engine.id === "graphiti") && <p className="connection-caption">{engines.find(engine => engine.id === "graphiti")?.detail}</p>}</>}</div></details>
        <details className="connection-disclosure"><summary><ListChecks size={18} weight="regular" /><span><strong>GitHub issues</strong><small>Public access or a repository read token</small></span><ArrowRight size={16} weight="regular" /></summary><div className="disclosure-content"><p>Public repositories work without a token. For private repositories or higher rate limits, supply a GitHub token with read access to repository issues.</p><CredentialInput name="GITHUB_TOKEN" label="GitHub read token" {...credentialProps} /></div></details>
        <details className="connection-disclosure"><summary><Cpu size={18} weight="regular" /><span><strong>{timeoutSetting.section}</strong><small>Run limits & engine commands</small></span><ArrowRight size={16} weight="regular" /></summary><div className="disclosure-content"><Field label="Coding adapter" hint="Aider and account tools remain available. The structured fixer uses a configured OpenAI-compatible model endpoint."><select value={form.engineRegistry?.repair === "automatecli-fixer" ? "automatecli-fixer" : connection.mode === "account" ? "account-cli" : "aider"} onChange={event => { const repair = event.target.value; if (repair === "automatecli-fixer") { const baseUrl = form.codingBaseUrl || (connection.provider === "ollama" ? ollamaBase(connection.baseUrl || "http://127.0.0.1:11434") + "/v1" : connection.baseUrl) || "http://127.0.0.1:11434/v1"; let local = false; try { local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname); } catch {} setForm(value => ({ ...value, engineRegistry: { ...value.engineRegistry, repair }, codingBaseUrl: baseUrl, codingConnection: { mode: local ? "local" : "api", provider: "compatible", baseUrl }, model: value.model.replace(/^(openai|ollama_chat|ollama)\//, "") })); } else update("engineRegistry", { ...form.engineRegistry, repair }); setSaved(false); setResult(null); }}><option value={connection.mode === "account" ? "account-cli" : "aider"}>{withLevel(connection.mode === "account" ? "Connected account CLI" : "Aider", "repair", connection.mode === "account" ? "account-cli" : "aider")}</option><option value="automatecli-fixer">{withLevel("AutomateCLI structured fixer", "repair", "automatecli-fixer")}</option></select></Field>{form.engineRegistry?.repair === "automatecli-fixer" && <><Field label="Structured fixer endpoint" hint="OpenAI-compatible address, for example http://127.0.0.1:11434/v1 for Ollama. /v1 is added if left off."><input type="url" required value={form.codingBaseUrl || ""} onChange={event => { const baseUrl = event.target.value; setForm(value => ({ ...value, codingBaseUrl: baseUrl, codingConnection: { ...value.codingConnection!, baseUrl, provider: "compatible" } })); setSaved(false); }} onBlur={() => { const baseUrl = canonicalEndpoint("openai", form.codingBaseUrl); if (baseUrl !== form.codingBaseUrl) { setForm(value => ({ ...value, codingBaseUrl: baseUrl, codingConnection: { ...value.codingConnection!, baseUrl, provider: "compatible" } })); setSaved(false); } }} placeholder="http://127.0.0.1:11434/v1" /></Field><p className="connection-caption">The structured fixer supports 1–24 existing non-test source files. A configured model ID is not evidence of trained weights; candidate checks and review remain separate.</p></>}<div className="form-grid"><Field label="Maximum attempts"><input type="number" min={1} max={5} value={form.maxAttempts} onChange={event => update("maxAttempts", Number(event.target.value))} /></Field><Field label={timeoutSetting.label}><input id={timeoutSetting.id} type="number" min={30} max={1800} value={form.timeoutSeconds} onChange={event => update("timeoutSeconds", Number(event.target.value))} /></Field></div><Field label="Engine commands (JSON)" hint="Configure Aider, Greptile and Python executable paths and prefix arguments."><textarea className="code-input" rows={10} value={commands} spellCheck={false} onChange={event => { setCommands(event.target.value); setSaved(false); }} /></Field><p className="connection-caption">Install missing Aider, Greptile and Graphiti distributions with <code>npm run setup:engines</code> from the app directory.</p></div></details>
      <details className="connection-disclosure"><summary><ListChecks size={18} weight="regular" /><span><strong>Planning & implementation models</strong><small>Separate phases with explicit context</small></span><ArrowRight size={16} weight="regular" /></summary><div className="disclosure-content"><Field label="Planning model (optional)" hint="Uses the same provider or signed-in CLI. Leave empty to use its current model."><input value={form.planningModel || ""} onChange={event => update("planningModel", event.target.value)} /></Field><label className="context-check"><input type="checkbox" checked={Boolean(form.aiderArchitect)} onChange={event => update("aiderArchitect", event.target.checked)} /><span>Use Aider architect mode for API/local coding. The architect prepares the change; the editor implements it.</span></label>{form.aiderArchitect && <Field label="Aider editor model (optional)" hint="Provider-prefixed model ID. The corresponding provider key must already be configured."><input value={form.editorModel || ""} onChange={event => update("editorModel", event.target.value)} /></Field>}<p className="insight-caption">Different models distribute work; they do not guarantee privacy. Project context controls what may leave this machine.</p></div></details></div><div className="connection-save" data-changed={changed || undefined}><p role="status">{saved ? <><CheckCircle size={16} weight="regular" />Configuration saved</> : changed ? <><span className="save-dot" />Unsaved changes. Save to use them for new runs</> : <>New runs use the saved configuration</>}</p><Button disabled={saving} type="submit">{saving ? "Saving…" : "Save configuration"}<ArrowRight size={16} weight="regular" /></Button></div>
    </form>
    <LearningInbox onRun={onRun} />
    {attribution && <details className="attribution-disclosure"><summary>Open-source engines & attribution<ArrowUpRight size={16} weight="regular" /></summary><div className="attribution-compact">{attribution.attributions.map(item => <div key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.id}<ArrowUpRight size={16} weight="regular" /></a><p>{item.authors} · {item.license}{item.supportLevel ? ` · ${SUPPORT_LABELS[item.supportLevel]}` : ""}</p><small>{item.notice}</small></div>)}<p>Codex CLI, Claude Code and Antigravity remain independently distributed tools subject to their own terms. AutomateCLI orchestrates these independent tools. Its optional local training pipeline uses separately approved examples and configured open-weight models; no automatic weight updates occur.</p>{attribution.notices.map(item => <p key={item.name}><a href={item.url} target="_blank" rel="noreferrer">{item.name}</a> · {item.license}</p>)}</div></details>}
  </div>;
}
