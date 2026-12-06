# Subset mode for report.py (t/1334): the headline comparison of the four arms on the common documents only
# (t/1269#12, #13), with document-clustered intervals, leave-one-document-out for rule 1, rule 3 per document, and the
# A14 cross-family tables. No model call. A12 and A13 rules are unchanged; this module only restricts and resamples.
#
# Definitions (all over the 'claims' set of report.py: baseline key points, all claims of a new arm):
#   first-pass acceptance  accept / first verdicts accept or fail (A12)
#   pooled recall          pool clusters holding an accepted claim of the arm / all pool clusters, on the documents (A12)
#   rule 1                 a new arm beats the baseline by >= 0.10 on first-pass acceptance OR on pooled recall (spec 7.3)
#   rule 3                 baseline key points untraceable / baseline key points > 0.10 (A13)
#   bootstrap              resample the documents with replacement (a document drawn twice counts twice), B = 2,000,
#                          seed 1334, 95% percentile interval; a resample whose denominator is 0 is skipped and counted
#   cross-family (A14)     <pilot-dir>/a14-sample.json (a14_sample.py) and arms/<arm>/cross/verdicts-detail.json (A15), the Claude
#                          judge's first verdicts in claimJudgeCli's format, for baseline, A and B on their sample ids
import json, math, os, random
from scipy.stats import beta, binomtest

SEED, B, DELTA = 1334, 2000, 0.10
NEW = ('A', 'B', 'C')
JUDGED = ('accept', 'fail')

def _v(A, cid): return (A['verdicts'].get(cid) or {}).get('verdict')

def per_doc(arms, clusters, docs, main):
    """{arm: {doc: dict(acc, jud, pool_arm, kp, untr)}} over the 'claims' set."""
    pool_all = {d: len({v for v in clusters.values() if v[0] == d}) for d in docs}
    out = {}
    for arm, A in arms.items():
        rows = {}
        for d in docs:
            cl = [c for c in A['claims'] if c['doc'] == d and c['_set'] == main]
            rows[d] = dict(
                acc=sum(_v(A, c['id']) == 'accept' for c in cl), jud=sum(_v(A, c['id']) in JUDGED for c in cl),
                pool_arm=len({v for k, v in clusters.items() if k[0] == arm and v[0] == d}), pool_all=pool_all[d],
                kp=len(cl), untr=sum(not c.get('traceable') for c in cl), present=d in A['run'].get('docs', {}))
        out[arm] = rows
    return out

def _ratio(rows, docs, k, n):
    num = sum(rows[d][k] for d in docs); den = sum(rows[d][n] for d in docs)
    return (num / den if den else None), num, den

def rule1(pd, docs):
    """Evaluate rule 1 on a document multiset. Returns (triggered, detail per new arm)."""
    if 'baseline' not in pd: return None, {}
    ba, _, _ = _ratio(pd['baseline'], docs, 'acc', 'jud'); br, _, _ = _ratio(pd['baseline'], docs, 'pool_arm', 'pool_all')
    det, hit = {}, False
    for arm in (a for a in NEW if a in pd):
        a, _, _ = _ratio(pd[arm], docs, 'acc', 'jud'); r, _, _ = _ratio(pd[arm], docs, 'pool_arm', 'pool_all')
        da = None if a is None or ba is None else a - ba
        dr = None if r is None or br is None else r - br
        meets = (da is not None and da >= DELTA) or (dr is not None and dr >= DELTA)
        det[arm] = dict(d_acceptance=da, d_recall=dr, meets=meets); hit = hit or meets
    return hit, det

def boot(pd, docs, fn):
    rnd = random.Random(SEED); vals, skipped = [], 0
    for _ in range(B):
        samp = [rnd.choice(docs) for _ in docs]
        v = fn(samp)
        if v is None: skipped += 1
        else: vals.append(v)
    if not vals: return dict(lo=None, hi=None, valid=0, skipped=skipped)
    vals.sort()
    q = lambda p: vals[min(len(vals) - 1, max(0, int(round(p * (len(vals) - 1)))))]
    return dict(lo=q(0.025), hi=q(0.975), valid=len(vals), skipped=skipped)

def clopper(k, n):
    if n == 0: return (None, None)
    lo = 0.0 if k == 0 else beta.ppf(0.025, k, n - k + 1)
    hi = 1.0 if k == n else beta.ppf(0.975, k + 1, n - k)
    return float(lo), float(hi)

