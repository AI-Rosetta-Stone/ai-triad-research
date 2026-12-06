# t/1350 (R13 step 1b): local NLI checker vs the r5 pilot judge verdicts.
# Follows judge/PLAN.md (committed 0a3f2b69f before any score existed). Local only, no API call, $0.
# Usage: python -X utf8 score_judge.py <repo-root> <pilot-copy-dir>
# Writes judge/scoring/{items-scored.jsonl,result.json}. report.md is written by hand from result.json.
import collections
import importlib.util
import json
import math
import os
import random
import sys

import numpy as np
from scipy.stats import rankdata

ROOT, PILOT = sys.argv[1], sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'scoring')
SEED, B = 1257, 2000
PRIMARY_ARMS = ('A', 'B', 'C')
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'


def load_json(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ---- items and verdicts ----
items, seen, dup_removed, conflicts = [], {}, collections.Counter(), []
for arm in ('baseline',) + PRIMARY_ARMS:
    adir = os.path.join(PILOT, 'arms', arm)
    gem = load_json(os.path.join(adir, 'verdicts-detail.json'))
    cpath = os.path.join(adir, 'cross', 'verdicts-detail.json')
    cla = load_json(cpath) if os.path.exists(cpath) else {}
    for it in load_json(os.path.join(adir, 'judge-items.json'))['mutations']:
        g = gem.get(it['id'], {})
        c = cla.get(it['id'])
        row = dict(id=it['id'], arm=arm, doc=it['window'].split(':')[0], window=it['window'],
                   n_seg=len(it['evidence']), gem=g.get('verdict'), gem_label=g.get('label'),
                   gem_cached=g.get('cached'), cla=(c or {}).get('verdict'), cla_label=(c or {}).get('label'),
                   claim=it['claim'], segs=[e['text'] for e in it['evidence']])
        if arm in PRIMARY_ARMS:
            key = (it['claim'], tuple(row['segs']))
            if key in seen:
                first = seen[key]
                dup_removed[arm] += 1
                if first['gem'] != row['gem']:
                    conflicts.append([first['id'], row['id'], first['gem'], row['gem']])
                    first['conflict'] = True
                continue
            seen[key] = row
        items.append(row)

# ---- model ----
pins = load_mod('embed_model_pins', os.path.join(ROOT, 'scripts/embed_model_pins.py'))
model = pins.load_cross_encoder('cross-encoder/nli-deberta-v3-small', max_length=512)
revision = getattr(model, 'resolved_revision', None)
print('model revision', revision, file=sys.stderr)
tok = model.tokenizer


def softmax(z):
    z = z - z.max(axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True)


def predict(pairs, bs=32):
    if not pairs:
        return np.zeros((0, 3))
    return softmax(np.asarray(model.predict(pairs, batch_size=bs, convert_to_numpy=True, apply_softmax=False)))


P = predict([(' '.join(r['segs']), r['claim']) for r in items])
for r, p in zip(items, P):
    r['p_con'], r['p_ent'], r['p_neu'] = map(float, p)
    r['score'] = 1.0 - r['p_ent']
    r['trunc'] = len(tok(' '.join(r['segs']), r['claim'])['input_ids']) > 512
multi = [r for r in items if r['n_seg'] > 1]
flat = [(s, r['claim']) for r in multi for s in r['segs']]
PS = predict(flat)
i = 0
for r in multi:
    k = r['n_seg']
    r['min_seg_score'] = float((1.0 - PS[i:i + k, 1]).min())
    i += k


# ---- statistics ----
def auc(y, s):
    y, s = np.asarray(y), np.asarray(s)
    pos, neg = s[y == 1], s[y == 0]
    if len(pos) == 0 or len(neg) == 0:
        return float('nan')
    rk = rankdata(np.concatenate([pos, neg]))
    return float((rk[:len(pos)].sum() - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg)))


def wilson(k, n, z=1.96):
    if n == 0:
        return [float('nan'), float('nan')]
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [max(0.0, c - h), min(1.0, c + h)]


