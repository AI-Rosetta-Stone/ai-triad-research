# t/1285: why does the quote guard drop these 32 stored quotes? Read-only, no model call.
# For each DROPPED row of C:/tmp/t1249/remainder2.json: align the repaired quote ('new') to its source
# snapshot by word 4-gram anchors, take the source window between the first and last anchor, and list
# the word-level differences (difflib opcodes). Output: scoring/drops.md for classification by hand.
# Usage: python -X utf8 -I diff_drops.py <remainder2.json> <sources-root> <out.md>
import json, re, sys, difflib, collections

REM, SRC, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
# The cp437 misreadings seen in t/1249 (approximation of Repair-SnapshotMojibake, for alignment only).
FIX = {'\u00c6': '\u2019', '\u00f4': '\u201c', '\u00f6': '\u201d', '\u00f9': '\u2014', '\u00fa': '\u2013', '\u00ae': '\u2018'}
def repair(t): return ''.join(FIX.get(c, c) for c in t)
W = re.compile(r"[A-Za-z0-9]+")
def words(t): return [(m.group(0).lower(), m.start(), m.end()) for m in W.finditer(t)]

rows = [r for r in json.load(open(REM, encoding='utf-8')) if r['guard'] == 'dropped']
cache, out = {}, []
for n, r in enumerate(rows, 1):
    if r['doc'] not in cache:
        try: cache[r['doc']] = repair(open(f"{SRC}/{r['doc']}/snapshot.md", encoding='utf-8', errors='replace').read())
        except FileNotFoundError: cache[r['doc']] = None
    src = cache[r['doc']]
    q = r['new']; qw = words(q)
    head = f"## D{n:02d} {r['doc']} {r['pov']} kp{r['kp']} span{r['span']} field={r.get('field', 'verbatim')} guard_cov={r.get('guard_coverage')}"
    out += [head, '', f'QUOTE: {q}', '']
    if src is None: out += ['NO SNAPSHOT', '']; continue
    sw = words(src)
    idx = collections.defaultdict(list)
    for i in range(len(sw) - 3): idx[tuple(w for w, _, _ in sw[i:i + 4])].append(i)
    hits = []
    for j in range(len(qw) - 3):
        for i in idx.get(tuple(w for w, _, _ in qw[j:j + 4]), []): hits.append((i, j))
    if not hits: out += ['NO 4-GRAM ANCHOR IN SOURCE', '']; continue
    # Cluster anchors by offset i - j; take the densest cluster, then the window it spans.
    best = collections.Counter((i - j) // 40 for i, j in hits).most_common(1)[0][0]
    cl = [(i, j) for i, j in hits if (i - j) // 40 == best]
    lo = max(0, min(i for i, _ in cl) - min(j for _, j in cl) - 3)
    hi = min(len(sw), max(i for i, _ in cl) + (len(qw) - max(j for _, j in cl)) + 3)
    win = sw[lo:hi]
    a = [w for w, _, _ in qw]; b = [w for w, _, _ in win]
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    matched = sum(bl.size for bl in sm.get_matching_blocks())
    out += [f'WORDS matched {matched}/{len(a)} ({matched / max(1, len(a)):.2f}); anchors {len(cl)}/{max(1, len(qw) - 3)}', '']
    out += ['SOURCE WINDOW: ' + src[win[0][1]:win[-1][2]].replace('\n', ' \u23ce ')[:1500], '']
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == 'equal': continue
        qs = ' '.join(a[i1:i2]); ss = ' '.join(b[j1:j2])
        if op == 'delete' and i1 == 0 or op == 'insert' and j1 == 0 or op == 'insert' and j2 == len(b): continue
        out.append(f'- {op}: quote [{qs[:200]}] vs source [{ss[:200]}]')
    out.append('')
text = re.sub(r'[\x00-\x08\x0b-\x1f\x7f]', lambda m: f'\\x{ord(m.group(0)):02x}', '\n'.join(out))  # snapshot form feeds etc. (t/128)
open(OUT, 'w', encoding='utf-8', newline='\n').write(text)
print(len(rows), 'rows written to', OUT)
