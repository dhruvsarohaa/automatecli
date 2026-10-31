const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'before/manifest.json'), 'utf8'));
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const missing = [], changedBackups = [];
const files = [...new Set(manifest.map(entry => entry.file))].sort().map(file => {
  const current = path.resolve(root, file);
  if (!current.startsWith(root + path.sep)) throw new Error('Snapshot path escaped the workspace.');
  if (!fs.existsSync(current)) { missing.push(file); return { file, missing: true }; }
  const before = {};
  for (const entry of manifest.filter(entry => entry.file === file)) {
    const snapshot = path.join(__dirname, 'before', entry.source, file);
    if (!fs.existsSync(snapshot) || digest(snapshot) !== entry.sha256) changedBackups.push({ source: entry.source, file });
    before[entry.source] = entry.sha256;
  }
  const sha256 = digest(current);
  return { file, before, current: sha256, matches: Object.entries(before).filter(([, hash]) => hash === sha256).map(([source]) => source) };
});
const originalStyles = fs.readFileSync(path.join(__dirname, 'before/documents/patchrecall/src/app/studio-workspace.css'), 'utf8').trimEnd();
const currentStyles = fs.readFileSync(path.join(root, 'patchrecall/src/app/studio-workspace.css'), 'utf8');
const report = {
  canonicalRoot: root,
  referenceRoot: 'C:/Users/dsaro/.codex/worktrees/b042/project-what-overlaps-with-your-idea-2',
  branch: cp.execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim(),
  checkedAt: new Date().toISOString(),
  snapshotEntries: manifest.length, canonicalFilesFromSnapshots: files.length,
  missing, changedBackups, retainsPasses0Through6Styles: currentStyles.startsWith(originalStyles), files,
};
fs.writeFileSync(path.join(__dirname, 'inventory.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ branch: report.branch, snapshotEntries: manifest.length, canonicalFilesFromSnapshots: files.length, missing, changedBackups, retainsPasses0Through6Styles: report.retainsPasses0Through6Styles }, null, 2));
if (missing.length || changedBackups.length || !report.retainsPasses0Through6Styles) process.exitCode = 1;
