const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'unslop-review', 'comparison');
const serversFile = path.join(output, 'servers.json');
const servers = JSON.parse(fs.readFileSync(serversFile, 'utf8'));
const data = path.join(output, 'data-3106');
const label = 'Documents - canonical project (Passes 0-6)';
const stdout = fs.openSync(path.join(output, 'server-3106.stdout.log'), 'a');
const stderr = fs.openSync(path.join(output, 'server-3106.stderr.log'), 'a');
const child = cp.spawn(process.execPath, [path.join(root, 'unslop-review', 'serve-compare.cjs'), root, '3106', label, data], {
  cwd: path.join(root, 'patchrecall'), detached: true, windowsHide: true, stdio: ['ignore', stdout, stderr],
});
child.unref(); fs.closeSync(stdout); fs.closeSync(stderr);
const current = { label, root, url: 'http://127.0.0.1:3106', pid: child.pid, data };
fs.writeFileSync(serversFile, JSON.stringify(servers.map(server => server.url === current.url ? current : server), null, 2));
console.log(JSON.stringify(current, null, 2));
