# r5 judge gate harness (spec 7.2). Two modes, no model call in either.
#   python -I gate.py make claims.jsonl out.json   claims.jsonl: one {"claim":..., "evidence":...} per line
#       -> out.json holds the items to judge (each mutation expects 'fail', each paraphrase 'accept'), with ids.
#   python -I gate.py score out.json verdicts.json  verdicts.json: {"<id>": "accept" | "fail", ...} from the judge run
#       -> prints counts, rates and Wilson 95% lower bounds per type and overall, and PASS/FAIL against the spec rule:
#          fail rate on mutations >= 0.95 AND accept rate on paraphrases >= 0.90 (stipulated, spec 7.2).
# Statistic provenance: every rate prints its count. The pass rule also requires at least 100 mutations and 30 paraphrases
# judged, and at least 5 of the mutation types represented (a gate that tested one error type is not a gate).
import json, math, os, sys, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # python -I does not put the script's folder on the path
from mutate import build

def wilson_lower(k, n, z=1.96):
    if n == 0:
        return 0.0
    p = k / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return (c - m) / d

def make(claims_path, out_path):
    items = [json.loads(l) for l in open(claims_path, encoding='utf-8') if l.strip()]
    b = build(items)
    json.dump(b, open(out_path, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
    print(f"{len(items)} claims -> {len(b['mutations'])} mutations, {len(b['paraphrases'])} paraphrases; skipped per mutator: {b['skipped']}")

def score(items_path, verdict_path):
    b = json.load(open(items_path, encoding='utf-8'))
    v = json.load(open(verdict_path, encoding='utf-8'))
    per = collections.defaultdict(lambda: [0, 0])  # type -> [correct, judged]
    missing = 0
    for it in b['mutations'] + b['paraphrases']:
        got = v.get(it['id'])
        if got not in ('accept', 'fail'):
            missing += 1
            continue
        per[it['type']][1] += 1
        per[it['type']][0] += (got == it['expected'])
    mut = [(t, c, n) for t, (c, n) in per.items() if t != 'paraphrase']
    mk, mn = sum(c for _, c, _ in mut), sum(n for _, _, n in mut)
    pk, pn = per['paraphrase'] if 'paraphrase' in per else (0, 0)
    print(f'unjudged items (no verdict): {missing}')
    for t, (c, n) in sorted(per.items()):
        print(f'  {t:32s} {c}/{n}  {c / n:.3f}  lower95 {wilson_lower(c, n):.3f}')
    print(f'mutations failed correctly: {mk}/{mn} = {mk / mn if mn else 0:.3f} (lower95 {wilson_lower(mk, mn):.3f}); rule >= 0.95')
    print(f'paraphrases accepted:       {pk}/{pn} = {pk / pn if pn else 0:.3f} (lower95 {wilson_lower(pk, pn):.3f}); rule >= 0.90')
    ok = (mn >= 100 and pn >= 30 and len(mut) >= 5 and mn and pn and mk / mn >= 0.95 and pk / pn >= 0.90)
    print('GATE', 'PASS' if ok else 'FAIL', f'(mutations judged {mn}, paraphrases judged {pn}, mutation types {len(mut)})')
    return 0 if ok else 1

if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == 'make':
        make(sys.argv[2], sys.argv[3])
    elif len(sys.argv) == 4 and sys.argv[1] == 'score':
        sys.exit(score(sys.argv[2], sys.argv[3]))
    else:
        print(__doc__); sys.exit(2)