def clopper(k, n):
    from scipy.stats import beta
    if n == 0:
        return [float('nan'), float('nan')]
    lo = 0.0 if k == 0 else float(beta.ppf(0.025, k, n - k + 1))
    hi = 1.0 if k == n else float(beta.ppf(0.975, k + 1, n - k))
    return [lo, hi]


def boot_auc(data, cluster):
    """data: list of (cluster_key, y, s). Percentile CI resampling clusters."""
    by = collections.defaultdict(list)
    for d in data:
        by[cluster(d)].append(d)
    keys = sorted(by)
    rnd = random.Random(SEED)
    vals = []
    for _ in range(B):
        samp = [d for _k in range(len(keys)) for d in by[keys[rnd.randrange(len(keys))]]]
        a = auc([d[1] for d in samp], [d[2] for d in samp])
        if not math.isnan(a):
            vals.append(a)
    vals.sort()
    if not vals:
        return dict(ci=[float('nan')] * 2, n_clusters=len(keys), n_valid_resamples=0)
    return dict(ci=[vals[int(0.025 * len(vals))], vals[int(0.975 * len(vals)) - 1]],
                n_clusters=len(keys), n_valid_resamples=len(vals))


def agreement(rows, ref, thr=0.5):
    """ref(row) -> 1 fail / 0 accept / None. NLI fail when p_ent < thr."""
    pairs = [(ref(r), 1 if r['p_ent'] < thr else 0) for r in rows if ref(r) is not None]
    n = len(pairs)
    tp = sum(1 for a, b in pairs if a == 1 and b == 1)
    fn = sum(1 for a, b in pairs if a == 1 and b == 0)
    tn = sum(1 for a, b in pairs if a == 0 and b == 0)
    fp = sum(1 for a, b in pairs if a == 0 and b == 1)
    po = (tp + tn) / n if n else float('nan')
    p_ref, p_nli = (tp + fn) / n if n else 0, (tp + fp) / n if n else 0
    pe = p_ref * p_nli + (1 - p_ref) * (1 - p_nli)
    kappa = (po - pe) / (1 - pe) if n and pe < 1 else float('nan')
    return dict(n=n, tp=tp, fn=fn, tn=tn, fp=fp,
                fail_recall=tp / (tp + fn) if tp + fn else float('nan'), fail_recall_n=tp + fn,
                fail_recall_wilson=wilson(tp, tp + fn),
                accept_recall=tn / (tn + fp) if tn + fp else float('nan'), accept_recall_n=tn + fp,
                accept_recall_wilson=wilson(tn, tn + fp),
                raw_agreement=po, cohen_kappa=kappa, pabak=2 * po - 1 if n else float('nan'),
                prevalence_fail_reference=p_ref, prevalence_fail_nli=p_nli)


def yref(field):
    def f(r):
        v = r.get(field)
        return 1 if v == 'fail' else (0 if v == 'accept' else None)
    return f


def both_agree(r):
    g, c = yref('gem')(r), yref('cla')(r)
    return g if (g is not None and g == c) else None


def ranking(rows, ref, key='score', clusters=True):
    data = [((r['arm'], r['window'], r['doc']), ref(r), r[key]) for r in rows
            if ref(r) is not None and r.get(key) is not None]
    y = [d[1] for d in data]
    out = dict(auc=auc(y, [d[2] for d in data]), n_pos=sum(y), n_neg=len(y) - sum(y))
    if clusters:
        out['ci_window'] = boot_auc(data, lambda d: d[0][:2])
        out['ci_document'] = boot_auc(data, lambda d: d[0][2])
    return out


