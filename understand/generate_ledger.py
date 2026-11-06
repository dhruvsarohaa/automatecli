import subprocess
import os

def main():
    sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    status_output = subprocess.check_output(['git', 'status', '--short'], text=True).strip()

    tracked = subprocess.check_output(['git', 'ls-files'], text=True).splitlines()
    status = subprocess.check_output(['git', 'status', '--porcelain', '-uall'], text=True).splitlines()
    untracked = [line[3:].strip() for line in status if line.startswith('?? ')]

    all_files = tracked + untracked

    special_dirs = [
        ('.git/', 'directory', 0, 'EXCLUDED', '-', '.git internal repository metadata'),
        ('patchrecall/node_modules/', 'directory', 0, 'EXCLUDED', '-', 'node_modules project dependencies'),
        ('patchrecall/.next/', 'directory', 0, 'EXCLUDED', '-', 'dist/build output (Next.js build cache)'),
        ('patchrecall/.engines/', 'directory', 0, 'EXCLUDED', '-', 'third-party engine installs (aider 0.86.2, graphiti 0.31.1, greptile 3.6.2)'),
        ('.patchrecall/', 'directory', 0, 'EXCLUDED', '-', 'runtime local state and backup data'),
        ('patchrecall/.patchrecall/', 'directory', 0, 'EXCLUDED', '-', 'runtime repositories, worktrees, runs, memory-journal data'),
        ('.playwright-mcp/', 'directory', 0, 'EXCLUDED', '-', 'browser automation console/session logs'),
    ]

    rows = []

    def get_lines(p):
        if not os.path.exists(p):
            return 0
        try:
            with open(p, 'r', encoding='utf-8', errors='ignore') as f:
                return len(f.readlines())
        except:
            return 0

    for p in all_files:
        p_clean = p.replace('\\', '/')
        ext = os.path.splitext(p_clean)[1].lower()
        is_excluded = False
        reason = '-'
        status = 'TODO'
        note_name = p_clean.replace('/', '-') + '.md'
        notes_file = f'understand/notes/{note_name}'
        lines = get_lines(p_clean)
        file_type = ext.lstrip('.') if ext else 'text'

        if ext in ['.png', '.jpg', '.jpeg', '.gif', '.ico']:
            is_excluded = True
            status = 'EXCLUDED'
            notes_file = '-'
            reason = 'binaries/images/fonts (UI screenshot / visual asset)'
            file_type = 'binary/image'
        elif p_clean == 'patchrecall/package-lock.json':
            is_excluded = True
            status = 'EXCLUDED'
            notes_file = '-'
            reason = 'lockfile (summarize dependencies only)'
            file_type = 'lockfile'
        elif p_clean.startswith('docs/analysis_v2/evidence/') and ext == '.txt':
            is_excluded = True
            status = 'EXCLUDED'
            notes_file = '-'
            reason = 'logs (captured command output)'
            file_type = 'log'
        
        rows.append({
            'path': p_clean,
            'type': file_type,
            'lines': lines,
            'status': status,
            'notes_file': notes_file,
            'reason': reason
        })

    def get_category(r):
        p = r['path']
        if r['status'] == 'EXCLUDED':
            return 7
        # 1: types/contracts
        if p in ['patchrecall/server/types.ts', 'patchrecall/server/engines/types.ts', 'patchrecall/next-env.d.ts']:
            return 1
        # 2: core logic
        if p.startswith('patchrecall/server/') and not p.startswith('patchrecall/server/engines/') and p not in ['patchrecall/server/api.ts', 'patchrecall/server/index.ts']:
            return 2
        if p == 'patchrecall/python/memory_bridge.py':
            return 2
        # 3: adapters / engines / api
        if p.startswith('patchrecall/server/engines/') or p in ['patchrecall/server/api.ts', 'patchrecall/server/index.ts']:
            return 3
        # 4: UI
        if p.startswith('patchrecall/src/'):
            return 4
        # 5: tests & evaluation
        if p.startswith('patchrecall/tests/') or p.startswith('evaluation/'):
            return 5
        # 6: scripts/config/docs
        return 6

    rows.sort(key=lambda r: (get_category(r), r['path']))

    content = []
    content.append('# Repository Inventory Ledger')
    content.append('')
    content.append(f'- **Git HEAD SHA**: `{sha}`')
    content.append('- **Git Status**:\n```\n' + status_output + '\n```')
    content.append('')

    excluded_count = len([r for r in rows if r['status'] == 'EXCLUDED']) + len(special_dirs)
    todo_count = len([r for r in rows if r['status'] == 'TODO'])
    total_count = len(rows) + len(special_dirs)

    content.append(f'**Summary**: TOTAL {total_count} | TODO {todo_count} | DONE 0 | IN_PROGRESS 0 | BLOCKED 0 | EXCLUDED {excluded_count}')
    content.append('')
    content.append('| path | type | lines | status | notes-file | reason-if-excluded |')
    content.append('|---|---|---|---|---|---|')

    for p, t, l, s, nf, r in special_dirs:
        content.append(f'| {p} | {t} | {l} | {s} | {nf} | {r} |')

    for r in rows:
        content.append(f'| {r["path"]} | {r["type"]} | {r["lines"]} | {r["status"]} | {r["notes_file"]} | {r["reason"]} |')

    with open('understand/LEDGER.md', 'w', encoding='utf-8') as f:
        f.write('\n'.join(content) + '\n')

    print(f'LEDGER.md created successfully. Total entries: {total_count}, TODO: {todo_count}, EXCLUDED: {excluded_count}')

if __name__ == '__main__':
    main()