def wilson(k, n, z=1.96):
    if n == 0: return (None, None)
    p = k / n; d = 1 + z * z / n; c = p + z * z / (2 * n); m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - m) / d, (c + m) / d)

def cross_family(pilot, arms):
    sp = os.path.join(pilot, 'a14-sample.json')
    if not os.path.exists(sp): return None
    with open(sp, encoding='utf-8') as f: sample = json.load(f)
    res = {'sample_content_sha256': sample.get('content_sha256'), 'arms': {}}
    for arm, v in sample['arms'].items():
        cp = os.path.join(pilot, 'arms', arm, 'cross', 'verdicts-detail.json')  # A15: claimJudgeCli's own name
        cross = {}
        if os.path.exists(cp):
            with open(cp, encoding='utf-8') as f: cross = json.load(f)
        A = arms[arm]
        pairs = [(_v(A, i), (cross.get(i) or {}).get('verdict')) for i in v['ids']]
        both = [(g, c) for g, c in pairs if g in JUDGED and c in JUDGED]
        n = len(both)
        a = sum(g == 'accept' and c == 'accept' for g, c in both); d = sum(g == 'fail' and c == 'fail' for g, c in both)
        b = sum(g == 'accept' and c == 'fail' for g, c in both); cc = sum(g == 'fail' and c == 'accept' for g, c in both)
        gk, ck = a + b, a + cc
        disc = b + cc
        p = binomtest(cc, disc, 0.5).pvalue if disc else 1.0
        lo, hi = clopper(cc, disc)  # share of discordant pairs that favour Claude; conditional on disc
        diff = (cc - b) / n if n else None
        dlo = None if lo is None or not n else disc / n * (2 * lo - 1)
        dhi = None if hi is None or not n else disc / n * (2 * hi - 1)
        po = (a + d) / n if n else None
        pe = ((gk / n) * (ck / n) + ((n - gk) / n) * ((n - ck) / n)) if n else None
        kappa = None if po is None or pe == 1 else (po - pe) / (1 - pe)
        res['arms'][arm] = dict(sample_n=len(v['ids']), both_judged=n, missing=len(v['ids']) - n,
                                gemini_accept=(gk, n, wilson(gk, n)), claude_accept=(ck, n, wilson(ck, n)),
                                table=dict(both_accept=a, gemini_only=b, claude_only=cc, both_fail=d),
                                diff_claude_minus_gemini=diff, diff_exact_interval=(dlo, dhi), mcnemar_exact_p=p,
                                agreement=po, kappa=kappa)
    # Same-family preference (A14): Claude lower than Gemini by >= 10 points, pooled over baseline, A and B
    g = sum(r['gemini_accept'][0] for r in res['arms'].values()); c = sum(r['claude_accept'][0] for r in res['arms'].values())
    n = sum(r['both_judged'] for r in res['arms'].values())
    res['pooled'] = dict(gemini=(g, n), claude=(c, n), gap=((g - c) / n if n else None),
                         same_family_preference=bool(n and (g - c) / n >= DELTA))
    return res

def headline_cross(pd, docs, cf):
    """A14 reading rule (1): Claude acceptance on the sample for baseline, A and B; Gemini for C on all its judged
    claims in the subset. Acceptance only: pooled recall cannot be re-pooled from 80-claim samples (see the report)."""
    if not cf: return None
    acc = {arm: (r['claude_accept'][0], r['claude_accept'][1]) for arm, r in cf['arms'].items()}
    if 'C' in pd:
        _, k, n = _ratio(pd['C'], docs, 'acc', 'jud'); acc['C'] = (k, n)
    rate = {a: (k / n if n else None) for a, (k, n) in acc.items()}
    base = rate.get('baseline')
    diffs = {a: (None if rate[a] is None or base is None else rate[a] - base) for a in rate if a != 'baseline'}
    return dict(acceptance={a: (k, n, rate[a], wilson(k, n)) for a, (k, n) in acc.items()}, d_vs_baseline=diffs,
                meets=any(d is not None and d >= DELTA for d in diffs.values()))

