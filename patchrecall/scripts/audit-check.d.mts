import type { FindingCheckCapability, FindingReceipt, AdvisorySnapshot } from "../server/security-evidence";
export function validSemverRange(range: unknown): boolean;
export function inspectLockfile(raw: string): { lock: Record<string, unknown>; installed: {package: string; version: string; path: string}[] };
export function snapshotHash(snapshot: AdvisorySnapshot): string;
export function validateDependencyGraph(lock: Record<string, unknown>, manifest: Record<string, unknown>): void;
export function evaluateFinding(capability: FindingCheckCapability, lockRaw: string, manifestRaw: string): FindingReceipt;
