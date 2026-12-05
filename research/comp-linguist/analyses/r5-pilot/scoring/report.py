# r5 pilot report (spec 7.3, t/1289). No model call. Reads one pilot directory, writes the 7.3 table per arm and
# document type, with the count behind every rate.
#
#   python -X utf8 -I report.py <pilot-dir> <out-dir>      -> <out-dir>/pilot-report.md and pilot-report.json
#
# INPUT CONTRACT (agreed by Comp-Linguist, p/399#6; names follow W2a ClaimChecks.ps1 and
# lib/extraction/claimJudgeGate.ts):
#   <pilot-dir>/docs.json                {"<doc>": {"stratum": "<document type>", "source_tokens": <int>}}   (measured tokens;
#                                        if missing, sample.json's est_tokens is used with a WARN)
#   <pilot-dir>/arms/<arm>/run.json      {"model": str, "window": int|null,
#                                         "docs": {"<doc>": {"input_tokens": int, "output_tokens": int|null,
#                                                            "extract_cost_usd": float, "judge_cost_usd": float}}}
#                                        baseline: output_tokens null and extract_cost_usd 0 (stored, nothing spent)
#   <pilot-dir>/arms/<arm>/claims.jsonl  one record per claim kept after step 4:
#                                        {"id", "doc", "status": unjudged|accepted|unresolved|rejected,
#                                         "traceable": bool,                    (false: baseline quote not tied to segments)
#                                         "evidence": ["s12", ...],             (segment ids; [] when untraceable)
#                                         "hard_check_failures": [names],       (FIRST check, before any repair call:
#                                                                               cited_id_exists, cited_id_owned, numeral_in_evidence)
#                                         "flags": [names]}                     (negation_dropped, ..., pointing_word_start)
#   <pilot-dir>/arms/<arm>/verdicts-detail.json   the judge's FIRST verdict per claim id, as claimJudgeCli writes it:
#                                        {"<id>": {"verdict": "accept"} | {"verdict": "fail", "label", "reason"} |
#                                                 {"verdict": "error", "reason"}}
#   <pilot-dir>/pool.json (optional)     {"<claim id>": "<pool cluster id>"}: which accepted claims (any arm) state the
#                                        same thing. Without it, a stipulated fallback is used (see POOL_JACCARD) with a WARN.
#
# DEFINITIONS (every rate prints k/n):
#   claims per 1,000 source tokens   claims / source tokens of the arm's documents x 1000
#   output tokens per claim          extraction output tokens / claims (n/a for the baseline)
#   traceable share                  traceable / claims
#   unresolved rate                  status unresolved / claims
#   code-check failure rate          claims failing that check at first check / traceable claims (the checks need segments)
#   flag rate                        claims carrying that flag / traceable claims (flags never reject)
#   judge acceptance (first pass)    first verdict accept / claims with a first verdict (errors excluded, counted apart)
#   judge failure rate by label      first verdict fail with that label / claims with a first verdict
#   final accepted share             status accepted / claims (after the repair loop)
#   pooled recall                    pool clusters holding >= 1 of the arm's accepted claims / all pool clusters, on the
#                                    documents the arm covers
#   cost per accepted claim          (extract + judge cost) / accepted claims
import json, os, sys, collections

POOL_JACCARD = 0.5  # stipulated default (Comp-Linguist p/399#6; a supplied pool.json overrides): two accepted claims of one document match if their evidence-id sets have Jaccard >= 0.5
HARD = ['cited_id_exists', 'cited_id_owned', 'numeral_in_evidence']
FLAGS = ['negation_dropped', 'negation_added', 'pointing_word_start']  # upgrade-flag labels are added as they occur
LABELS = ['unsupported', 'strength_changed', 'missing_qualification', 'wrong_attribution', 'wrong_referent',
          'wrong_number_or_date', 'wrong_polarity']
ALL = 'all types'

def warn(msg): print(f'WARN: {msg}', file=sys.stderr)

def rj(p):
    with open(p, encoding='utf-8') as f: return json.load(f)

def jl(p):
    with open(p, encoding='utf-8') as f: return [json.loads(l) for l in f if l.strip()]

def rate(k, n):
    if not n: return {'k': k, 'n': n, 'rate': None}
    return {'k': k, 'n': n, 'rate': k / n}

