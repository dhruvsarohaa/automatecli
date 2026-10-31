"""Local learning inbox, explicit curation, project-disjoint dataset releases. No ML dependencies."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from datetime import datetime, timezone

APP = Path(__file__).resolve().parents[1]
SECRET = re.compile(r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\bsk-[\w-]{16,}|\bAIza[\w-]{20,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|(?:api[_-]?key|password|secret|access[_-]?token)\s*[=:]\s*[\"'][^\"'\r\n]{8,}[\"']", re.I)
PROTECTED = re.compile(r"(?:^|/)(?:tests?|__tests__|\.git|\.github|node_modules|\.venv)(?:/|$)|(?:^|[._-])(?:test|spec)(?:[._-]|$)|(?:^|/)(?:package(?:-lock)?\.json|[\w.-]*lock[\w.-]*|\.env[\w.-]*|credentials[\w.-]*)$", re.I)
ROLES = ("fixer", "reviewer")
def now(): return datetime.now(timezone.utc).isoformat()
def digest(value): return hashlib.sha256(value if isinstance(value, bytes) else str(value).encode()).hexdigest()
def canonical(value): return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
def read_json(file): return json.loads(Path(file).read_text(encoding="utf-8-sig"))
def atomic_json(file, value):
    file = Path(file); file.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(prefix=".learning-", dir=file.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2); stream.flush(); os.fsync(stream.fileno())
        os.replace(name, file)
    finally:
        if Path(name).exists(): Path(name).unlink()
def record_path(inbox, identifier):
    if not re.fullmatch(r"[a-f0-9]{40}", identifier): raise ValueError("Invalid learning record ID")
    return Path(inbox) / (identifier + ".json")
def safe_path(file):
    if not isinstance(file, str) or not file or any(part in ("", ".", "..") for part in file.split("/")) or re.search(r"[\\:\x00-\x1f]", file) or file.startswith("/"): raise ValueError("Invalid relative source path")
    return file
def no_secret(value):
    text = canonical(value)
    def strings(item, depth=0):
        if isinstance(item, dict):
            for part in item.values(): yield from strings(part, depth)
        elif isinstance(item, list):
            for part in item: yield from strings(part, depth)
        elif isinstance(item, str):
            yield item
            if depth < 4 and item.lstrip().startswith(("{", "[")):
                try: parsed = json.loads(item)
                except (ValueError, TypeError): return
                yield from strings(parsed, depth + 1)
    if any(SECRET.search(part) or "[redacted]" in part for part in strings(value)): raise ValueError("Possible secret/redacted content: keep metadata only and curate a safe example")
    for name, secret in os.environ.items():
        if re.search("KEY|TOKEN|SECRET|PASSWORD", name, re.I) and len(secret) >= 6 and secret in text: raise ValueError("Environment credential found in record")

def validate(record, approved=False):
    if record.get("version") != 1 or record.get("role") not in ROLES: raise ValueError("Expected a version 1 fixer/reviewer record")
    record_path(".", record.get("id", ""))
    if not isinstance(record.get("projectGroup"), str) or not record["projectGroup"].strip(): raise ValueError("An explicit repository/fork-family projectGroup is required")
    if record.get("provenance", {}).get("fixture"): raise ValueError("Fixture examples cannot train production adapters")
    no_secret(record)
    messages = record.get("messages", [])
    if [item.get("role") for item in messages] != ["system", "user", "assistant"]: raise ValueError("Expected system, user and assistant messages")
    if any(not isinstance(item.get("content"), str) or not item["content"] for item in messages) or len(canonical(messages).encode()) > 128000: raise ValueError("Missing or oversized messages")
    context = json.loads(messages[1]["content"]); output = json.loads(messages[2]["content"])
    evidence = record.get("evidence", {})
    if evidence.get("limitations"): raise ValueError("Capture limitations must be resolved in a separately curated example")
    if record["role"] == "fixer":
        if not evidence.get("checksPassed") or evidence.get("protectedFilesChanged"): raise ValueError("A failed candidate or protected-file change cannot be a positive repair target")
        if evidence.get("reviewedSha") != evidence.get("candidateSha") or evidence.get("findings") != 0: raise ValueError("Positive repair supervision requires completed no-findings review plus independent approval")
        if output.get("base") != evidence.get("baseSha") or context.get("base") != output.get("base"): raise ValueError("Repair baseline identities do not match")
        edits = output.get("edits", [])
        if not isinstance(edits, list) or not edits or len(edits) > 24: raise ValueError("Repair target must contain bounded nonempty edits")
        seen = set()
        for edit in edits:
            file = safe_path(edit["file"])
            if file in seen or PROTECTED.search(file): raise ValueError("Duplicate or protected repair target")
            seen.add(file)
            source = next((item for item in context.get("sources", []) if item.get("file") == file), None)
            if not source or digest(source["content"]) != edit.get("before_sha256") or source.get("sha256") != edit["before_sha256"]: raise ValueError("Repair source fingerprint mismatch")
            if not isinstance(edit.get("content"), str) or edit["content"] == source["content"]: raise ValueError("Repair must change supplied source")
    else:
        if output.get("commit") != evidence.get("candidateSha") or context.get("commit") != output.get("commit") or output.get("coverage") != "complete": raise ValueError("Review must cover the exact supplied candidate")
        if not isinstance(output.get("findings"), list) or not isinstance(output.get("summary"), str) or not output["summary"].strip(): raise ValueError("Explicit findings and summary required")
        for finding in output["findings"]:
            file = safe_path(finding["file"])
            source = next((item for item in context.get("sources", []) if item.get("file") == file), None)
            line = finding.get("line")
            if not source or finding.get("severity") not in ("high", "medium", "low") or not finding.get("body"): raise ValueError("Unsupported finding")
            if line is not None and (type(line) is not int or not 1 <= line <= len(source["content"].split("\n"))): raise ValueError("Finding line is outside supplied source")
    if approved:
        approval = record.get("approval", {})
        if record.get("disposition") != "approved" or not record["provenance"].get("rightsApproved") or not approval.get("humanAdjudicated") or not approval.get("independentEvidence") or not approval.get("approvedBy") or not approval.get("license") or approval["license"].lower() in ("unknown", "none"): raise ValueError("Explicit rights, license, human adjudication and independent evidence are required")
    return record

def approve(inbox, identifier, approved_by, license_name, independent_evidence, corrected_output=None):
    file = record_path(inbox, identifier); record = read_json(file)
    if not all(isinstance(value, str) and value.strip() for value in (approved_by, license_name, independent_evidence)): raise ValueError("Approval fields cannot be empty")
    if corrected_output is not None: record["messages"][-1]["content"] = canonical(corrected_output)
    record["disposition"] = "approved"
    record["provenance"].update(rightsApproved=True, license=license_name)
    record["approval"] = dict(approvedBy=approved_by, at=now(), independentEvidence=independent_evidence, humanAdjudicated=True, license=license_name)
    validate(record, approved=True); atomic_json(file, record)
    return {"status": "approved", "id": identifier, "role": record["role"]}

def import_records(source, inbox):
    source = Path(source).resolve()
    held_out = (APP.parent / "evaluation").resolve()
    if source == held_out or held_out in source.parents: raise ValueError("The repository benchmark is held out; never import it as training data")
    imported = []
    for line in source.read_text(encoding="utf-8-sig").splitlines():
        if not line.strip(): continue
        record = json.loads(line)
        # Imported examples always start quarantined; dataset-supplied approvals are not trusted.
        record["disposition"] = "quarantine"; record.pop("approval", None)
        record.setdefault("provenance", {}).update(origin="import", rightsApproved=False)
        validate(record)
        file = record_path(inbox, record["id"]); file.parent.mkdir(parents=True, exist_ok=True)
        with file.open("x", encoding="utf-8") as stream: json.dump(record, stream, indent=2, ensure_ascii=False)
        imported.append(record["id"])
    return {"status": "imported_to_quarantine", "ids": imported}

def normalized(value):
    if isinstance(value, dict): return {key: normalized(item) for key, item in value.items() if key not in ("commit", "base", "revision", "sha256", "before_sha256")}
    if isinstance(value, list): return [normalized(item) for item in value]
    return value
def benchmark_hashes():
    root = APP.parent / "evaluation" / "fixtures"
    return {digest(file.read_bytes()) for file in root.rglob("*") if file.is_file() and ".git" not in file.parts and file.suffix in (".mjs", ".js", ".py", ".ts")}

def prepare(inbox, output, minimum_train=50, minimum_eval=10, minimum_test=20):
    output = Path(output)
    if output.exists(): raise ValueError("Dataset release path already exists; choose a new version")
    records = []; rejected = []; fingerprints = set(); held_out = benchmark_hashes()
    for file in sorted(Path(inbox).glob("*.json")):
        try:
            record = validate(read_json(file), approved=True)
            if re.search(r"fixture-\d\d", record["projectGroup"] + canonical(record["provenance"]), re.I): raise ValueError("Reserved benchmark identity")
            context = json.loads(record["messages"][1]["content"])
            if any(digest(item["content"]) in held_out for item in context.get("sources", [])): raise ValueError("Known benchmark source contamination")
            key = digest(canonical({"role": record["role"], "input": normalized(context), "target": normalized(json.loads(record["messages"][2]["content"]))}))
            if key in fingerprints: raise ValueError("Duplicate supervision")
            fingerprints.add(key); records.append(record)
        except (ValueError, KeyError, TypeError, json.JSONDecodeError) as error: rejected.append({"file": file.name, "reason": str(error)})
    # Union repository groups with exact shared source so forked/duplicated code does not cross splits.
    parents = {record["projectGroup"]: record["projectGroup"] for record in records}; seen_code = {}
    def find(group):
        while parents[group] != group: parents[group] = parents[parents[group]]; group = parents[group]
        return group
    for record in records:
        for source in json.loads(record["messages"][1]["content"]).get("sources", []):
            code = digest(source["content"])
            if code in seen_code:
                left, right = find(record["projectGroup"]), find(seen_code[code]); parents[max(left, right)] = min(left, right)
            else: seen_code[code] = record["projectGroup"]
    datasets = {role: {split: [] for split in ("train", "eval", "test")} for role in ROLES}
    groups = {}
    for record in records:
        family = find(record["projectGroup"])
        bucket = int(digest(family)[:8], 16) % 10
        split = "test" if bucket == 0 else "eval" if bucket == 1 else "train"
        groups[record["projectGroup"]] = {"family": family, "split": split}
        datasets[record["role"]][split].append({"id": record["id"], "projectGroup": record["projectGroup"], "messages": record["messages"]})
    counts = {role: {split: len(rows) for split, rows in data.items()} for role, data in datasets.items()}
    review_classes = {split: {"defect": sum(bool(json.loads(row["messages"][-1]["content"])["findings"]) for row in rows), "clean": sum(not json.loads(row["messages"][-1]["content"])["findings"] for row in rows)} for split, rows in datasets["reviewer"].items()}
    blockers = []
    for role in ROLES:
        for split, minimum in (("train", minimum_train), ("eval", minimum_eval), ("test", minimum_test)):
            if counts[role][split] < minimum: blockers.append(f"{role}/{split}: {counts[role][split]} examples; need at least {minimum}")
    for split, classes in review_classes.items():
        if not all(classes.values()): blockers.append(f"reviewer/{split}: human-adjudicated defect and clean examples are both required")
    # A release remains immutable; even blocked manifests explain exactly why no training should start.
    output.mkdir(parents=True)
    files = {}
    for role in ROLES:
        for split, rows in datasets[role].items():
            destination = output / role / (split + ".jsonl"); destination.parent.mkdir(exist_ok=True)
            payload = "".join(canonical(row) + "\n" for row in rows).encode(); destination.write_bytes(payload)
            files[f"{role}/{split}.jsonl"] = digest(payload)
    manifest = {"version": 1, "status": "blocked" if blockers else "ready", "createdAt": now(), "counts": counts, "reviewClasses": review_classes, "licenses": sorted({record["approval"]["license"] for record in records}), "groups": groups, "files": files, "blockers": blockers, "rejected": rejected, "benchmarkGuard": "Reserved benchmark identities and exact source hashes; near-duplicate/semantic contamination still needs human audit", "minimums": {"train": minimum_train, "eval": minimum_eval, "test": minimum_test}, "records": [{"id": record["id"], "sha256": digest(canonical(record))} for record in records]}
    manifest["datasetId"] = digest(canonical({"files": files, "groups": groups}))
    atomic_json(output / "manifest.json", manifest); return manifest

def verify_release(directory):
    directory = Path(directory); manifest = read_json(directory / "manifest.json")
    if manifest.get("status") != "ready": raise ValueError("Dataset release is blocked: approved data and all project-disjoint splits are required")
    for name, expected in manifest["files"].items():
        if name not in {f"{role}/{split}.jsonl" for role in ROLES for split in ("train", "eval", "test")}: raise ValueError("Invalid release member")
        if digest((directory / name).read_bytes()) != expected: raise ValueError("Dataset changed after release")
    return manifest

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inbox", default=str(Path(os.environ.get("PATCHRECALL_DATA_DIR", APP / ".patchrecall")) / "learning" / "inbox"))
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("status")
    imp = sub.add_parser("import"); imp.add_argument("source")
    app = sub.add_parser("approve"); app.add_argument("id"); app.add_argument("--by", required=True); app.add_argument("--license", required=True); app.add_argument("--independent-evidence", required=True); app.add_argument("--corrected-output")
    release = sub.add_parser("prepare"); release.add_argument("--output", required=True)
    args = parser.parse_args()
    if args.command == "import": result = import_records(args.source, args.inbox)
    elif args.command == "approve": result = approve(args.inbox, args.id, args.by, args.license, args.independent_evidence, read_json(args.corrected_output) if args.corrected_output else None)
    elif args.command == "prepare": result = prepare(args.inbox, args.output)
    else:
        records = [read_json(file) for file in Path(args.inbox).glob("*.json")]
        result = {"records": len(records), "quarantine": sum(record.get("disposition") == "quarantine" for record in records), "approved": sum(record.get("disposition") == "approved" for record in records), "automaticWeightUpdates": False}
    print(json.dumps(result, indent=2))
if __name__ == "__main__":
    try: main()
    except (ValueError, OSError, KeyError) as error: raise SystemExit(str(error))
