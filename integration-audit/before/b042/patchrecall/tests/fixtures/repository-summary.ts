import type { OverviewDraft } from "../../server/repository-summary";
export function arithmeticSummary(module = "src/calculate.ts"): OverviewDraft {
  return {
    whatItDoes: ["A small request handler delegates arithmetic to a separate calculation module.", "Developers can change the calculation without mixing it into request handling."],
    coreFeatures: [{ name: "Calculate a sum", description: "Add two input numbers through the calculation module.", files: [module] }],
    mainWorkflows: [{ name: "Calculate a response", input: "Two numbers supplied to the handler.", steps: ["Receive two numbers in the main handler.", "Pass the numbers to the calculation module."], result: "Return their calculated sum to the caller.", files: ["src/main.ts", module] }],
    architecture: [{ name: "Request handling", responsibility: "The handler delegates arithmetic to the calculation module through a static import.", files: ["src/main.ts", module], connections: [] }],
    gettingStarted: { prerequisites: [], commands: [] },
    contributionStartingPoints: [{ title: "Calculation behavior", description: "Inspect the calculation module and its callers before changing arithmetic behavior.", files: [module], issues: [], checks: [] }],
    unknowns: [{ area: "Runtime behavior", detail: "The source was inspected without executing the request handler or tests.", files: [] }],
  };
}
