// Where a review request goes, described from settings alone. Used for evidence records and for the CLI's --reviewer checks.
import { effectiveCodingConnection, loopbackModel } from "./context-policy";
import { credentialValue, type CredentialName } from "./credentials";
import { selectReviewer } from "./engines/selection";
import { endpointHost, modelEndpoint } from "./model-endpoint";
import type { Project, ReviewerRecord, Settings } from "./types";

const DEFAULT_REVIEW_ENDPOINT = "http://127.0.0.1:11434/v1";
const isLoopbackHost = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host.toLowerCase());

/** The host (and port) a text-model request goes to, mirroring generateText. Null for account CLIs, which have no endpoint. */
function codingHost(settings: Settings): string | null {
  const connection = effectiveCodingConnection(settings);
  if (connection?.mode === "account") return null;
  const provider = connection?.provider || (settings.model.startsWith("gemini/") ? "gemini" : "openai");
  if (provider === "gemini") return "generativelanguage.googleapis.com";
  if (provider === "anthropic") return "api.anthropic.com";
  if (provider === "ollama") return endpointHost(connection?.baseUrl || "http://127.0.0.1:11434");
  return endpointHost(connection?.baseUrl || (provider === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1"));
}

/** Engine, model and endpoint host of the reviewer a review engine id will use under these settings. */
export function describeReviewer(engine: string, settings: Settings): Omit<ReviewerRecord, "kind"> {
  try {
    if (engine === "local-model" || engine === "automatecli-reviewer") return { engine, model: settings.modelReview?.model?.trim() || null, endpointHost: endpointHost(settings.modelReview?.baseUrl || DEFAULT_REVIEW_ENDPOINT) };
    if (engine === "context-review") {
      // With no model chosen no request can be made, so no host is claimed.
      const model = settings.model.replace(/^(?:gemini|openai|anthropic|openrouter|ollama_chat|ollama)\//, "") || null;
      return { engine, model, endpointHost: model ? codingHost(settings) : null };
    }
  } catch { /* A malformed saved endpoint is described as unknown; the review itself reports it. */ }
  return { engine, model: null, endpointHost: null };
}

/** Credentials the text-model request for this connection needs, as generateText reads them. Any one of the names is enough. */
function credentialNames(settings: Settings): CredentialName[] {
  const connection = effectiveCodingConnection(settings);
  const provider = connection?.provider || (settings.model.startsWith("gemini/") ? "gemini" : "openai");
  if (provider === "gemini") return ["GEMINI_API_KEY", "GOOGLE_API_KEY"];
  if (provider === "anthropic") return ["ANTHROPIC_API_KEY"];
  if (provider === "ollama") return [];
  return [provider === "openrouter" ? "OPENROUTER_API_KEY" : "OPENAI_API_KEY"];
}
/** Only the context reviewer uses the coding provider's API keys; Greptile may use its configured local account. */
export function hostedReviewerCredentialNames(settings: Settings, project: Project): CredentialName[] {
  return selectReviewer(settings, project).id === "context-review" ? credentialNames(settings) : [];
}

/**
 * Why `project` (already opened up for hosted review) would not send its review to a hosted reviewer under `settings`, or
 * undefined when it would. A reviewer on this machine is a problem here: --reviewer hosted must never quietly stay local.
 */
export function hostedReviewerProblem(settings: Settings, project: Project, credentialPresent?: (name: CredentialName) => boolean): string | undefined {
  const none = "No hosted reviewer is configured in the app's saved settings. Choose one in Connections (Greptile, an OpenAI-compatible endpoint, or a hosted model), or use --reviewer local.";
  let id: string;
  try { id = selectReviewer(settings, project).id; } catch (error) { return (error as Error).message; }
  if (id === "none") return "Review is turned off in the app's saved settings, so there is no hosted reviewer. Choose one in Connections, or use --reviewer local.";
  if (id === "greptile") return undefined;
  if (id === "local-model" || id === "automatecli-reviewer") {
    let url: URL;
    try { url = modelEndpoint(settings.modelReview?.baseUrl || DEFAULT_REVIEW_ENDPOINT); } catch (error) { return `The saved reviewer endpoint is not usable: ${(error as Error).message}`; }
    if (!settings.modelReview?.model?.trim()) return "The saved reviewer has no model chosen. Choose one in Connections.";
    return isLoopbackHost(url.hostname) ? `The saved reviewer runs on this machine (${url.host}), not on a hosted service. ${none}` : undefined;
  }
  if (id === "context-review") {
    let connection;
    try { connection = effectiveCodingConnection(settings); } catch (error) { return `The saved model endpoint is not usable: ${(error as Error).message}`; }
    if (connection?.mode === "account") return "The saved model is an account CLI, which can read more than the diff, so it cannot be limited to a hosted review of just this patch. Choose an API model in Connections.";
    if (loopbackModel(connection)) return `The saved review model runs on this machine. ${none}`;
    if (!settings.model.trim()) return `No review model is chosen in the app's saved settings. ${none}`;
    const names = credentialNames(settings);
    if (names.length && !names.some(name => credentialPresent ? credentialPresent(name) : credentialValue(name))) return credentialPresent
      ? `The saved hosted model needs ${names.join(" or ")}, but the selected execution context did not provide it.`
      : `The saved hosted model needs ${names.join(" or ")}, which is in neither the app's saved credentials nor the environment.`;
    return undefined;
  }
  return `The saved review engine "${id}" is not a hosted reviewer this command can use. ${none}`;
}

/**
 * The in-memory project for a --reviewer hosted run, opened up for review only. A local-only project (or a scoped one with no paths) is
 * treated as scoped to exactly the patch's changed files, so nothing outside the diff may go out and raw check logs are not sent.
 * The caller's project is not modified, and callers must never write the result back to the app's saved state.
 */
export function openForHostedReview(project: Project, changedFiles: string[]): Project {
  const policy = project.contextPolicy ?? (project.visibility === "public" ? "public" : "local-only");
  if (policy === "public") return { ...project, contextPolicy: policy, allowHostedReview: true };
  const paths = policy === "scoped" && project.contextPaths?.length ? project.contextPaths : changedFiles;
  return { ...project, contextPolicy: "scoped", contextPaths: [...paths], allowHostedReview: true };
}
