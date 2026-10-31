const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const reference = 'C:/Users/dsaro/.codex/worktrees/b042/project-what-overlaps-with-your-idea-2';
const normalize = value => path.resolve(value).toLowerCase();
const targets = [
  { port: 3105, role: 'Original production server' },
  { port: 3106, role: 'Canonical Documents preview', expectedSource: root },
  { port: 3107, role: 'b042 reference preview', expectedSource: reference },
];

async function request(url, json = false) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), cache: 'no-store' });
  const body = json ? await response.json() : (await response.arrayBuffer(), undefined);
  return { status: response.status, body };
}

async function main() {
  const checks = await Promise.all(targets.map(async target => {
    const url = `http://127.0.0.1:${target.port}`;
    try {
      const [page, state, metadata] = await Promise.all([
        request(url),
        target.expectedSource ? request(`${url}/api/state/lightweight`) : null,
        target.expectedSource ? request(`${url}/__preview`, true) : null,
      ]);
      const sourceMatches = !target.expectedSource || normalize(metadata.body.source) === normalize(target.expectedSource);
      return {
        ...target, url, pageStatus: page.status,
        ...(state && { stateStatus: state.status }),
        ...(metadata && { metadataStatus: metadata.status, metadata: metadata.body, sourceMatches }),
        passed: page.status === 200 && (!state || state.status === 200) && (!metadata || metadata.status === 200) && sourceMatches,
      };
    } catch (error) {
      return { ...target, url, passed: false, error: error.message };
    }
  }));
  const result = { checkedAt: new Date().toISOString(), checks, passed: checks.every(check => check.passed) };
  fs.writeFileSync(path.join(__dirname, 'previews.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
