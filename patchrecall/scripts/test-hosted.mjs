import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";

// The production suite builds separately and installs isolated runtime dependencies.
const suites = globSync("tests/**/*.integration.ts", {
  exclude: ["tests/hosted-production.integration.ts"],
}).sort();

if (suites.length === 0) {
  console.error("No hosted integration suites found.");
  process.exit(1);
}

const result = spawnSync(process.execPath, [
  "--import", "tsx", "--test", "--test-concurrency=1", ...process.argv.slice(2), ...suites,
], { stdio: "inherit" });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
