import { readFile, writeFile } from "node:fs/promises";
import { applyRunnerCandidate } from "../../cli/runner-apply";
import { readRunnerPolicy } from "../../cli/runner-policy";

const { directory, binding, policyFile, selected, stopped } = JSON.parse(await readFile(process.argv[2], "utf8"));
await applyRunnerCandidate(directory, binding, await readRunnerPolicy(policyFile), selected, async target => target.candidateSha, {
  async boundary(point, detail) {
    if (point === "path-applied") {
      await writeFile(stopped, JSON.stringify(detail));
      process.kill(process.pid, "SIGKILL");
    }
  },
});
throw new Error("The runner did not reach the folder apply termination boundary.");
