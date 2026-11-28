// The one place that says how much AutomateCLI stands behind each engine. The registry, the engines API, the Connections screen and the
// README table all read from here. Add an engine to the registry and it must be added here too; a test fails otherwise.
export const SUPPORT_LEVELS = ["core", "supported", "experimental"] as const;
export type SupportLevel = typeof SUPPORT_LEVELS[number];
export type EngineRole = "repair" | "review" | "memory";

export const SUPPORT_LABELS: Record<SupportLevel, string> = { core: "Core", supported: "Supported", experimental: "Experimental" };

export const SUPPORT_MEANING: Record<SupportLevel, string> = {
  core: "The default path. Covered by the test suite and the target of the reliability run.",
  supported: "Works through a tool you sign in to yourself. Tested against stand-ins; the tool and its limits are yours.",
  experimental: "Built and tested, but nothing yet shows it improves results, and it may change or be removed.",
};

export const ENGINE_SUPPORT: Record<EngineRole, Record<string, SupportLevel>> = {
  repair: {
    aider: "core",
    "account-cli": "supported",
    "automatecli-fixer": "experimental",
  },
  review: {
    "local-model": "core",
    // Review by the selected coding model is built in rather than registered; it is the same model review as local-model.
    "selected-model": "core",
    none: "core",
    greptile: "experimental",
    "automatecli-reviewer": "experimental",
  },
  memory: {
    // Local memory is not a registry entry: it is built in, and always on.
    "local-memory": "core",
    graphiti: "experimental",
  },
};

/** Parts of the product that are not engines but still carry a level. */
export const OTHER_SUPPORT: Record<string, SupportLevel> = { verify: "core" };

/** The declared level, or undefined for an engine nobody declared. Callers that must show something use `supportLevelOrDefault`. */
export function supportLevel(role: EngineRole, id: string): SupportLevel | undefined {
  return Object.hasOwn(ENGINE_SUPPORT[role], id) ? ENGINE_SUPPORT[role][id] : undefined;
}

/** An engine without a declared level is shown as experimental, never as something it has not earned. */
export function supportLevelOrDefault(role: EngineRole, id: string): SupportLevel {
  return supportLevel(role, id) ?? "experimental";
}

export function supportLabel(level: SupportLevel | undefined): string {
  return level ? SUPPORT_LABELS[level] : "";
}
