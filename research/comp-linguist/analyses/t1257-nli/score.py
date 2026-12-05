# t/1286 (R13 step 1a): local NLI entailment vs the t/1129 labels, plus a census on stored key points.
# Follows PLAN.md (committed ef622a81a before any score existed). Local only, no API call.
# Usage: python -X utf8 score.py <repo-root> <data-root> [--labelled-only]
import json, glob, os, sys, random, collections, importlib.util
import numpy as np

ROOT, DATA = sys.argv[1], sys.argv[2]
LABELLED_ONLY = '--labelled-only' in sys.argv
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'scoring')
T1129 = os.path.join(ROOT, 'research/comp-linguist/analyses/t1129')
SEED, B = 1286, 2000
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'

def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m

pins = load_mod('embed_model_pins', os.path.join(ROOT, 'scripts/embed_model_pins.py'))

# first_sentence exactly as in t1129/s1_sample.py (copied, since that file runs on import)
import re
ABBR = re.compile(r'(?:\bU\.S|\bU\.K|\bU\.N|\be\.g|\bi\.e|\betc|\bvs|\bDr|\bMr|\bMrs|\bMs|\bInc|\bCorp|\bCo|\bLtd|\bFig|\bal|\bNo|\bSt|\bSec|\bArt|\bCh|\bp|\bpp|\bProf|\bSen|\bRep|\bGov|\bJr|\bSr|\bU\.S\.C|\b[A-Z])$')
def first_sentence(t):
    t = t.strip()
    for m in re.finditer(r'[.!?]["”’)\]]*\s+(?=[A-Z“"\(])', t):
        before = t[:m.start()+1]
        if t[m.start()] == '.' and ABBR.search(before[:-1]): continue
        return t[:m.start()+1].strip()
    return t

def jl(p): return [json.loads(l) for l in open(p, encoding='utf-8') if l.strip()]
def rows(p): return json.load(open(p, encoding='utf-8'))['rows']
LAB = os.path.join(OUT, 'labels')

# ---- labelled pairs ----
items = []
sev = {r['id']: r['severity'] for r in jl(os.path.join(LAB, 's1.severity.jsonl'))}
lab = {r['id']: r['label'] for r in jl(os.path.join(LAB, 's1.labels.jsonl'))}
for r in rows(os.path.join(T1129, 'key.json')):
    l = lab[r['id']]
    lab3 = 'supported' if l == 'supported' else ('non-claim' if l == 'non-claim' else sev.get(r['id'], 'material'))
    items.append(dict(src='s1', id=r['id'], doc=r['doc'], s1=r['s1'], spans=r['spans'], label=lab3))
for src, keyp, labf in (('prompt-test', 'prompt-test/key.json', 'prompt-test'), ('b-run', 'b-run/key-b.json', 'b-run'), ('c2', 'c2-run/key-c2.json', 'c2-run')):
    lab = {r['id']: r['label'] for r in jl(os.path.join(LAB, labf + '.labels.jsonl'))}
    for r in rows(os.path.join(T1129, keyp)):
        if src == 'c2' and r.get('arm') == 'anchor': continue
        items.append(dict(src=src, id=r['id'], doc=r['doc'], s1=r['s1'], spans=r['spans'], label=lab[r['id']], arm=r.get('arm')))

model = pins.load_cross_encoder('cross-encoder/nli-deberta-v3-small', max_length=512)
print('model', getattr(model, 'resolved_revision', None), file=sys.stderr)
tok = model.tokenizer
def softmax(z): z = z - z.max(axis=1, keepdims=True); e = np.exp(z); return e / e.sum(axis=1, keepdims=True)
def score(pairs, bs=32):
    if not pairs: return np.zeros((0, 3))
    return softmax(np.asarray(model.predict(pairs, batch_size=bs, convert_to_numpy=True, apply_softmax=False)))
def truncated(prem, hyp): return len(tok(prem, hyp)['input_ids']) > 512

P = score([(' '.join(it['spans']), it['s1']) for it in items])
for it, p in zip(items, P):
    it['p_con'], it['p_ent'], it['p_neu'] = map(float, p)
    it['trunc'] = truncated(' '.join(it['spans']), it['s1'])
    if len(it['spans']) > 1:
        ps = score([(s, it['s1']) for s in it['spans']])
        it['min_span_overreach'] = float((1 - ps[:, 1]).min())

def auc(y, s):
    y = np.asarray(y); s = np.asarray(s); pos = s[y == 1]; neg = s[y == 0]
    if len(pos) == 0 or len(neg) == 0: return float('nan')
    from scipy.stats import rankdata
    r = rankdata(np.concatenate([pos, neg]))
    return float((r[:len(pos)].sum() - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg)))

def boot(sel, key, rule):
    data = [(it['doc'], rule(it), key(it)) for it in sel if rule(it) is not None and key(it) is not None]
    y = [d[1] for d in data]; s = [d[2] for d in data]
    by = collections.defaultdict(list)
    for d in data: by[d[0]].append(d)
    docs = sorted(by); rnd = random.Random(SEED); vals = []
    for _ in range(B):
        samp = [x for _d in (rnd.choice(docs) for _ in docs) for x in by[_d]]
        a = auc([x[1] for x in samp], [x[2] for x in samp])
        if a == a: vals.append(a)
    lo, hi = (np.percentile(vals, [2.5, 97.5]) if vals else (float('nan'),) * 2)
    return dict(auc=auc(y, s), lo=float(lo), hi=float(hi), n_pos=int(sum(y)), n_neg=int(len(y) - sum(y)), n_docs=len(docs), n_boot_valid=len(vals))

