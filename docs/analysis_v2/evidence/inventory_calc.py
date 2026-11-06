import os

skip_dirs = {'node_modules', '.engines', '.next', '.git', '__pycache__', 'work', '.aider.tags.cache.v4', 'backups', 'test-results', '.patchrecall'}
skip_files = {'package-lock.json', 'results.json'}
skip_exts = {'.lock', '.pyc', '.png', '.ico', '.svg', '.woff', '.woff2', '.map'}

inventory = {}
total_files = 0
total_lines = 0

for root, dirs, files in os.walk('.'):
    dirs[:] = [d for d in dirs if d not in skip_dirs and not d.startswith('.next') and not d.startswith('.git')]
    rel_root = os.path.relpath(root, '.')
    if rel_root.startswith('work') or rel_root.startswith('.engines'):
        continue
    
    parts = rel_root.split(os.sep)
    if rel_root == '.':
        folder_key = '(root)'
    elif len(parts) == 1:
        folder_key = parts[0]
    else:
        folder_key = '/'.join(parts[:2])
    
    for f in files:
        if f in skip_files or f.endswith('.lock') or f.endswith('.log'):
            continue
        ext = os.path.splitext(f)[1].lower()
        if ext in skip_exts:
            continue
        filepath = os.path.join(root, f)
        try:
            with open(filepath, 'r', encoding='utf-8', errors='ignore') as fp:
                lines = sum(1 for _ in fp)
        except Exception:
            continue
        
        if folder_key not in inventory:
            inventory[folder_key] = {'files': 0, 'lines': 0}
        inventory[folder_key]['files'] += 1
        inventory[folder_key]['lines'] += lines
        total_files += 1
        total_lines += lines

print(f"Total files: {total_files}, Total lines: {total_lines}")
print("-" * 60)
for k in sorted(inventory.keys()):
    v = inventory[k]
    print(f"{k:32} | {v['files']:4} files | {v['lines']:6} lines")
