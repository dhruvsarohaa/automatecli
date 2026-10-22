// Audit-only deterministic adapters. Never used by the application configuration.
import { writeFileSync } from "node:fs";
const [role, mode, ...args] = process.argv.slice(2);
if (role === "aider") {
  if ([mode, ...args].includes("--version")) { console.log("audit fixture"); process.exit(0); }
  writeFileSync("sum.mjs", mode === "wrong" ? "export const sum=(a,b)=>a-b; // failed candidate\n" : "export const sum=(a,b)=>a+b;\n");
} else if (role === "greptile") {
  if ([mode, ...args].includes("whoami")) console.log("audit fixture account");
  else if ([mode, ...args].includes("config")) console.log('{"fixture":true}');
  else console.log('{"findings":[]}');
} else throw new Error("Unknown audit fixture role");