def build(arms, clusters, docs, main, pilot):
    docs = sorted(docs)
    missing = {arm: [d for d in docs if d not in A['run'].get('docs', {})] for arm, A in arms.items()}
    pd = per_doc(arms, clusters, docs, main)
    res = {'docs': docs, 'effective_n_documents': len(docs), 'seed': SEED, 'resamples': B, 'missing_docs': missing, 'arms': {}}
    for arm, rows in sorted(pd.items(), key=lambda kv: (kv[0] != 'baseline', kv[0])):   # baseline first
        a, ak, an = _ratio(rows, docs, 'acc', 'jud'); r, rk, rn = _ratio(rows, docs, 'pool_arm', 'pool_all')
        res['arms'][arm] = dict(
            acceptance=(ak, an, a, boot(pd, docs, lambda s, rows=rows: _ratio(rows, s, 'acc', 'jud')[0])),
            recall=(rk, rn, r, boot(pd, docs, lambda s, rows=rows: _ratio(rows, s, 'pool_arm', 'pool_all')[0])))
        if arm != 'baseline' and 'baseline' in pd:
            def dfa(s, rows=rows):
                x, y = _ratio(rows, s, 'acc', 'jud')[0], _ratio(pd['baseline'], s, 'acc', 'jud')[0]
                return None if x is None or y is None else x - y
            def dfr(s, rows=rows):
                x, y = _ratio(rows, s, 'pool_arm', 'pool_all')[0], _ratio(pd['baseline'], s, 'pool_arm', 'pool_all')[0]
                return None if x is None or y is None else x - y
            res['arms'][arm]['d_acceptance'] = (dfa(docs), boot(pd, docs, dfa))
            res['arms'][arm]['d_recall'] = (dfr(docs), boot(pd, docs, dfr))
    hit, det = rule1(pd, docs)
    res['rule1'] = dict(triggered=hit, detail=det,
                        leave_one_out={d: rule1(pd, [x for x in docs if x != d])[0] for d in docs})
    res['rule1']['changes_if_one_goes'] = sorted(d for d, v in res['rule1']['leave_one_out'].items() if v != hit)
    if 'baseline' in pd:
        b = pd['baseline']
        per = {d: (b[d]['untr'], b[d]['kp'], (b[d]['untr'] / b[d]['kp']) if b[d]['kp'] else None) for d in docs}
        u, k = sum(b[d]['untr'] for d in docs), sum(b[d]['kp'] for d in docs)
        largest = max(docs, key=lambda d: (b[d]['kp'], d))
        u2, k2 = u - b[largest]['untr'], k - b[largest]['kp']
        res['rule3'] = dict(per_doc=per, all=(u, k, u / k if k else None, bool(k and u / k > DELTA)),
                            largest_doc=largest, without_largest=(u2, k2, u2 / k2 if k2 else None, bool(k2 and u2 / k2 > DELTA)))
    res['cross_family'] = cf = cross_family(pilot, arms)
    res['headline_cross_family'] = headline_cross(pd, docs, cf)
    return res

def _f(x, d=3): return '–' if x is None else f'{x:.{d}f}'
def _iv(b): return f"[{_f(b['lo'])}, {_f(b['hi'])}]" + (f" ({b['skipped']} resamples skipped)" if b['skipped'] else '')

