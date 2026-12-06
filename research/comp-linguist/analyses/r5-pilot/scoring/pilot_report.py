# r5 pilot, full report on OBSERVED data (t/1344). No model call; reads a COPY of the pilot directory and never writes
# into it.
#
#   python -X utf8 -I pilot_report.py <pilot-copy> <out-dir>
#
# What it does:
#   1. builds <out-dir>/judged4/: the pilot copy restricted to the 4 judged documents (t/1269#15, #16). Each arm's claims
#      and run.json document rows are limited to them, so C's partial 2026-ai-laws claims and A's other 8 documents
#      are left out of the comparison. Verdicts, cross verdicts and totals are copied unchanged.
#   2. runs report.build(judged4, subset_docs=the 4): the 7.3 table per arm and type, the subset section with document-
#      clustered intervals (effective n = 4), rule 1 with leave-one-document-out, rule 3, and the A14 section.
#   3. adds the sections report.py does not have: per-document tables (B's empty document shown as an arm-level
#      failure), exact intervals for the n = 21 baseline, the baseline's fail labels under each judge, drops for no owned
#      evidence per document from the run log, window_kinds as stored, A versus B versus C, and arm A's 12-document
#      extraction-only descriptives.
import collections, json, os, re, shutil, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import report, subset

JUDGED4 = ['algorithmic-accountability-act-2022-2026', 'dreyfus-revisited-third-wave-artificial-intelligence-2026',
           'ai-regulation-competition-arbitrage-regulatory-capture-2026', 'epistemic-boundaries-macroeconomic-realities-technical-2026-1']
ARMS = ('baseline', 'A', 'B', 'C')
SAMPLE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'sample.json')

def rj(p):
    with open(p, encoding='utf-8') as f: return json.load(f)

def jl(p):
    with open(p, encoding='utf-8') as f: return [json.loads(l) for l in f if l.strip()]

def wj(o, p):
    with open(p, 'w', encoding='utf-8', newline='\n') as f: json.dump(o, f, indent=1, ensure_ascii=False)

def restrict(src, dst, docs):
    if os.path.exists(dst): shutil.rmtree(dst)
    shutil.copytree(src, dst)
    d = rj(os.path.join(dst, 'docs.json'))
    wj({k: v for k, v in d.items() if k in docs}, os.path.join(dst, 'docs.json'))
    for arm in ARMS:
        ad = os.path.join(dst, 'arms', arm)
        cl = [c for c in jl(os.path.join(ad, 'claims.jsonl')) if c['doc'] in docs]
        with open(os.path.join(ad, 'claims.jsonl'), 'w', encoding='utf-8', newline='\n') as f:
            for c in cl: f.write(json.dumps(c, ensure_ascii=False) + '\n')
        r = rj(os.path.join(ad, 'run.json'))
        r['docs'] = {k: v for k, v in r['docs'].items() if k in docs}
        wj(r, os.path.join(ad, 'run.json'))

def pct(k, n): return '–' if not n else f'{k / n:.3f} ({k}/{n})'

def cp(k, n):
    lo, hi = subset.clopper(k, n)
    return '–' if lo is None else f'[{lo:.3f}, {hi:.3f}]'

def latest_block_log(log):
    """Per document, the log lines of the LATEST run that wrote it. The log is the runs concatenated; a document redone
    in a later run (B's ai-regulation) restarts its window index at w0, which marks the new block."""
    by = collections.defaultdict(list); last = {}
    for line in log:
        m = re.match(r'^(\S+) w(\d+): (.*)$', str(line))
        if not m: continue
        doc, w, msg = m.group(1), int(m.group(2)), m.group(3)
        if doc in last and w < last[doc]: by[doc] = []   # a new run of this document: keep only the newer block
        last[doc] = w; by[doc].append((w, msg))
    return by

