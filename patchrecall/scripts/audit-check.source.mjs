// Trusted runner capability. npm semver is bundled at build time; no registry request or customer script runs here.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import semver from "semver";

const hash = value => createHash("sha256").update(value).digest("hex");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const validSemverRange = range => typeof range === "string" && range.trim().length > 0 && semver.validRange(range) !== null;
export function inspectLockfile(raw) {
  let lock;
  try { lock = JSON.parse(raw); } catch { throw new Error("package-lock.json is malformed JSON."); }
  if (!object(lock) || ![2, 3].includes(lock.lockfileVersion) || !object(lock.packages) || !object(lock.packages[""]))
    throw new Error("Dependency evidence supports npm package-lock versions 2 and 3 with a packages map.");
  const installed = [];
  for (const [location, item] of Object.entries(lock.packages)) {
    if (!object(item)) throw new Error(`The lockfile entry ${location} is malformed.`);
    if (!location) continue;
    const match = location.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/);
    if (!match) continue;
    const name = typeof item.name === "string" ? item.name : match[1];
    const resolved = item.link === true ? lock.packages[item.resolved] : item;
    if (!object(resolved) || typeof resolved.version !== "string") throw new Error(`The locked version for ${name} at ${location} is unavailable.`);
    installed.push({ package: name, version: resolved.version, path: location });
  }
  return { lock, installed };
}
export function validateDependencyGraph(lock, manifest) {
  const root = lock.packages[""];
  const declarations = value => Object.entries(value || {}).sort(([a], [b]) => a.localeCompare(b));
  for (const kind of ["dependencies", "devDependencies", "optionalDependencies"]) {
    if ((manifest[kind] !== undefined && !object(manifest[kind])) || (root[kind] !== undefined && !object(root[kind]))
      || JSON.stringify(declarations(manifest[kind])) !== JSON.stringify(declarations(root[kind])))
      throw new Error(`package.json ${kind} differs from the lockfile root. The dependency graph cannot be verified.`);
  }
  const resolve = (location, name) => {
    let current = location;
    for (;;) {
      if (current !== "node_modules" && !current.endsWith("/node_modules")) {
        const candidate = (current ? current + "/" : "") + "node_modules/" + name;
        if (object(lock.packages[candidate])) return true;
      }
      if (!current) return false;
      const parent = path.posix.dirname(current);
      current = parent === "." ? "" : parent;
    }
  };
  for (const [location, entry] of Object.entries(lock.packages)) {
    const item = entry.link === true ? lock.packages[entry.resolved] : entry;
    if (!object(item)) throw new Error(`The dependency graph entry ${location} cannot be resolved.`);
    const declared = { ...(item.dependencies || {}), ...(!location ? item.devDependencies || {} : {}) };
    for (const name of Object.keys(declared)) {
      if (Object.hasOwn(item.optionalDependencies || {}, name)) continue;
      if (!resolve(location, name)) throw new Error(`The lockfile omits the required dependency ${name} of ${location || "the root"}.`);
    }
  }
}
export function snapshotHash(snapshot) {
  return hash(JSON.stringify({ advisories: snapshot.advisories, packages: snapshot.packages }));
}
export function evaluateFinding(capability, lockRaw, manifestRaw) {
  const result = { capability: "npm-advisory-check", version: 1, package: capability?.package || "", snapshotSha256: capability?.snapshot?.sha256 || "",
    lockfileSha256: hash(lockRaw), manifestSha256: hash(manifestRaw), status: "unavailable", affected: [] };
  try {
    if (!object(capability) || capability.id !== "npm-advisory-check" || capability.version !== 1 || typeof capability.package !== "string"
      || !object(capability.snapshot) || !Array.isArray(capability.snapshot.advisories) || !object(capability.snapshot.packages)
      || snapshotHash(capability.snapshot) !== capability.snapshot.sha256) throw new Error("The pinned advisory capability is malformed or its checksum does not match.");
    const manifest = JSON.parse(manifestRaw);
    if (!object(manifest)) throw new Error("package.json is malformed.");
    const ids = capability.snapshot.packages[capability.package];
    if (!Array.isArray(ids) || !ids.length) throw new Error("The finding has no inspectable underlying advisory in the pinned snapshot.");
    const advisories = ids.map(id => capability.snapshot.advisories.find(item => item.id === id));
    if (advisories.some(item => !object(item) || typeof item.package !== "string" || !validSemverRange(item.range)))
      throw new Error("An advisory has an unsupported affected-version range.");
    const { installed, lock } = inspectLockfile(lockRaw);
    validateDependencyGraph(lock, manifest);
    for (const advisory of advisories) {
      for (const item of installed.filter(item => item.package === advisory.package)) {
        if (!semver.valid(item.version)) throw new Error(`The version ${item.version} for ${item.package} is not a supported semantic version.`);
        // Including prereleases is conservative: an unqualified prerelease is never mistaken for a safe release.
        if (semver.satisfies(item.version, advisory.range, { includePrerelease: true }))
          result.affected.push({ ...item, advisory: advisory.id });
      }
    }
    result.status = result.affected.length ? "affected" : "resolved";
  } catch (error) { result.detail = error instanceof Error ? error.message : "The frozen dependency finding could not be checked."; }
  return result;
}
// An ESM bundle shares its entry URL with the embedded checker library.
if (process.argv[1] && /^audit-check(?:\.source)?\.mjs$/.test(path.basename(process.argv[1])) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let receipt;
  try {
    if (!process.argv[2]) throw new Error("Usage: node audit-check.mjs <pinned-evidence.json>");
    const capability = JSON.parse(readFileSync(process.argv[2], "utf8"));
    receipt = evaluateFinding(capability, readFileSync("package-lock.json", "utf8"), readFileSync("package.json", "utf8"));
  } catch (error) {
    receipt = { capability: "npm-advisory-check", version: 1, package: "", snapshotSha256: "", lockfileSha256: "", manifestSha256: "", status: "unavailable", affected: [], detail: error.message };
  }
  console.log(`Pinned npm advisory check: ${receipt.package || "unknown finding"} is ${receipt.status}.`);
  if (receipt.detail) console.log(receipt.detail);
  console.log("AUTOMATECLI_FINDING_EVIDENCE " + JSON.stringify(receipt));
  process.exitCode = receipt.status === "resolved" ? 0 : receipt.status === "affected" ? 1 : 2;
}
