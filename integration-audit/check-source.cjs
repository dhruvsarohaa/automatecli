const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const root = path.resolve(__dirname, '..');
const options = { cwd: root, encoding: 'utf8', windowsHide: true };
const diff = cp.spawnSync('git', ['diff', '--check'], options);
fs.writeFileSync(path.join(__dirname, 'diff-check.log'), (diff.stdout || '') + (diff.stderr || ''));
const markers = cp.spawnSync('rg', [
  '-n', '^(<<<<<<< |=======$|>>>>>>> )',
  'patchrecall/server', 'patchrecall/src', 'patchrecall/tests', 'patchrecall/python', 'patchrecall/models',
  '-g', '*.ts', '-g', '*.tsx', '-g', '*.py', '-g', '*.css',
], options);

// Preserve generated evidence text in UTF-8 rather than PowerShell's UTF-16 redirection format.
const normalizedLogs = [];
for (const name of ['full-tests.log', 'focused-tests.log', 'consolidation-tests.log', 'phase-layout-tests.log', 'ui-check.log', 'final-build.log']) {
  const file = path.join(__dirname, name);
  if (!fs.existsSync(file)) continue;
  const bytes = fs.readFileSync(file);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    fs.writeFileSync(file, bytes.subarray(2).toString('utf16le'), 'utf8');
    normalizedLogs.push(name);
  }
}

const previousFailure = path.join(__dirname, 'ui/browser/failure.json');
const validationFile = path.join(__dirname, 'ui/browser/validation.json');
let archivedFailure;
if (fs.existsSync(previousFailure) && fs.existsSync(validationFile)) {
  const validation = JSON.parse(fs.readFileSync(validationFile, 'utf8'));
  if (validation.captures === 308 && !validation.errors.length && !validation.unknown.length && !validation.phaseLayout.problems.length && validation.copy.compactWorkbenchStatus) {
    archivedFailure = `failure-earlier-${Math.round(fs.statSync(previousFailure).mtimeMs)}.json`;
    fs.renameSync(previousFailure, path.join(__dirname, 'ui/browser', archivedFailure));
  }
}

const result = {
  checkedAt: new Date().toISOString(),
  diffCheck: { exitCode: diff.status, passed: diff.status === 0, error: diff.error?.message },
  conflictMarkers: { exitCode: markers.status, passed: markers.status === 1 && !markers.stdout, matches: markers.stdout || '', error: markers.error?.message },
  normalizedLogs, archivedFailure,
};
result.passed = result.diffCheck.passed && result.conflictMarkers.passed;
fs.writeFileSync(path.join(__dirname, 'source-checks.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
if (!result.passed) process.exitCode = 1;
