const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'before', 'manifest.json'), 'utf8'));
const original = new Set(manifest.filter(row => row.source === 'documents').map(row => row.file));
const restored = [];
for (const row of manifest.filter(row => row.source === 'b042' && !original.has(row.file))) {
  const destination = path.resolve(root, row.file);
  if (!destination.startsWith(root + path.sep) || !row.file.startsWith('patchrecall/')) throw new Error('Unexpected restoration target');
  if (fs.existsSync(destination)) throw new Error('A missing file was created concurrently: ' + row.file);
  const source = path.join(__dirname, 'before', 'b042', row.file);
  const bytes = fs.readFileSync(source);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== row.sha256) throw new Error('Backup hash mismatch: ' + row.file);
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.writeFileSync(destination, bytes, {flag:'wx'});
  restored.push(row.file);
}
fs.writeFileSync(path.join(__dirname, 'restored-files.json'), JSON.stringify(restored, null, 2));
console.log(JSON.stringify(restored, null, 2));
