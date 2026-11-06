import { AiderRepairEngine } from "./aider";
import { AccountCliRepairEngine } from "./account-cli";
import { GreptileReviewEngine } from "./greptile";
import { GraphitiMemoryEngine } from "./graphiti";
import { ModelReviewEngine, SkippedReviewEngine } from "./model-review";
import { StructuredFixerEngine, AutomateCLIReviewEngine } from "./structured-fixer";
import type { EngineAttribution, MemoryEngine, RepairEngine, ReviewEngine } from "./types";
import { OTHER_SUPPORT, supportLevelOrDefault, type EngineRole, type SupportLevel } from "./support-levels";

export class EngineRegistry {
  private repairEngines = new Map<string, RepairEngine>();
  private reviewEngines = new Map<string, ReviewEngine>();
  private memoryEngines = new Map<string, MemoryEngine>();

  constructor() {
    this.registerRepair(new AiderRepairEngine());
    this.registerRepair(new AccountCliRepairEngine());
    this.registerRepair(new StructuredFixerEngine());
    this.registerReview(new GreptileReviewEngine());
    this.registerReview(new ModelReviewEngine());
    this.registerReview(new AutomateCLIReviewEngine());
    this.registerReview(new SkippedReviewEngine());
    this.registerMemory(new GraphitiMemoryEngine());
  }

  registerRepair(engine: RepairEngine): this {
    this.repairEngines.set(engine.id, engine);
    return this;
  }

  registerReview(engine: ReviewEngine): this {
    this.reviewEngines.set(engine.id, engine);
    return this;
  }

  registerMemory(engine: MemoryEngine): this {
    if (engine.id) {
      this.memoryEngines.set(engine.id, engine);
    }
    return this;
  }

  getRepair(id = "aider"): RepairEngine {
    const engine = this.repairEngines.get(id);
    if (!engine) {
      const fallback = this.repairEngines.get("aider");
      if (fallback) return fallback;
      throw new Error(`Repair engine "${id}" is not registered.`);
    }
    return engine;
  }

  getReview(id = "greptile"): ReviewEngine {
    const engine = this.reviewEngines.get(id);
    if (!engine) {
      throw new Error(`Review engine "${id}" is not registered.`);
    }
    return engine;
  }

  getMemory(id = "graphiti"): MemoryEngine {
    const engine = this.memoryEngines.get(id);
    if (!engine) {
      const fallback = this.memoryEngines.get("graphiti");
      if (fallback) return fallback;
      throw new Error(`Memory engine "${id}" is not registered.`);
    }
    return engine;
  }

  listRegistered(): { repair: string[]; review: string[]; memory: string[] } {
    return {
      repair: Array.from(this.repairEngines.keys()),
      review: Array.from(this.reviewEngines.keys()),
      memory: Array.from(this.memoryEngines.keys()),
    };
  }

  /** Support level of every registered engine, by role. An engine without a declared level is reported as experimental. */
  getSupport(): { repair: Record<string, SupportLevel>; review: Record<string, SupportLevel>; memory: Record<string, SupportLevel>; other: Record<string, SupportLevel> } {
    const levels = (role: EngineRole, ids: string[]) => Object.fromEntries(ids.map(id => [id, supportLevelOrDefault(role, id)]));
    const registered = this.listRegistered();
    return {
      repair: levels("repair", registered.repair),
      // Review by the selected coding model is built in, like local memory.
      review: levels("review", ["selected-model", ...registered.review]),
      // Local memory is built in rather than registered, and is the memory Core depends on.
      memory: levels("memory", ["local-memory", ...registered.memory]),
      other: { ...OTHER_SUPPORT },
    };
  }

  getAttributions(): EngineAttribution[] {
    return this.attributionEntries().map(entry => ({ ...entry, supportLevel: supportLevelOrDefault(entry.role, entry.id) }));
  }

  private attributionEntries(): Omit<EngineAttribution, "supportLevel">[] {
    return [
      {
        id: "aider",
        role: "repair",
        name: "Autonomous Repair Subsystem (HF/Open-Weights Engine)",
        adapter: "AiderRepairEngine",
        authors: "Paul Gauthier and contributors",
        license: "Apache License 2.0",
        url: "https://github.com/Aider-AI/aider",
        description: "Edits code using the task, baseline failures, and recalled context in an isolated worktree on the host machine.",
        notice: "Copyright Paul Gauthier and contributors. Licensed under the Apache License, Version 2.0. Distributed independently.",
      },
      {
        id: "greptile",
        role: "review",
        name: "Static Verification & Review Gatekeeper",
        adapter: "GreptileReviewEngine",
        authors: "Greptile AI",
        license: "Proprietary CLI / MIT workflows",
        url: "https://www.greptile.com",
        description: "Repository-aware code review service comparing candidate changes against merge base with structured findings.",
        notice: "The CLI and code review service remain subject to their distributed terms. Public workflow references: MIT License, Copyright Greptile AI.",
      },
      {
        id: "graphiti",
        role: "memory",
        name: "Temporal Context & Memory Graph Bridge",
        adapter: "GraphitiMemoryEngine",
        authors: "Zep Software, Inc. and contributors",
        license: "Apache License 2.0",
        url: "https://github.com/getzep/graphiti",
        description: "Dynamic knowledge graph memory backed by Neo4j, providing episodic extraction, temporal validity, and semantic search.",
        notice: "Copyright Zep Software, Inc. and contributors. Licensed under the Apache License, Version 2.0. Distributed independently.",
      },
    ];
  }

  getThirdPartyNotices(): { name: string; license: string; authors: string; url: string; note: string }[] {
    return [
      {
        name: "shadcn/ui composition pattern",
        license: "MIT License",
        authors: "shadcn",
        url: "https://github.com/shadcn-ui/ui",
        note: "Follows the common composition pattern using Radix Slot and class-variance-authority.",
      },
      {
        name: "IBM Plex Fonts",
        license: "SIL Open Font License",
        authors: "IBM",
        url: "https://github.com/IBM/plex",
        note: "IBM Plex Sans and IBM Plex Mono distributed by Fontsource under the SIL Open Font License.",
      },
    ];
  }
}

let defaultRegistry: EngineRegistry | undefined;

export function getDefaultRegistry(): EngineRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new EngineRegistry();
  }
  return defaultRegistry;
}