def sections(pilot, judged, res):
    L = []
    arms = {a: dict(claims=jl(os.path.join(judged, 'arms', a, 'claims.jsonl')),
                    v=rj(os.path.join(judged, 'arms', a, 'verdicts-detail.json')),
                    run=rj(os.path.join(pilot, 'arms', a, 'run.json'))) for a in ARMS}
    # --- per-document table ---
    L += ['', '## Per document, per arm (the 4 judged documents; observed)', '',
          'claims = key points for the baseline, all kept claims for a new arm. accepted follows A13/A15 (status accepted, '
          'or unjudged with a first verdict of accept; an unresolved claim the judge accepted is held back).', '',
          '| document | arm | claims | traceable | judged (accept+fail) | judge errors | first-pass acceptance | accepted |', '|---|---|---|---|---|---|---|---|']
    for d in JUDGED4:
        for a in ARMS:
            A = arms[a]
            cl = [c for c in A['claims'] if c['doc'] == d and (a != 'baseline' or c.get('kind') == 'key_point')]
            vs = [(A['v'].get(c['id']) or {}).get('verdict') for c in cl]
            acc = sum(x == 'accept' for x in vs); jud = sum(x in ('accept', 'fail') for x in vs); err = sum(x == 'error' for x in vs)
            accepted = sum(c['status'] == 'accepted' or (c['status'] == 'unjudged' and (A['v'].get(c['id']) or {}).get('verdict') == 'accept') for c in cl)
            flag = ' **ARM-LEVEL FAILURE: 0 claims kept on this document**' if not cl and a != 'baseline' else ''
            L.append(f"| {d} | {a} | {len(cl)}{flag} | {sum(bool(c.get('traceable')) for c in cl)} | {jud} | {err} | {pct(acc, jud)} | {accepted} |")
    # --- baseline n = 21: exact intervals, fail labels per judge ---
    b = arms['baseline']
    kp = [c for c in b['claims'] if c.get('kind') == 'key_point']
    g = [(b['v'].get(c['id']) or {}) for c in kp if (b['v'].get(c['id']) or {}).get('verdict') in ('accept', 'fail')]
    cross = rj(os.path.join(judged, 'arms', 'baseline', 'cross', 'verdicts-detail.json'))
    cl_ = [x for x in cross.values() if x.get('verdict') in ('accept', 'fail')]
    gk, ck = sum(x['verdict'] == 'accept' for x in g), sum(x['verdict'] == 'accept' for x in cl_)
    L += ['', '## Baseline, n = 21 judged key points: LOW-POWERED (TL reading rule, t/1269#17)', '',
          f'First-pass acceptance under Gemini {pct(gk, len(g))}, exact (Clopper-Pearson) 95% {cp(gk, len(g))}; under Claude {pct(ck, len(cl_))}, exact {cp(ck, len(cl_))}.',
          'Every comparison against the baseline rests on these 21 items, so it is reported with this exact interval and flagged as low-powered. '
          'The recommendation must not rest on the baseline comparison alone; A versus B versus C (n in the hundreds) carries more weight.', '',
          '**Baseline fail labels per judge** (first verdicts):', '',
          '| label | Gemini | Claude |', '|---|---|---|']
    gl = collections.Counter(x.get('label') for x in g if x['verdict'] == 'fail'); cl2 = collections.Counter(x.get('label') for x in cl_ if x['verdict'] == 'fail')
    for lab in sorted(set(gl) | set(cl2), key=lambda k: (-(gl[k] + cl2[k]), str(k))):
        L.append(f'| {lab} | {gl[lab]} | {cl2[lab]} |')
    L.append(f"| total fails | {sum(gl.values())} of {len(g)} | {sum(cl2.values())} of {len(cl_)} |")
    # --- A vs B vs C ---
    L += ['', '## A versus B versus C on the 4 documents (the comparison with weight)', '',
          '| arm | model | window | claims | judged | first-pass acceptance | exact 95% (claim-level, for reference) | accepted | cost per accepted |', '|---|---|---|---|---|---|---|---|---|']
    for a in ('A', 'B', 'C'):
        m = res['arms'][a]['by_type']['all types']; fp = m['judge_first_pass_acceptance']
        L.append(f"| {a} | {res['arms'][a]['model']} | {res['arms'][a]['window']} | {m['claims']} | {fp['n']} | {pct(fp['k'], fp['n'])} | {cp(fp['k'], fp['n'])} | "
                 f"{m['final_accepted_share']['k']} | {report.fmt(m['cost_per_accepted_claim'], money=True)} |")
    L += ['The claim-level exact intervals ignore clustering by document and are narrower than the honest interval; the clustered '
          'intervals (effective n = 4) are in the subset section above. B lost 20 judge items to errors in one ai-regulation batch (counted apart, not as fails).']
    # --- drops per document from the log, and window_kinds as stored ---
    L += ['', '## Claims dropped for citing no owned segment (extraction only, unjudged; observed)', '',
          'Per document, from the run log of the latest run that wrote the document (a redone document keeps only its newer block). '
          'Windows per document are not recorded, so "windows in log" counts windows that logged anything: a lower bound.', '',
          '| document | arm | claims kept | dropped, no owned evidence | drop share of kept + dropped | windows in log |', '|---|---|---|---|---|---|']
    for d in JUDGED4:
        for a in ('A', 'B', 'C'):
            blk = latest_block_log(arms[a]['run'].get('log') or []).get(d, [])
            dr = sum(m.startswith('claim_dropped_no_owned_evidence') for _, m in blk)
            kept = sum(c['doc'] == d for c in arms[a]['claims'])
            L.append(f"| {d} | {a} | {kept} | {dr} | {pct(dr, kept + dr)} | {len({w for w, _ in blk})} |")
    for d in JUDGED4:
        for a in ('A', 'B', 'C'):
            if not any(c['doc'] == d for c in arms[a]['claims']):
                blk = latest_block_log(arms[a]['run'].get('log') or []).get(d, [])
                n = sum(m.startswith('claim_dropped_no_owned_evidence') for _, m in blk)
                L += ['', f'**{a} on {d}: 0 claims kept; the log shows {n} candidate claims, every one dropped for citing no owned segment.** '
                          'This is the cause of the arm-level failure in the per-document table.']
    L += ['', '**window_kinds as stored in run.json: per run, all documents of that run, not subset-restricted.**', '']
    for a in ('A', 'B', 'C'):
        r = arms[a]['run']
        for key in ('window_kinds', 'window_kinds_last_run'):
            if r.get(key):
                L.append(f"- {a} `{key}`: " + '; '.join(f"{k}: {v['windows']} windows, {v['claims_kept']} kept, {v['dropped_no_owned_evidence']} dropped" for k, v in r[key].items()))
    L += ['- Arm A has three runs (the first over its documents, then andrew-yang redone, then cognitive-trust). Only the latest run\'s '
          'window_kinds is stored; the first run predates the field and the middle run\'s is lost. The first run also counted the '
          'andrew-yang partial that was later replaced.']
    # --- A 12-document descriptive ---
    a_full = jl(os.path.join(pilot, 'arms', 'A', 'claims.jsonl'))
    est = {s['doc']: s['est_tokens'] for s in rj(SAMPLE)['sample']}
    docs_a = sorted({c['doc'] for c in a_full})
    tok = sum(est.get(d, 0) for d in docs_a)
    L += ['', '## Arm A over all its documents (descriptive only, unjudged outside the 4; TL t/1269#15 (3))', '',
          f"{len(docs_a)} documents, {len(a_full)} claims, {len(a_full) / tok * 1000:.2f} claims per 1,000 tokens "
          f"(denominator {tok} ESTIMATED tokens from sample.json, not measured), unresolved {pct(sum(c['status'] == 'unresolved' for c in a_full), len(a_full))}, "
          f"hard-check rejected {pct(sum(c['status'] == 'rejected' for c in a_full), len(a_full))}.",
          'B covers the 4 documents only (no 12-document rate). Baseline key points over all 12 documents: '
          + pct(sum(not c.get('traceable') for c in jl(os.path.join(pilot, 'arms', 'baseline', 'claims.jsonl')) if c.get('kind') == 'key_point'),
                sum(c.get('kind') == 'key_point' for c in jl(os.path.join(pilot, 'arms', 'baseline', 'claims.jsonl')))) + ' untraceable.']
    return L