def load(pilot):
    docs_p = os.path.join(pilot, 'docs.json')
    if os.path.exists(docs_p):
        docs = rj(docs_p)
    else:
        s = rj(os.path.join(pilot, 'sample.json'))
        docs = {d['doc']: {'stratum': d['stratum'], 'source_tokens': d['est_tokens']} for d in s['sample']}
        warn('docs.json missing: using sample.json est_tokens as source tokens (estimated, not measured)')
    arms = {}
    for arm in sorted(os.listdir(os.path.join(pilot, 'arms'))):
        d = os.path.join(pilot, 'arms', arm)
        run = rj(os.path.join(d, 'run.json'))
        claims = jl(os.path.join(d, 'claims.jsonl'))
        vp = os.path.join(d, 'verdicts-detail.json')
        verdicts = rj(vp) if os.path.exists(vp) else {}
        if not verdicts: warn(f'arm {arm}: no verdicts-detail.json, judge measures are empty')
        ids = [c['id'] for c in claims]
        if len(ids) != len(set(ids)): raise SystemExit(f'arm {arm}: duplicate claim ids in claims.jsonl')
        for c in claims:
            if c['doc'] not in docs: raise SystemExit(f"arm {arm}: claim {c['id']} names document {c['doc']} not in docs.json")
        arms[arm] = dict(run=run, claims=claims, verdicts=verdicts)
    return docs, arms

def pool_clusters(arms, pilot):
    """Map (arm, claim id) of every accepted claim to a pool cluster id."""
    pp = os.path.join(pilot, 'pool.json')
    acc = [(a, c) for a, A in arms.items() for c in A['claims'] if c['status'] == 'accepted']
    if os.path.exists(pp):
        pool = rj(pp)
        missing = [c['id'] for _, c in acc if c['id'] not in pool]
        if missing: raise SystemExit(f'pool.json lacks {len(missing)} accepted claim ids, e.g. {missing[:3]}')
        return {(a, c['id']): (c['doc'], pool[c['id']]) for a, c in acc}, 'pool.json'
    warn(f'pool.json missing: matching accepted claims by evidence-id Jaccard >= {POOL_JACCARD} within a document (stipulated)')
    parent = list(range(len(acc)))
    def find(i):
        while parent[i] != i: parent[i] = parent[parent[i]]; i = parent[i]
        return i
    for i in range(len(acc)):
        for j in range(i + 1, len(acc)):
            ci, cj = acc[i][1], acc[j][1]
            if ci['doc'] != cj['doc']: continue
            a, b = set(ci.get('evidence') or []), set(cj.get('evidence') or [])
            if a and b and len(a & b) / len(a | b) >= POOL_JACCARD: parent[find(i)] = find(j)
    return {(a, c['id']): (c['doc'], find(i)) for i, (a, c) in enumerate(acc)}, f'evidence Jaccard >= {POOL_JACCARD} (stipulated fallback)'

def measures(arm, A, docs, doc_set, clusters):
    covered = sorted(d for d in doc_set if d in A['run'].get('docs', {}))
    cl = [c for c in A['claims'] if c['doc'] in covered]
    orphan = sum(1 for c in A['claims'] if c['doc'] in doc_set and c['doc'] not in covered)
    if orphan: warn(f'arm {arm}: {orphan} claims belong to documents missing from run.json; left out of every measure')
    n = len(cl)
    tok = sum(docs[d]['source_tokens'] for d in covered)
    rd = [A['run']['docs'][d] for d in covered]
    out_tok = [r.get('output_tokens') for r in rd]
    trace = [c for c in cl if c.get('traceable')]
    first = {c['id']: A['verdicts'].get(c['id']) for c in cl}
    judged = [v for v in first.values() if v and v.get('verdict') in ('accept', 'fail')]
    errors = sum(1 for v in first.values() if v and v.get('verdict') == 'error')
    accepted = [c for c in cl if c['status'] == 'accepted']
    cost = sum((r.get('extract_cost_usd') or 0) + (r.get('judge_cost_usd') or 0) for r in rd)
    flags = sorted(set(FLAGS) | {f for c in trace for f in c.get('flags', [])})
    # pooled recall on the documents this arm covers
    pool_all = {v for k, v in clusters.items() if v[0] in covered}
    pool_arm = {v for k, v in clusters.items() if k[0] == arm and v[0] in covered}
    m = {
        'documents': len(covered),
        'claims': n,
        'source_tokens': tok,
        'claims_per_1k_tokens': {'k': n, 'n': tok, 'rate': (1000 * n / tok) if tok else None},
        'output_tokens_per_claim': (None if any(o is None for o in out_tok) or not n else
                                    {'k': sum(out_tok), 'n': n, 'rate': sum(out_tok) / n}),
        'traceable_share': rate(len(trace), n),
        'unresolved_rate': rate(sum(c['status'] == 'unresolved' for c in cl), n),
        'code_check_failure_rate': {h: rate(sum(h in c.get('hard_check_failures', []) for c in trace), len(trace)) for h in HARD},
        'flag_rate': {f: rate(sum(f in c.get('flags', []) for c in trace), len(trace)) for f in flags},
        'judge_first_pass_acceptance': rate(sum(v['verdict'] == 'accept' for v in judged), len(judged)),
        'judge_failure_rate_by_label': {l: rate(sum(v['verdict'] == 'fail' and v.get('label') == l for v in judged), len(judged))
                                        for l in LABELS},
        'judge_errors': errors,
        'judge_unknown_labels': sorted({v.get('label') for v in judged if v['verdict'] == 'fail' and v.get('label') not in LABELS}),
        'final_accepted_share': rate(len(accepted), n),
        'pooled_recall': rate(len(pool_arm), len(pool_all)),
        'cost_usd': cost,
        'cost_per_accepted_claim': {'k': cost, 'n': len(accepted), 'rate': (cost / len(accepted)) if accepted else None},
    }
    return m

