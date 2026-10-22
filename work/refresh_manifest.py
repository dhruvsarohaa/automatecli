import hashlib
import json
from pathlib import Path

workspace = Path(__file__).resolve().parent.parent
source = workspace / "patchrecall"
excluded = {"node_modules", ".engines", ".next", ".patchrecall", "test-results", "__pycache__", ".git"}
entries = []

def visit(directory):
    for target in sorted(directory.iterdir()):
        relative = target.relative_to(source)
        if target.is_symlink():
            continue
        if target.is_dir():
            if target.name in excluded or relative.as_posix() == ".impeccable/review":
                continue
            visit(target)
        elif target.name != ".env.local" and not target.name.endswith((".tsbuildinfo", ".pyc")):
            if target.name.startswith(".env") and target.name != ".env.example":
                continue
            entries.append({"path": relative.as_posix(), "sha256": hashlib.sha256(target.read_bytes()).hexdigest()})

visit(source)
output = workspace / "outputs" / "patchrecall-source-manifest.json"
output.write_text(json.dumps(entries, indent=2) + "\n", encoding="utf-8")
print(json.dumps({"files": len(entries), "manifest": str(output)}))
