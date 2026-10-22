import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

workspace = Path(__file__).resolve().parent.parent
source = workspace / "patchrecall"
output = workspace / "outputs"
manifest_path = output / "patchrecall-source-manifest.json"
manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
archive_path = output / "patchrecall-source.zip"
for entry in manifest:
    target = (source / entry["path"]).resolve()
    if not target.is_relative_to(source.resolve()):
        raise ValueError("Source path escaped the application directory")
    if hashlib.sha256(target.read_bytes()).hexdigest() != entry["sha256"]:
        raise ValueError(f"Source changed after manifest: {entry['path']}")
with ZipFile(archive_path, "w", ZIP_DEFLATED) as archive:
    for entry in manifest:
        archive.write(source / entry["path"], "patchrecall/" + entry["path"])
    for report in ["repository-audit.md", "patchrecall-verification.md", "patchrecall-source-manifest.json"]:
        archive.write(output / report, "outputs/" + report)
with ZipFile(archive_path) as archive:
    assert archive.testzip() is None
    assert not any(".env.local" in name or "node_modules" in name or ".engines/" in name or ".patchrecall/" in name for name in archive.namelist())
    print(json.dumps({"archive": str(archive_path), "entries": len(archive.namelist()), "bytes": archive_path.stat().st_size, "credential_files": 0}))