def preamble():
    return ['# r5 pilot report (t/1269, t/1344): OBSERVED data', '',
            '**Everything in this report is observed.** Judge figures are agent-labelled, never human-validated (D-18). '
            'Extraction figures are extraction-only and unjudged unless a column says judged.', '',
            '**Subset change, stated before any verdict (t/1269#15, #16).** The registered 6-document common subset (t/1269#13) '
            'was replaced by the 4 documents arm C completed: algorithmic-accountability-act-2022-2026 (statutory), '
            'dreyfus-revisited-third-wave-artificial-intelligence-2026 (table_heavy), ai-regulation-competition-arbitrage-regulatory-capture-2026 (paper), '
            'epistemic-boundaries-macroeconomic-realities-technical-2026-1 (report). Reason: budget, not outcome (C could not finish the 6 inside the cap). '
            'It is a completion-selected, post-hoc subset, chosen before any verdict existed; every arm is judged on the same 4. '
            'C\'s partial 2026-ai-laws claims are excluded. Transcript and web_article strata are missing from the judged comparison.', '',
            '**Limitations** (t/1269#12 to #15): (a) effective n = 4 documents, intervals clustered by document, not claim-level; '
            '(b) the spec step 4 retry of unresolved claims was not exercised; (c) the dry run under-estimated output tokens 4.5x; '
            '(d) dry-run calibration was per model only after the second stop (Claude output per input token was 2.2x Gemini\'s); '
            '(e) B covers the subset documents only, so it has no 12-document rate; (f) coverage loss: no transcript, no web_article. '
            'The baseline untraceable share is partly not separable from a changed snapshot (t/1269#11: summaries record no source hash).', '']

def main(argv):
    if len(argv) != 2: print('usage: pilot_report.py <pilot-copy> <out-dir>', file=sys.stderr); return 2
    pilot, out = argv
    os.makedirs(out, exist_ok=True)
    judged = os.path.join(out, 'judged4')
    restrict(pilot, judged, set(JUDGED4))
    res = report.build(judged, JUDGED4)
    md = '\n'.join(preamble()) + report.markdown(res) + '\n'.join(sections(pilot, judged, res)) + '\n'
    with open(os.path.join(out, 'pilot-report.md'), 'w', encoding='utf-8', newline='\n') as f: f.write(md)
    wj(res, os.path.join(out, 'pilot-report.json'))
    shutil.rmtree(judged)   # pilot data stays out of the repo
    print('wrote', os.path.join(out, 'pilot-report.md'))
    return 0

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