prim = [r for r in items if r['arm'] in PRIMARY_ARMS and not r.get('conflict')]
G = yref('gem')
res = dict(model_revision=revision, seed=SEED, resamples=B, plan_commit='0a3f2b69f',
           n_items_scored=len(items), truncated=sum(r['trunc'] for r in items),
           duplicates_removed=dict(dup_removed), duplicate_conflicts=conflicts,
           excluded_gemini_error={a: sum(1 for r in prim if r['arm'] == a and r['gem'] == 'error') for a in PRIMARY_ARMS},
           excluded_gemini_missing=sum(1 for r in prim if r['gem'] is None))

# guard + gates
g1 = ranking(prim, G)
guard = g1['n_pos'] >= 20 and g1['n_neg'] >= 20
g2 = agreement(prim, G)
g1_pass = guard and g1['auc'] >= 0.75 and g1['ci_window']['ci'][0] > 0.65
g2_pass = guard and (g2['fail_recall'] >= 0.80 and g2['fail_recall_wilson'][0] >= 0.70
                     and g2['accept_recall'] >= 0.80 and g2['accept_recall_wilson'][0] >= 0.70)
res['primary'] = dict(guard_met=guard, G1=g1, G1_pass=g1_pass, G2=g2, G2_pass=g2_pass,
                      doc_ci_lower_le_065=g1['ci_document']['ci'][0] <= 0.65)

# 1 per class
acc = [r for r in prim if r['gem'] == 'accept']
per_class = {}
for lab in sorted({r['gem_label'] for r in prim if r['gem'] == 'fail'}, key=str):
    cls = [r for r in prim if r['gem'] == 'fail' and r['gem_label'] == lab]
    k = sum(1 for r in cls if r['p_ent'] < 0.5)
    d = dict(n=len(cls), nli_fail=k, fail_recall=k / len(cls), wilson=wilson(k, len(cls)),
             mean_score=float(np.mean([r['score'] for r in cls])))
    if len(cls) >= 10:
        d['auc_vs_accepts'] = auc([1] * len(cls) + [0] * len(acc), [r['score'] for r in cls] + [r['score'] for r in acc])
        d['auc_n_neg'] = len(acc)
    per_class[lab] = d
res['per_class'] = per_class
res['mean_score_accept'] = dict(n=len(acc), mean=float(np.mean([r['score'] for r in acc])))

# 2 per arm
res['per_arm'] = {a: dict(ranking=ranking([r for r in prim if r['arm'] == a], G),
                          agreement=agreement([r for r in prim if r['arm'] == a], G)) for a in PRIMARY_ARMS}

# 3 variants
res['variants'] = dict(
    min_segment=dict(multi_segment_items=ranking([r for r in prim if r['n_seg'] > 1], G, 'min_seg_score', clusters=False),
                     joined_same_items=ranking([r for r in prim if r['n_seg'] > 1], G, 'score', clusters=False)),
    p_contradiction=ranking(prim, G, 'p_con', clusters=False))

# 4 cross-family on the A14 overlap
ov = [r for r in prim if r['arm'] in ('A', 'B') and r['cla'] is not None]
cross = {}
for name, ref in (('gemini', G), ('claude', yref('cla')), ('both_agree', both_agree)):
    cross[name] = dict(ranking=ranking(ov, ref), agreement=agreement(ov, ref))
gc = [(G(r), yref('cla')(r)) for r in ov if G(r) is not None and yref('cla')(r) is not None]
n = len(gc)
po = sum(1 for a, b in gc if a == b) / n
pg, pc = sum(a for a, _ in gc) / n, sum(b for _, b in gc) / n
pe = pg * pc + (1 - pg) * (1 - pc)
cross['gemini_vs_claude'] = dict(n=n, both_fail=sum(1 for a, b in gc if a == 1 and b == 1),
                                 gem_only_fail=sum(1 for a, b in gc if a == 1 and b == 0),
                                 cla_only_fail=sum(1 for a, b in gc if a == 0 and b == 1),
                                 both_accept=sum(1 for a, b in gc if a == 0 and b == 0),
                                 raw_agreement=po, cohen_kappa=(po - pe) / (1 - pe), pabak=2 * po - 1,
                                 prevalence_fail_gemini=pg, prevalence_fail_claude=pc)
