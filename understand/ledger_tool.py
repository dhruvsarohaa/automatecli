import sys
import os
import re

LEDGER_PATH = 'understand/LEDGER.md'

def get_stats():
    with open(LEDGER_PATH, 'r', encoding='utf-8') as f:
        lines = f.readlines()
    
    total = 0
    done = 0
    todo = 0
    in_prog = 0
    blocked = 0
    excluded = 0
    
    for line in lines:
        if line.startswith('| ') and not line.startswith('| path ') and not line.startswith('|---'):
            parts = [p.strip() for p in line.split('|')[1:-1]]
            if len(parts) >= 6:
                total += 1
                status = parts[3]
                if status == 'DONE':
                    done += 1
                elif status == 'TODO':
                    todo += 1
                elif status == 'IN_PROGRESS':
                    in_prog += 1
                elif status == 'BLOCKED':
                    blocked += 1
                elif status == 'EXCLUDED':
                    excluded += 1
                    
    return {'total': total, 'done': done, 'todo': todo, 'in_prog': in_prog, 'blocked': blocked, 'excluded': excluded}

def update_summary():
    stats = get_stats()
    summary_str = f"**Summary**: TOTAL {stats['total']} | TODO {stats['todo']} | DONE {stats['done']} | IN_PROGRESS {stats['in_prog']} | BLOCKED {stats['blocked']} | EXCLUDED {stats['excluded']}"
    with open(LEDGER_PATH, 'r', encoding='utf-8') as f:
        content = f.read()
    content = re.sub(r'\*\*Summary\*\*: [^\n]+', summary_str, content)
    with open(LEDGER_PATH, 'w', encoding='utf-8') as f:
        f.write(content)
    return stats

def mark_done(filepath):
    note_name = filepath.replace('/', '-') + '.md'
    note_path = os.path.join('understand', 'notes', note_name)
    if not os.path.exists(note_path):
        raise FileNotFoundError(f"Notes file {note_path} does not exist for {filepath}")
    
    with open(LEDGER_PATH, 'r', encoding='utf-8') as f:
        lines = f.readlines()
    
    found = False
    new_lines = []
    for line in lines:
        if line.startswith(f'| {filepath} |'):
            found = True
            parts = [p.strip() for p in line.split('|')[1:-1]]
            parts[3] = 'DONE'
            new_lines.append(f"| {' | '.join(parts)} |\n")
        else:
            new_lines.append(line)
            
    if not found:
        raise ValueError(f"File {filepath} not found in LEDGER.md")
        
    with open(LEDGER_PATH, 'w', encoding='utf-8') as f:
        f.writelines(new_lines)
        
    stats = update_summary()
    print(f"DONE {stats['done']} / TOTAL {stats['total']} (EXCLUDED {stats['excluded']}) - marked {filepath}")

def get_next_todo(n=10):
    with open(LEDGER_PATH, 'r', encoding='utf-8') as f:
        lines = f.readlines()
    todos = []
    for line in lines:
        if line.startswith('| ') and not line.startswith('| path ') and not line.startswith('|---'):
            parts = [p.strip() for p in line.split('|')[1:-1]]
            if len(parts) >= 6 and parts[3] == 'TODO':
                todos.append((parts[0], parts[1], int(parts[2]), parts[4]))
                if len(todos) >= n:
                    break
    return todos

if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'status'
    if cmd == 'status':
        stats = update_summary()
        print(f"DONE {stats['done']} / TOTAL {stats['total']} (EXCLUDED {stats['excluded']}) | TODO {stats['todo']}")
    elif cmd == 'next':
        n = int(sys.argv[2]) if len(sys.argv) > 2 else 10
        todos = get_next_todo(n)
        for t in todos:
            print(f"{t[0]} ({t[1]}, {t[2]} lines) -> {t[3]}")
    elif cmd == 'done':
        mark_done(sys.argv[2])
