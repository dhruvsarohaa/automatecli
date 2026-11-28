import type { RetryEvent } from "../retry";
import type { SecretResolver } from "../ports";
import type { ModelCallObserver } from "../model-scheduler";
import type { Command, Finding, Project, ReadinessItem, Run, Settings } from "../types";

export interface RepairOptions {
  onModelCall?: ModelCallObserver;
  secrets?: SecretResolver;
  signal?: AbortSignal;
  feedback?: string;
  artifactsFolder?: string;
  onOutput?: (text: string) => void;
}

export interface RepairResult {
  answer?: string;
  code: number;
  output: string;
  stdout?: string;
  logPath?: string;
}

export interface RepairEngine {
  readonly id: string;
  readonly name: string;
  repair(run: Run, project: Project, options?: RepairOptions): Promise<RepairResult>;
  checkReadiness?(settings: Settings, signal?: AbortSignal, options?: RepairReadinessOptions): Promise<EngineReadiness>;
}
export type RepairReadinessOptions = { probeModel?: boolean; secrets?: SecretResolver };

/** `verified: false` means the tool is installed and configured but the model was not asked anything, so the answer is "ready to try", not "will work". */
export type EngineReadiness = { ready: boolean; detail: string; verified?: boolean };

export interface ReviewOptions {
  onModelCall?: ModelCallObserver;
  secrets?: SecretResolver;
  signal?: AbortSignal;
  artifactsFolder?: string;
  /** Called before the review's model request is repeated after a transient failure (429, 5xx, a dropped connection). */
  onRetry?: (event: RetryEvent) => void | Promise<void>;
}

export interface ReviewResult {
  evidence?: Run["reviewEvidence"];
  findings: Finding[];
  raw: unknown;
  reviewedSha: string;
  contractVersion?: string;
  stdout?: string;
  output?: string;
}

export interface ReviewEngine {
  readonly id: string;
  readonly name: string;
  review(run: Run, project: Project, options?: ReviewOptions): Promise<ReviewResult>;
  /** `probeLocal` sends the one-request test only when the model runs on this machine, where it costs nothing. */
  checkReadiness?(project: Project, settings: Settings, signal?: AbortSignal, options?: ReviewReadinessOptions): Promise<ReadinessItem>;
}
export type ReviewReadinessOptions = { probeModel?: boolean; probeLocal?: boolean; secrets?: SecretResolver };

export interface MemoryEngine {
  readonly id?: string;
  readonly name?: string;
  request<T>(operation: string, project: Project | null, settings: Settings, payload?: Record<string, unknown>, signal?: AbortSignal): Promise<T>;
  checkReadiness?(settings: Settings, options?: { probeWrite?: boolean; signal?: AbortSignal }): Promise<{ ready: boolean; detail: string }>;
}

export interface EngineAttribution {
  id: string;
  role: "repair" | "review" | "memory";
  supportLevel: import("./support-levels").SupportLevel;
  name: string;
  adapter: string;
  authors: string;
  license: string;
  url: string;
  description: string;
  notice: string;
}

export interface EngineRegistrySettings {
  repair?: string;
  review?: string;
  memory?: string;
}