cross['overlap_n_items'] = len(ov)
cross['overlap_excluded_claude_error_or_missing'] = sum(1 for r in ov if yref('cla')(r) is None)
res['cross_family'] = cross

# 5 held-out pre-filter: threshold chosen on A, applied to B and C
a_fail = sorted(r['score'] for r in prim if r['arm'] == 'A' and r['gem'] == 'fail')
k = len(a_fail) - math.ceil(0.95 * len(a_fail))  # fails allowed below the threshold
thr = a_fail[k]  # judge is called when score >= thr
held = [r for r in prim if r['arm'] in ('B', 'C') and G(r) is not None]
hf = [r for r in held if r['gem'] == 'fail']
caught = sum(1 for r in hf if r['score'] >= thr)
skipped = sum(1 for r in held if r['score'] < thr)
res['prefilter'] = dict(threshold_score=thr, chosen_on='A', a_fails=len(a_fail),
                        a_fail_recall=sum(1 for s in a_fail if s >= thr) / len(a_fail),
                        heldout_arms=['B', 'C'], heldout_n=len(held), heldout_fails=len(hf),
                        heldout_fail_recall=caught / len(hf), heldout_fail_recall_wilson=wilson(caught, len(hf)),
                        heldout_skip_share=skipped / len(held), heldout_skipped=skipped,
                        heldout_fails_missed=len(hf) - caught)

# 6 baseline
bl = [r for r in items if r['arm'] == 'baseline']
res['baseline'] = dict(n=len(bl), per_judge={})
for name, ref in (('gemini', G), ('claude', yref('cla'))):
    rk = ranking(bl, ref, clusters=False)
    ag = agreement(bl, ref)
    rk['note'] = 'exact intervals; not pooled, not gated'
    ag['fail_recall_exact'] = clopper(ag['tp'], ag['fail_recall_n'])
    res['baseline']['per_judge'][name] = dict(ranking=rk, agreement=ag)
res['baseline']['p_ent_quantiles'] = [float(q) for q in np.quantile([r['p_ent'] for r in bl], [0, .25, .5, .75, 1])]

# 7 misc
res['cached_split'] = {str(c): dict(n=sum(1 for r in prim if r['gem_cached'] == c and G(r) is not None),
                                    ranking=ranking([r for r in prim if r['gem_cached'] == c], G, clusters=False))
                       for c in (True, False)}
res['p_ent_quantiles_primary'] = {lab: [float(q) for q in np.quantile([r['p_ent'] for r in prim if r['gem'] == lab], [.05, .25, .5, .75, .95])]
                                  for lab in ('accept', 'fail')}
res['nli_fail_share_primary'] = dict(n=sum(1 for r in prim if G(r) is not None),
                                     k=sum(1 for r in prim if G(r) is not None and r['p_ent'] < 0.5))

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, 'items-scored.jsonl'), 'w', encoding='utf-8', newline='\n') as f:
    for r in items:
        f.write(json.dumps({k: r.get(k) for k in ('id', 'arm', 'doc', 'window', 'n_seg', 'gem', 'gem_label', 'gem_cached',
                                                  'cla', 'cla_label', 'p_con', 'p_ent', 'p_neu', 'score',
                                                  'min_seg_score', 'trunc', 'conflict')}) + '\n')
with open(os.path.join(OUT, 'result.json'), 'w', encoding='utf-8', newline='\n') as f:
    json.dump(res, f, indent=1)
print(json.dumps(dict(guard=guard, G1=dict(auc=g1['auc'], ci_w=g1['ci_window']['ci'], ci_d=g1['ci_document']['ci'],
                                           pos=g1['n_pos'], neg=g1['n_neg']), G1_pass=g1_pass,
                      G2={k: g2[k] for k in ('fail_recall', 'fail_recall_wilson', 'accept_recall', 'accept_recall_wilson', 'cohen_kappa')},
                      G2_pass=g2_pass), indent=1))