def markdown(res):
    n = res['effective_n_documents']
    L = ['', '## Subset comparison: the --docs documents only (common subset, t/1269#12 to #16)', '',
         f'**effective n = {n} documents, intervals are clustered** (documents resampled with replacement, '
         f"{res['resamples']} resamples, seed {res['seed']}, 95% percentile).", '', 'Documents: ' + ', '.join(res['docs']) + '.', '']
    gaps = {a: m for a, m in res['missing_docs'].items() if m}
    if gaps: L += ['**Missing from run.json (left out of that arm):** ' + '; '.join(f'{a}: {", ".join(m)}' for a, m in gaps.items()), '']
    L += ['| arm | first-pass acceptance (k/n) | 95% CI | pooled recall (k/n) | 95% CI | Δ acceptance vs baseline | 95% CI | Δ recall vs baseline | 95% CI |',
          '|---|---|---|---|---|---|---|---|---|']
    for arm, m in res['arms'].items():
        ak, an, a, ab = m['acceptance']; rk, rn, r, rb = m['recall']
        da = m.get('d_acceptance'); dr = m.get('d_recall')
        L.append(f"| {arm} | {_f(a)} ({ak}/{an}) | {_iv(ab)} | {_f(r)} ({rk}/{rn}) | {_iv(rb)} | "
                 + (f"{_f(da[0])} | {_iv(da[1])} | {_f(dr[0])} | {_iv(dr[1])} |" if da else '– | – | – | – |'))
    r1 = res['rule1']
    L += ['', f"**Rule 1** (a new arm beats the baseline by >= 0.10 on first-pass acceptance or pooled recall), over the {n} documents: "
          f"{'MET' if r1['triggered'] else 'not met'}. " + '; '.join(f"{a}: Δacc {_f(d['d_acceptance'])}, Δrecall {_f(d['d_recall'])}" for a, d in r1['detail'].items()) + '.',
          '', 'Leave one document out: ' + '; '.join(f"without {d}: {'MET' if v else 'not met'}" for d, v in r1['leave_one_out'].items()) + '.',
          ('**The decision changes if one of these goes: ' + ', '.join(r1['changes_if_one_goes']) + '.**') if r1['changes_if_one_goes']
          else 'The decision does not change when any single document is left out.']
    if 'rule3' in res:
        r3 = res['rule3']; u, k, s, hit = r3['all']; u2, k2, s2, hit2 = r3['without_largest']
        L += ['', f"**Rule 3** (baseline key points untraceable > 0.10, A13): {_f(s)} ({u}/{k}) over the {n} documents: {'MET' if hit else 'not met'}. "
              f"Without the largest document ({r3['largest_doc']}): {_f(s2)} ({u2}/{k2}): {'MET' if hit2 else 'not met'}.", '',
              '| document | untraceable / key points | share |', '|---|---|---|']
        L += [f'| {d} | {a}/{b} | {_f(c)} |' for d, (a, b, c) in r3['per_doc'].items()]
    cf = res['cross_family']
    L += ['', '## Cross-family judge check (A14), separate from the headline above', '']
    if not cf:
        L += ['No a14-sample.json in the pilot directory: not reported.']
    else:
        L += [f"Sample content_sha256 {cf['sample_content_sha256']}. Claude judge on the sample of baseline, A and B; Gemini verdicts on the same claims.", '',
              '| arm | both judged / sample | Gemini accept (k/n) [Wilson] | Claude accept (k/n) [Wilson] | both acc / G only / C only / both fail | Claude − Gemini [exact] | McNemar exact p | agreement | kappa |',
              '|---|---|---|---|---|---|---|---|---|']
        for arm, r in cf['arms'].items():
            gk, gn, gw = r['gemini_accept']; ck, cn, cw = r['claude_accept']; t = r['table']; lo, hi = r['diff_exact_interval']
            L.append(f"| {arm} | {r['both_judged']}/{r['sample_n']} | {_f(gk / gn if gn else None)} ({gk}/{gn}) [{_f(gw[0])}, {_f(gw[1])}] | "
                     f"{_f(ck / cn if cn else None)} ({ck}/{cn}) [{_f(cw[0])}, {_f(cw[1])}] | {t['both_accept']} / {t['gemini_only']} / {t['claude_only']} / {t['both_fail']} | "
                     f"{_f(r['diff_claude_minus_gemini'])} " + (f"[{_f(lo)}, {_f(hi)}]" if lo is not None else '(no discordant pairs)')
                     + f" | {_f(r['mcnemar_exact_p'], 4)} | {_f(r['agreement'])} | {_f(r['kappa'])} |")
        p = cf['pooled']
        L += ['', 'Exact interval: Clopper-Pearson on the share of discordant pairs that favour Claude, conditional on the number of discordant pairs, moved to the difference scale.',
              f"Pooled over baseline, A and B: Gemini {p['gemini'][0]}/{p['gemini'][1]}, Claude {p['claude'][0]}/{p['claude'][1]}, gap {_f(p['gap'])}: "
              f"same-family preference {'PRESENT (gap >= 0.10)' if p['same_family_preference'] else 'not shown (gap < 0.10)'}."]
        h = res['headline_cross_family']
        L += ['', '**A14 headline, cross-family verdicts only** (Claude for baseline, A and B on their samples; Gemini for C on all its judged claims in the subset):', '']
        L += [f"- {a}: {_f(r)} ({k}/{n}) [Wilson {_f(w[0])}, {_f(w[1])}]" + (f"; Δ vs baseline {_f(h['d_vs_baseline'][a])}" if a in h['d_vs_baseline'] else '')
              for a, (k, n, r, w) in h['acceptance'].items()]
        L += [f"- Rule 1 on acceptance under cross-family verdicts: {'MET' if h['meets'] else 'not met'}. Pooled recall is not re-evaluated here: "
              'it cannot be re-pooled from 80-claim samples, so the A12 recall above (Gemini pool) is the only recall figure.']
    L += ['', '**Limitations to state with these figures** (t/1269#11 to #13): the effective n is the number of documents above, '
          'so intervals are document-clustered, not claim-level; the step 4 unresolved retry was not exercised; the dry run '
          'under-estimated output tokens; part of the baseline untraceable share cannot be separated from a changed snapshot.']
    return '\n'.join(L) + '\n'
