# A14 cross-family judge sample (t/1333). No model call, no random-number library: anyone can redraw it.
#
#   python -X utf8 -I a14_sample.py <pilot-dir> --docs <id,id,...|@file>          -> <pilot-dir>/a14-sample.json
#   python -X utf8 -I a14_sample.py <pilot-dir> --docs <...> --check              -> redraw and compare (exit 1 on mismatch)
#
# Rule (amendment A14, applied to the 6-document common subset by the TL decision t/1269#12 and the list t/1269#13;
# A14's own text says "the 12 documents", the subset decision replaces that):
#   arms        baseline (key points only, A13), A, B. C is not sampled (same family as the Claude judge).
#   eligible    the claims the Gemini judge will be given: traceable, with at least one evidence id, and not rejected by
#               a hard check (status 'rejected' with a non-empty hard_check_failures). Unresolved claims are judged, so
#               they stay eligible.
#   allocation  N = min(80, eligible in the subset). Quota per document = N x eligible_d / eligible_total. Each document
#               gets floor(quota), raised to 1 where it has any eligible claim and capped at its eligible count. Seats
#               still free go one at a time to the largest remainder (ties: document id ascending) among documents with
#               room; if the floor of 1 overshot N, seats are taken back from the smallest remainder among documents
#               holding more than 1 (ties: document id descending).
#   order       within a document, ascending sha256('r5-a14-20261205:' + claim id) over UTF-8; the first k are taken.
# Output: the rule, the documents, and per arm the eligible and allocated counts per document, n, and the ids.
# content_sha256 is the sha256 of the canonical JSON of everything else (sorted keys, no spaces); the file's own
# sha256 (the figure posted on t/1269 before the run) is printed.
import argparse, hashlib, json, os, sys

PREFIX = 'r5-a14-20261205:'
TARGET = 80
ARMS = ('baseline', 'A', 'B')

def jl(p):
    with open(p, encoding='utf-8') as f: return [json.loads(l) for l in f if l.strip()]

def eligible(c, arm):
    if arm == 'baseline' and c.get('kind') != 'key_point': return False
    if not c.get('traceable') or not c.get('evidence'): return False
    return not (c.get('status') == 'rejected' and c.get('hard_check_failures'))

def order_key(cid): return hashlib.sha256((PREFIX + cid).encode('utf-8')).hexdigest()

def allocate(counts, target=TARGET):
    """counts: {doc: eligible}. Returns ({doc: seats}, N)."""
    docs = sorted(d for d, k in counts.items() if k > 0)
    total = sum(counts[d] for d in docs)
    n = min(target, total)
    if n == 0: return {d: 0 for d in counts}, 0
    quota = {d: n * counts[d] / total for d in docs}
    seats = {d: min(counts[d], max(1, int(quota[d]))) for d in docs}
    rem = {d: quota[d] - int(quota[d]) for d in docs}
    # Free seats: one per document per pass in largest-remainder order; a further pass only if seats are still free
    # (possible when a cap at the eligible count blocked a document).
    while sum(seats.values()) < n:
        for d in sorted((d for d in docs if seats[d] < counts[d]), key=lambda d: (-rem[d], d)):
            if sum(seats.values()) == n: break
            seats[d] += 1
    while sum(seats.values()) > n:
        d = sorted((d for d in docs if seats[d] > 1), key=lambda d: (rem[d], [-ord(ch) for ch in d]))[0]
        seats[d] -= 1
    return {**{d: 0 for d in counts}, **seats}, n

def draw(pilot, docs):
    out = {'rule': 'A14 on the common subset (t/1269#12, #13); see a14_sample.py header', 'prefix': PREFIX,
           'target_per_arm': TARGET, 'docs': sorted(docs), 'arms': {}}
    for arm in ARMS:
        claims = [c for c in jl(os.path.join(pilot, 'arms', arm, 'claims.jsonl')) if c['doc'] in docs and eligible(c, arm)]
        by = {d: sorted((c['id'] for c in claims if c['doc'] == d), key=order_key) for d in sorted(docs)}
        seats, n = allocate({d: len(v) for d, v in by.items()})
        ids = [cid for d in sorted(docs) for cid in by[d][:seats[d]]]
        out['arms'][arm] = {'eligible_by_doc': {d: len(v) for d, v in by.items()}, 'allocated_by_doc': seats,
                            'n': n, 'short_of_target': TARGET - n, 'ids': ids}
    out['content_sha256'] = content_sha(out)
    return out

def content_sha(obj):
    body = {k: v for k, v in obj.items() if k != 'content_sha256'}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf-8')).hexdigest()

def parse_docs(arg):
    if arg.startswith('@'):
        with open(arg[1:], encoding='utf-8') as f: return {l.strip() for l in f if l.strip()}
    return {d.strip() for d in arg.split(',') if d.strip()}

def main(argv):
    ap = argparse.ArgumentParser(description='A14 cross-family judge sample')
    ap.add_argument('pilot'); ap.add_argument('--docs', required=True); ap.add_argument('--check', action='store_true')
    a = ap.parse_args(argv)
    docs = parse_docs(a.docs)
    s = draw(a.pilot, docs)
    path = os.path.join(a.pilot, 'a14-sample.json')
    for arm, v in s['arms'].items():
        print(f"{arm}: n = {v['n']} of target {TARGET} over {len(docs)} documents" + (f" (SHORT by {v['short_of_target']}: fewer eligible claims)" if v['short_of_target'] else ''))
    if a.check:
        with open(path, encoding='utf-8') as f: old = json.load(f)
        ok = old.get('content_sha256') == s['content_sha256'] == content_sha(old)
        print('CHECK', 'MATCH' if ok else 'MISMATCH', s['content_sha256'])
        return 0 if ok else 1
    text = json.dumps(s, indent=1, ensure_ascii=False) + '\n'
    with open(path, 'w', encoding='utf-8', newline='\n') as f: f.write(text)
    print('wrote', path, 'content_sha256', s['content_sha256'], 'file sha256', hashlib.sha256(text.encode('utf-8')).hexdigest())
    return 0

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
