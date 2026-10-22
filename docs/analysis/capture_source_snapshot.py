"""Read-only source/archive fingerprint; never reads .env.local or runtime state."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

workspace = Path(__file__).resolve().parents[2]
app = workspace / "patchrecall"
manifest_path = workspace / "outputs/patchrecall-source-manifest.json"
manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))


def fingerprint(path):
    raw = path.read_bytes()
    return {"path": path.relative_to(workspace).as_posix(), "sha256": hashlib.sha256(raw).hexdigest(),
            "bytes": len(raw), "lines": len(raw.decode("utf-8-sig").splitlines())}


source = []
for item in manifest:
    path = (app / item["path"]).resolve()
    assert path.is_relative_to(app.resolve())
    assert not any(part in {".env.local", ".patchrecall", "node_modules", ".engines"} for part in path.relative_to(app).parts)
    current = fingerprint(path)
    current["matches_distribution_manifest"] = current["sha256"] == item["sha256"]
    source.append(current)

audit_files = [fingerprint(workspace / "docs/analysis" / name) for name in [
    "00_progress.md", "01_inventory.md", "02_file_reference.md", "03_connections.md", "04_workflow_trace.md",
    "05_models_and_engines.md", "06_state_and_memory.md", "07_quality_and_risks.md", "08_executive_summary.md"]]
contracts = [fingerprint(app / path) for path in [
    ".engines/graphiti/Lib/site-packages/graphiti_core/graphiti.py",
    ".engines/graphiti/Lib/site-packages/graphiti_core/nodes.py",
    ".engines/graphiti/Lib/site-packages/graphiti_core-0.31.1.dist-info/METADATA",
    ".engines/aider/Lib/site-packages/aider/args.py",
    ".engines/aider/Lib/site-packages/aider/main.py"]]
archives = []
for name in ["automatecli-source.zip", "patchrecall-source.zip"]:
    path = workspace / "outputs" / name
    with ZipFile(path) as archive:
        forbidden = [name for name in archive.namelist() if any(token in name for token in [
            ".env.local", "node_modules/", ".engines/", ".patchrecall/", "test-results/", ".impeccable/review/", "__pycache__/"])]
        archives.append({"path": path.relative_to(workspace).as_posix(), "integrity_ok": archive.testzip() is None,
                         "entries": len(archive.namelist()), "forbidden_paths": forbidden,
                         "current_source_matches": all(hashlib.sha256(archive.read("patchrecall/" + item["path"])).hexdigest() == item["sha256"] for item in manifest),
                         "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})

snapshot = {"review_date_local": "2026-10-22", "timezone": "Asia/Kolkata",
            "scope": "45 manifest-listed application files; two packaging scripts; nine original audit documents; five selected installed dependency contract files; two existing archives",
            "source_files": source, "support_scripts": [fingerprint(workspace / "work" / name) for name in ["package_source.py", "refresh_manifest.py"]],
            "original_gemini_documents": audit_files, "installed_contract_files": contracts, "archives": archives,
            "all_application_hashes_match_manifest": all(item["matches_distribution_manifest"] for item in source),
            "private_credentials_or_live_state_read": False}
Path(__file__).with_name("source_snapshot.json").write_text(json.dumps(snapshot, indent=2) + "\n", encoding="utf-8")
assert snapshot["all_application_hashes_match_manifest"]
assert all(item["integrity_ok"] and item["current_source_matches"] and not item["forbidden_paths"] for item in archives)
print(json.dumps({"source_files": len(source), "application_unchanged_from_manifest": True,
                  "original_audit_documents": len(audit_files), "archives_checked": len(archives), "checks": "passed"}))