def build(pilot):
    docs, arms = load(pilot)
    clusters, pool_rule = pool_clusters(arms, pilot)
    strata = sorted({d['stratum'] for d in docs.values()})
    res = {'pool_rule': pool_rule, 'strata': strata, 'arms': {}}
    for arm, A in arms.items():
        res['arms'][arm] = {'model': A['run'].get('model'), 'window': A['run'].get('window'), 'by_type': {}}
        for s in strata + [ALL]:
            ds = {d for d, v in docs.items() if s == ALL or v['stratum'] == s}
            res['arms'][arm]['by_type'][s] = measures(arm, A, docs, ds, clusters)
    return res

def fmt(r, digits=3, money=False):
    if r is None: return 'n/a'
    if r['rate'] is None: return f"– ({r['k']}/{r['n']})"
    if money: return f"${r['rate']:.4f} (${r['k']:.2f}/{r['n']})"
    return f"{r['rate']:.{digits}f} ({r['k']}/{r['n']})"

def markdown(res):
    L = ['# r5 pilot report (spec 7.3)', '',
         'Every rate is shown with its count (k/n). Judge numbers are agent-labelled, never human-validated (D-18).',
         f"Pool rule for recall: {res['pool_rule']}.",
         'Decision rule 1 (re-extract) uses FIRST-PASS judge acceptance (amendment A12). Final accepted share is '
         'secondary: the repair loop does not run on the stored baseline, so it is not comparable across arms.', '']
    cols = ['arm', 'type', 'docs', 'claims/1k tok', 'out tok/claim', 'traceable', 'unresolved',
            'judge accept, 1st pass (decision)', 'final accepted (secondary)', 'pooled recall', 'cost/accepted']
    L += ['| ' + ' | '.join(cols) + ' |', '|' + '---|' * len(cols)]
    for arm, A in res['arms'].items():
        for s, m in A['by_type'].items():
            c1k = m['claims_per_1k_tokens']
            L.append('| ' + ' | '.join([arm, s, str(m['documents']),
                     (f"{c1k['rate']:.2f} ({c1k['k']}/{c1k['n']})" if c1k['rate'] is not None else '–'),
                     fmt(m['output_tokens_per_claim'], 1), fmt(m['traceable_share']), fmt(m['unresolved_rate']),
                     fmt(m['judge_first_pass_acceptance']), fmt(m['final_accepted_share']), fmt(m['pooled_recall']),
                     fmt(m['cost_per_accepted_claim'], money=True)]) + ' |')
    L += ['', '## Code checks and flags (over traceable claims, first check)', '']
    for arm, A in res['arms'].items():
        m = A['by_type'][ALL]
        L.append(f"- **{arm}** checks: " + '; '.join(f"{h} {fmt(r)}" for h, r in m['code_check_failure_rate'].items())
                 + ' | flags: ' + '; '.join(f"{f} {fmt(r)}" for f, r in m['flag_rate'].items()))
    L += ['', '## Judge failures by label (first verdict; per arm, all types)', '']
    for arm, A in res['arms'].items():
        m = A['by_type'][ALL]
        L.append(f"- **{arm}**: " + '; '.join(f"{l} {fmt(r)}" for l, r in m['judge_failure_rate_by_label'].items())
                 + f"; errors {m['judge_errors']}" + (f"; UNKNOWN labels {m['judge_unknown_labels']}" if m['judge_unknown_labels'] else ''))
    L += ['', 'Per-type breakdowns of checks, flags and labels are in pilot-report.json.']
    return '\n'.join(L) + '\n'

if __name__ == '__main__':
    if len(sys.argv) != 3:
        print('usage: python -X utf8 -I report.py <pilot-dir> <out-dir>', file=sys.stderr); sys.exit(2)
    res = build(sys.argv[1])
    os.makedirs(sys.argv[2], exist_ok=True)
    with open(os.path.join(sys.argv[2], 'pilot-report.json'), 'w', encoding='utf-8') as f: json.dump(res, f, indent=1)
    with open(os.path.join(sys.argv[2], 'pilot-report.md'), 'w', encoding='utf-8', newline='\n') as f: f.write(markdown(res))
    print(f"arms {list(res['arms'])}, types {res['strata']} -> {sys.argv[2]}")
