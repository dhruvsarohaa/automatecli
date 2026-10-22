// Deterministic child-process fixtures. These are not AI engines or product demo results.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const role = process.argv[2];
const args = process.argv.slice(3);
if (role === "aider") {
  if (args.includes("--version")) { console.log("fixture coding engine 1.0"); process.exit(0); }
  const task = readFileSync(args[args.indexOf("--message-file") + 1], "utf8");
  const context = readFileSync(args[args.indexOf("--read") + 1], "utf8");
  if (!context.includes("Use named exports")) throw new Error("Memory was not injected into the coding process.");
  if (!task.includes("Observed baseline evidence")) throw new Error("Baseline evidence was not injected before coding.");
  const repairCheck = task.includes("retry-validation") && !task.includes("Feedback for this attempt");
  const addressReview = task.includes("Add a regression comment");
  writeFileSync(path.join(process.cwd(), "sum.mjs"), `export const sum = (a,b) => a ${repairCheck ? "-" : "+"} b;\n${addressReview ? "// regression covered\n" : ""}`);
  console.log("Fixture coding process edited sum.mjs.");
} else if (role === "greptile") {
  console.error("Fixture progress on stderr must not corrupt JSON on stdout.");
  if (args.includes("whoami")) { console.log("fixture account"); }
  else if (args.includes("config")) { console.log(JSON.stringify({ configuration: "fixture" })); }
  else if (args.includes("invalid-json")) console.log("Unexpected CLI output");
  else if (args.includes("unknown-schema")) console.log(JSON.stringify({ status: "complete", value: "unrecognized" }));
  else {
    const needsReviewFix = args.includes("with-finding") && !readFileSync("sum.mjs", "utf8").includes("regression covered");
    console.log(JSON.stringify({ findings: needsReviewFix ? [{ id: "r1", path: "sum.mjs", line: 1, severity: "medium", body: "Add a regression comment to record this accepted correction." }] : [] }));
  }
} else throw new Error("Unknown fixture role");
