import type { Finding, Project, ReadinessItem, Run, Settings } from "../types";
import type { RepairEngine, RepairOptions, RepairResult, ReviewEngine, ReviewOptions, ReviewResult, MemoryEngine } from "./types";

export class FixtureRepairEngine implements RepairEngine {
  readonly id = "fixture";
  readonly name = "Fixture Repair";

  constructor(
    public handler?: (run: Run, project: Project, options?: RepairOptions) => Promise<RepairResult>
  ) {}

  async repair(run: Run, project: Project, options: RepairOptions = {}): Promise<RepairResult> {
    if (this.handler) return this.handler(run, project, options);
    return {
      code: 0,
      output: "Fixture repair completed successfully.",
      stdout: "Fixture repair completed successfully.",
    };
  }

  async checkReadiness(): Promise<{ ready: boolean; detail: string }> {
    return { ready: true, detail: "Fixture repair engine ready." };
  }
}

export class FixtureReviewEngine implements ReviewEngine {
  readonly id = "fixture";
  readonly name = "Fixture Review";

  constructor(
    public handler?: (run: Run, project: Project, options?: ReviewOptions) => Promise<ReviewResult>
  ) {}

  async review(run: Run, project: Project, options: ReviewOptions = {}): Promise<ReviewResult> {
    if (this.handler) return this.handler(run, project, options);
    return {
      findings: [],
      raw: { findings: [] },
      reviewedSha: run.candidateSha || run.baseSha,
      contractVersion: "3.6.2",
      stdout: '{"findings":[]}',
      output: '{"findings":[]}',
    };
  }

  async checkReadiness(): Promise<ReadinessItem> {
    return {
      id: "greptile",
      name: "Review account & repository",
      status: "ready",
      detail: "Fixture review engine ready.",
    };
  }
}

export class FixtureMemoryEngine implements MemoryEngine {
  readonly id = "fixture";
  readonly name = "Fixture Memory";

  constructor(
    public memoryStore: Map<string, unknown[]> = new Map()
  ) {}

  async request<T>(
    operation: string,
    project: Project | null,
    settings: Settings,
    payload: Record<string, unknown> = {}
  ): Promise<T> {
    if (operation === "health") {
      return { detail: "Fixture memory engine ready." } as T;
    }
    if (operation === "search") {
      const namespace = project?.namespace || "default";
      const items = this.memoryStore.get(namespace) || [];
      const tombstones = new Set((payload.tombstones as string[]) || []);
      const filtered = items.filter(item => {
        const id = (item as { uuid?: string }).uuid;
        return !id || !tombstones.has(id);
      });
      return filtered as T;
    }
    if (operation === "remember") {
      const namespace = project?.namespace || "default";
      const existing = this.memoryStore.get(namespace) || [];
      const episodeId = (payload.episodeId as string) || "fixture-episode";
      existing.push({ uuid: episodeId, fact: payload.name || "Fixture fact", source: ["fixture"] });
      this.memoryStore.set(namespace, existing);
      return { episodeId, facts: 1 } as T;
    }
    if (operation === "delete") {
      const namespace = project?.namespace || "default";
      const existing = this.memoryStore.get(namespace) || [];
      const uuid = payload.uuid as string;
      this.memoryStore.set(namespace, existing.filter(i => (i as { uuid?: string }).uuid !== uuid));
      return { deleted: uuid } as T;
    }
    return {} as T;
  }

  async checkReadiness(): Promise<{ ready: boolean; detail: string }> {
    return { ready: true, detail: "Fixture memory engine ready." };
  }
}