primary = lambda it: 1 if it['label'] == 'material' else (0 if it['label'] == 'supported' else None)
secondary = lambda it: 1 if it['label'] == 'material' else (0 if it['label'] in ('supported', 'detail-only') else None)
over = lambda it: 1 - it['p_ent']
res = {}
res['label_counts'] = {s: dict(collections.Counter(it['label'] for it in items if it['src'] == s)) for s in ('s1', 'prompt-test', 'b-run', 'c2')}
res['n_items'] = len(items); res['n_truncated'] = sum(it['trunc'] for it in items)
res['primary'] = boot(items, over, primary)
res['primary']['useful'] = bool(res['primary']['auc'] >= 0.75 and res['primary']['lo'] > 0.65)
res['primary']['non_degenerate'] = bool(res['primary']['n_pos'] >= 20 and res['primary']['n_neg'] >= 20)
res['secondary_detail_as_negative'] = boot(items, over, secondary)
res['p_contradiction'] = boot(items, lambda it: it['p_con'], primary)
res['min_span_multi_only'] = boot([it for it in items if 'min_span_overreach' in it], lambda it: it.get('min_span_overreach'), primary)
res['single_span_score_on_multi_only'] = boot([it for it in items if 'min_span_overreach' in it], over, primary)
res['per_source'] = {s: boot([it for it in items if it['src'] == s], over, primary) for s in ('s1', 'prompt-test', 'b-run', 'c2')}
res['score_by_label'] = {l: dict(n=len(v), median_p_ent=float(np.median(v)), q25=float(np.percentile(v, 25)), q75=float(np.percentile(v, 75)))
                         for l in ('supported', 'detail-only', 'material') for v in [[it['p_ent'] for it in items if it['label'] == l]] if v}
# DEVIATION from PLAN.md (found after the registered run): prompt-test and b-run share 18 identical
# (sentence 1, quote) pairs (their 'cur' arms). Registered primary is kept; this is a sensitivity check.
seen, dedup, dups = set(), [], []
for it in items:
    k = (it['s1'].strip(), ' '.join(it['spans']).strip())
    if k in seen: dups.append(it); continue
    seen.add(k); dedup.append(it)
first = {}
for it in items: first.setdefault((it['s1'].strip(), ' '.join(it['spans']).strip()), it)
pairs_lab = [(first[(d['s1'].strip(), ' '.join(d['spans']).strip())]['label'], d['label']) for d in dups]
res['deviation_dedup'] = dict(n_duplicate_items_dropped=len(dups), relabel_agreement=f"{sum(a == b for a, b in pairs_lab)}/{len(pairs_lab)}",
                              primary=boot(dedup, over, primary))
os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, 'pairs.jsonl'), 'w', encoding='utf-8') as f:
    for it in items: f.write(json.dumps(it, ensure_ascii=False) + '\n')
json.dump(res, open(os.path.join(OUT, 'labelled-result.json'), 'w', encoding='utf-8'), indent=1)
print(json.dumps(res, indent=1))
if LABELLED_ONLY: sys.exit()

# ---- census on stored key points ----
pop = []
for f in sorted(glob.glob(os.path.join(DATA, 'summaries', '*.json'))):
    d = json.load(open(f, encoding='utf-8'))
    for pov, v in (d.get('pov_summaries') or {}).items():
        for i, kp in enumerate(v.get('key_points', []) or []):
            vb, pt = kp.get('verbatim'), kp.get('point')
            if not vb or not pt: continue
            spans = vb if isinstance(vb, list) else [vb]
            pop.append(dict(doc=d['doc_id'], camp=pov, kp=i, prem=' '.join(map(str, spans)), s1=first_sentence(pt), ec=kp.get('extraction_confidence')))
print('census', len(pop), file=sys.stderr)
PP = score([(r['prem'], r['s1']) for r in pop], bs=64)
q = lambda a: {str(k): float(v) for k, v in zip((5, 25, 50, 75, 95), np.percentile(a, [5, 25, 50, 75, 95]))}
cen = dict(n=len(pop), overall={n: q(PP[:, i]) for i, n in ((1, 'p_ent'), (0, 'p_con'), (2, 'p_neu'))},
           argmax=dict(collections.Counter(['contradiction', 'entailment', 'neutral'][j] for j in PP.argmax(1))))
cen['per_camp'] = {c: dict(n=int(m.sum()), p_ent=q(PP[m, 1])) for c in sorted({r['camp'] for r in pop}) for m in [np.array([r['camp'] == c for r in pop])]}
ec = [(r['ec'], p) for r, p in zip(pop, PP[:, 1]) if isinstance(r['ec'], (int, float))]
from scipy.stats import spearmanr
rho = spearmanr([e for e, _ in ec], [p for _, p in ec])
cen['extraction_confidence_spearman'] = dict(n=len(ec), rho=float(rho.correlation), distinct_ec_values=len({e for e, _ in ec}))
json.dump(cen, open(os.path.join(OUT, 'corpus-quantiles.json'), 'w', encoding='utf-8'), indent=1)
print(json.dumps(cen, indent=1))
