import test from "node:test";
import assert from "node:assert/strict";
import { onlyWeakChecks, weakCheckReason, weakChecks, weakChecksDetail } from "../server/check-strength";

const c = (command: string, ...args: string[]) => ({ command, args });

test("commands that cannot fail on a bug are recognised", () => {
  for (const command of [
    c("git", "status"), c("git", "status", "--short"), c("git", "log", "-1"), c("git", "--version"), c("echo", "ok"), c("true"), c(":"), c("exit", "0"), c("exit"),
    c("ls"), c("dir"), c("pwd"), c("cat", "README.md"), c("C:\\Windows\\System32\\whoami.exe"), c("node", "--version"), c("npm", "-v"), c("python", "--version"),
    c("sh", "-c", "exit 0"), c("bash", "-c", "git status && echo done"), c("cmd", "/c", "echo ok"), c("cmd.exe", "/d", "/c", "dir"), c("powershell", "-Command", "Write-Host ok"),
  ]) assert.ok(weakCheckReason(command), `${command.command} ${command.args.join(" ")}`);
});

test("real tests and commands that can fail are not flagged", () => {
  for (const command of [
    c("npm", "test"), c("npm", "run", "test"), c(process.execPath, "--test"), c("node", "check.mjs"), c("python", "-m", "pytest"), c("pytest"), c("go", "test", "./..."), c("cargo", "test"),
    c("git", "diff", "--exit-code"), c("git", "commit", "-m", "x"), c("exit", "1"), c("false"), c("make", "test"), c("sh", "-c", "npm test && echo done"), c("sh", "-c", "exit 1"),
    c("node", "-e", "process.exit(1)"), c("node", "-v", "extra.js"), c("cmd", "/c", "npm test"), c("powershell", "-Command", "Invoke-Pester"),
  ]) assert.equal(weakCheckReason(command), undefined, `${command.command} ${command.args.join(" ")}`);
});

test("only a configuration made entirely of such checks counts as having no test", () => {
  assert.equal(onlyWeakChecks([]), false, "no checks is a different problem, reported elsewhere");
  assert.equal(onlyWeakChecks([c("git", "status")]), true);
  assert.equal(onlyWeakChecks([c("git", "status"), c("echo", "ok")]), true);
  assert.equal(onlyWeakChecks([c("git", "status"), c("npm", "test")]), false);
  assert.deepEqual(weakChecks([c("npm", "test"), c("git", "status")]).map(item => item.index), [1]);
  assert.match(weakChecksDetail([c("git", "status")]), /^Warning: the only configured check cannot fail on a bug \(git status: git status only reports repository state\)\. Runs cannot be Verified on it\./);
});
