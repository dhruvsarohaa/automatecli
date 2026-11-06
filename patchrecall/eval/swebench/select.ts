// Instance selection: stratified by repository, proportional, seeded, and independent of the order of the dataset rows.
import { createHash } from "node:crypto";

export const SELECTION_SEED = 20261106;
export const SELECTION_SIZE = 100;
export const PILOT_SIZE = 10;

export type Selectable = { instanceId: string; repo: string };
export type Selection = {
  seed: number;
  count: number;
  pilotCount: number;
  datasetRows: number;
  datasetSha256?: string;
  perRepo: Record<string, { available: number; selected: number; pilot: number }>;
  instances: string[];
  pilot: string[];
};

/** mulberry32: a small seeded generator, so the result does not depend on a Node version. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const seedFor = (seed: number, label: string) => createHash("sha256").update(`${seed}:${label}`).digest().readUInt32BE(0);

/** Seeded Fisher-Yates over a copy. */
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; }
  return copy;
}

/** Largest remainder method. Ties go to the repository name in ascending order. */
export function allocate(sizes: Record<string, number>, count: number): Record<string, number> {
  const names = Object.keys(sizes).sort();
  const total = names.reduce((sum, name) => sum + sizes[name], 0);
  if (count > total) throw new Error(`Cannot select ${count} from ${total}.`);
  const exact = names.map(name => ({ name, quota: count * sizes[name] / total }));
  const result: Record<string, number> = Object.fromEntries(exact.map(item => [item.name, Math.floor(item.quota)]));
  let remaining = count - Object.values(result).reduce((a, b) => a + b, 0);
  const order = [...exact].sort((a, b) => (b.quota - Math.floor(b.quota)) - (a.quota - Math.floor(a.quota)) || (a.name < b.name ? -1 : 1));
  for (const item of order) { if (remaining <= 0) break; if (result[item.name] < sizes[item.name]) { result[item.name]++; remaining--; } }
  return result;
}

const byRepo = (items: Selectable[]) => {
  const groups = new Map<string, string[]>();
  for (const item of items) groups.set(item.repo, [...(groups.get(item.repo) ?? []), item.instanceId]);
  for (const ids of groups.values()) ids.sort();
  return groups;
};

function draw(groups: Map<string, string[]>, count: number, seed: number, salt: string): string[] {
  const quotas = allocate(Object.fromEntries([...groups].map(([repo, ids]) => [repo, ids.length])), count);
  const chosen: string[] = [];
  for (const [repo, ids] of [...groups].sort(([a], [b]) => a < b ? -1 : 1)) {
    chosen.push(...shuffled(ids, mulberry32(seedFor(seed, `${salt}${repo}`))).slice(0, quotas[repo]));
  }
  return chosen.sort();
}

export function selectInstances(instances: Selectable[], options: { seed?: number; count?: number; pilotCount?: number; datasetSha256?: string } = {}): Selection {
  const seed = options.seed ?? SELECTION_SEED, count = options.count ?? SELECTION_SIZE, pilotCount = options.pilotCount ?? PILOT_SIZE;
  if (pilotCount > count) throw new Error("The pilot cannot be larger than the selection.");
  const all = byRepo(instances);
  const chosen = draw(all, count, seed, "");
  const chosenSet = new Set(chosen);
  const pilot = draw(byRepo(instances.filter(item => chosenSet.has(item.instanceId))), pilotCount, seed, "pilot:");
  const repoOf = new Map(instances.map(item => [item.instanceId, item.repo]));
  const perRepo: Selection["perRepo"] = {};
  for (const [repo, ids] of [...all].sort(([a], [b]) => a < b ? -1 : 1)) perRepo[repo] = { available: ids.length, selected: chosen.filter(id => repoOf.get(id) === repo).length, pilot: pilot.filter(id => repoOf.get(id) === repo).length };
  return { seed, count, pilotCount, datasetRows: instances.length, ...(options.datasetSha256 ? { datasetSha256: options.datasetSha256 } : {}), perRepo, instances: chosen, pilot };
}

/** What gets committed. Its hash is the "Instance list SHA-256" in the protocol. */
export const serializeSelection = (selection: Selection) => JSON.stringify(selection, null, 2) + "\n";
export const selectionSha256 = (selection: Selection) => createHash("sha256").update(serializeSelection(selection)).digest("hex");
