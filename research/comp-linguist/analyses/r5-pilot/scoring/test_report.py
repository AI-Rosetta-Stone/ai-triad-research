# Tests for report.py on CONSTRUCTED data (t/1289): every input below is invented, and every expected value was
# worked out by hand from it. Run: python -X utf8 -I test_report.py
import json, os, sys, tempfile, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import report

DOCS = {'bill-1': {'stratum': 'statutory', 'source_tokens': 1000},
        'paper-1': {'stratum': 'paper', 'source_tokens': 3000}}

def claim(i, doc, status='accepted', traceable=True, ev=('s1',), hard=(), flags=(), kind=None):
    c = dict(id=i, doc=doc, status=status, traceable=traceable, evidence=list(ev) if traceable else [],
             hard_check_failures=list(hard), flags=list(flags))
    if kind: c.update(kind=kind, camp='safetyist')
    return c

ARMS = {
    'A': dict(run={'model': 'small', 'window': 1500, 'docs': {
                  'bill-1': {'input_tokens': 2000, 'output_tokens': 300, 'extract_cost_usd': 0.10, 'judge_cost_usd': 0.20},
                  'paper-1': {'input_tokens': 5000, 'output_tokens': 500, 'extract_cost_usd': 0.30, 'judge_cost_usd': 0.40}}},
              claims=[claim('A1', 'bill-1', ev=('s1', 's2')),
                      claim('A2', 'bill-1', status='rejected', ev=('s5',), hard=('numeral_in_evidence',)),
                      claim('A3', 'paper-1', ev=('s10',), flags=('pointing_word_start',)),
                      claim('A4', 'paper-1', status='unresolved', ev=('s11',)),
                      claim('A5', 'paper-1', ev=('s20',))],
              verdicts={'A1': {'verdict': 'accept'}, 'A2': {'verdict': 'fail', 'label': 'wrong_number_or_date', 'reason': 'x'},
                        'A3': {'verdict': 'fail', 'label': 'strength_changed', 'reason': 'x'},
                        'A5': {'verdict': 'error', 'reason': 'timeout'}}),
    # A13: the stored baseline has no repair, so its status stays 'unjudged' and acceptance comes from the first verdict.
    # Its judge spend is a run total (0.30 over 3 judged items = 0.10 each); per-doc judge_cost_usd is ignored then.
    'baseline': dict(run={'model': 'stored', 'window': None, 'totals': {'judge_usd': 0.30, 'cached_items': 1}, 'docs': {
                         'bill-1': {'input_tokens': 0, 'output_tokens': None, 'extract_cost_usd': 0, 'judge_cost_usd': 9.99},
                         'paper-1': {'input_tokens': 0, 'output_tokens': None, 'extract_cost_usd': 0, 'judge_cost_usd': 9.99}}},
                     claims=[claim('B1', 'bill-1', status='unjudged', ev=('s2', 's1'), kind='key_point'),   # same evidence as A1
                             claim('B2', 'paper-1', status='unjudged', traceable=False, kind='key_point'),
                             claim('B3', 'paper-1', status='unjudged', ev=('s30',), kind='key_point'),
                             claim('B4', 'paper-1', status='unjudged', traceable=False, kind='factual_claim')],
                     verdicts={'B1': {'verdict': 'accept'}, 'B3': {'verdict': 'accept'}, 'B4': {'verdict': 'accept'}}),
}

def dump(obj, path):
    with open(path, 'w', encoding='utf-8') as f: json.dump(obj, f)

def write(tmp, arms, pool=None):
    dump(DOCS, os.path.join(tmp, 'docs.json'))
    for a, A in arms.items():
        d = os.path.join(tmp, 'arms', a); os.makedirs(d)
        dump(A['run'], os.path.join(d, 'run.json'))
        with open(os.path.join(d, 'claims.jsonl'), 'w', encoding='utf-8') as f:
            for c in A['claims']: f.write(json.dumps(c) + '\n')
        dump(A['verdicts'], os.path.join(d, 'verdicts-detail.json'))
    if pool is not None: dump(pool, os.path.join(tmp, 'pool.json'))

class ReportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(); write(self.tmp, ARMS); self.res = report.build(self.tmp)
    def m(self, arm, t='all types'): return self.res['arms'][arm]['by_type'][t]

    def test_density_and_output_tokens(self):
        a = self.m('A')
        self.assertEqual((a['claims'], a['source_tokens']), (5, 4000))
        self.assertAlmostEqual(a['claims_per_1k_tokens']['rate'], 1.25)          # 5 / 4000 x 1000
        self.assertAlmostEqual(a['output_tokens_per_claim']['rate'], 160.0)      # 800 / 5
        self.assertIsNone(self.m('baseline')['output_tokens_per_claim'])         # stored: n/a
        self.assertAlmostEqual(self.m('A', 'statutory')['claims_per_1k_tokens']['rate'], 2.0)  # 2 / 1000

    def test_traceable_unresolved_checks_flags(self):
        b = self.m('baseline')
        self.assertEqual((b['traceable_share']['k'], b['traceable_share']['n']), (2, 3))
        a = self.m('A')
        self.assertEqual((a['unresolved_rate']['k'], a['unresolved_rate']['n']), (1, 5))
        self.assertEqual(a['code_check_failure_rate']['numeral_in_evidence']['k'], 1)
        self.assertEqual(a['code_check_failure_rate']['numeral_in_evidence']['n'], 5)
        self.assertEqual(a['flag_rate']['pointing_word_start']['k'], 1)

    def test_judge(self):
        a = self.m('A')
        self.assertEqual((a['judge_first_pass_acceptance']['k'], a['judge_first_pass_acceptance']['n']), (1, 3))  # error excluded
        self.assertEqual(a['judge_errors'], 1)
        self.assertEqual(a['judge_failure_rate_by_label']['strength_changed']['k'], 1)
        self.assertEqual(a['judge_failure_rate_by_label']['unsupported']['k'], 0)
        # status after the repair loop: A1, A3 (failed first, accepted after repair) and A5 are accepted
        self.assertEqual((a['final_accepted_share']['k'], a['final_accepted_share']['n']), (3, 5))

    def test_recall_fallback(self):
        # accepted: A1 {s1,s2}, A3 {s10}, A5 {s20}, B1 {s1,s2}, B3 {s30}; A1~B1 -> 4 clusters
        a, b = self.m('A'), self.m('baseline')
        self.assertEqual((a['pooled_recall']['k'], a['pooled_recall']['n']), (3, 4))
        self.assertEqual((b['pooled_recall']['k'], b['pooled_recall']['n']), (2, 4))
        self.assertIn('stipulated', self.res['pool_rule'])

    def test_recall_with_pool_file(self):
        tmp = tempfile.mkdtemp()
        write(tmp, ARMS, pool={'A1': 'x', 'B1': 'x', 'A3': 'y', 'B3': 'y', 'A5': 'z'})
        r = report.build(tmp)
        self.assertEqual(r['arms']['baseline']['by_type']['all types']['pooled_recall']['k'], 2)
        self.assertEqual(r['arms']['baseline']['by_type']['all types']['pooled_recall']['n'], 3)
        self.assertEqual(r['pool_rule'], 'pool.json')

    def test_cost(self):
        a = self.m('A')
        self.assertAlmostEqual(a['cost_usd'], 1.0)                               # 0.1+0.2+0.3+0.4
        self.assertAlmostEqual(a['cost_per_accepted_claim']['rate'], 1.0 / 3)    # accepted A1, A3, A5

    def test_a13_baseline_key_points_only(self):
        b = self.m('baseline')
        self.assertEqual(b['claims'], 3)                                          # B1-B3; the factual claim B4 is not here
        self.assertEqual((b['final_accepted_share']['k'], b['final_accepted_share']['n']), (2, 3))  # by first verdict
        self.assertEqual((b['judge_first_pass_acceptance']['k'], b['judge_first_pass_acceptance']['n']), (2, 2))
        f = self.res['arms']['baseline']['factual_claims']['all types']
        self.assertEqual((f['claims'], f['traceable_share']['k']), (1, 0))       # untraceable by construction
        self.assertEqual((f['final_accepted_share']['k'], f['final_accepted_share']['n']), (1, 1))
        self.assertIsNone(f['pooled_recall'])                                     # factual claims never pool
        self.assertNotIn('factual_claims', self.res['arms']['A'])

    def test_a13_judge_cost_from_totals(self):
        b, f = self.m('baseline'), self.res['arms']['baseline']['factual_claims']['all types']
        self.assertAlmostEqual(b['judge_cost_usd'], 0.20)                         # B1, B3 at 0.30 / 3 each; 9.99 ignored
        self.assertAlmostEqual(b['cost_per_accepted_claim']['rate'], 0.10)        # 0.20 / 2
        self.assertAlmostEqual(f['cost_usd'], 0.10)                               # B4's share, no extraction cost
        self.assertEqual(self.res['arms']['baseline']['cached_items'], 1)

    def test_a13_warn_when_judged_arm_costs_nothing(self):
        import contextlib, io
        arms = {k: v for k, v in ARMS.items()}
        arms['A'] = dict(ARMS['A'], run=dict(ARMS['A']['run'], totals={'judge_usd': 0, 'cached_items': 0}))
        tmp = tempfile.mkdtemp(); write(tmp, arms); err = io.StringIO()
        with contextlib.redirect_stderr(err): r = report.build(tmp)
        self.assertIn('arm A: 3 items judged but judge cost is 0', err.getvalue())
        self.assertAlmostEqual(r['arms']['A']['by_type']['all types']['cost_usd'], 0.40)   # extraction only

    def test_unresolved_judged_accept_is_not_accepted(self):
        # constructed: an unresolved claim the judge accepted is held back (CL p/399#12)
        arms = dict(ARMS, A=dict(ARMS['A'], claims=ARMS['A']['claims'] + [claim('A6', 'bill-1', status='unresolved', ev=('s40',))],
                                 verdicts=dict(ARMS['A']['verdicts'], A6={'verdict': 'accept'})))
        tmp = tempfile.mkdtemp(); write(tmp, arms); r = report.build(tmp)['arms']['A']['by_type']['all types']
        self.assertEqual((r['judge_first_pass_acceptance']['k'], r['judge_first_pass_acceptance']['n']), (2, 4))  # A1, A6 of 4
        self.assertEqual((r['final_accepted_share']['k'], r['final_accepted_share']['n']), (3, 6))  # A1, A3, A5; not A6
        self.assertEqual(r['pooled_recall']['k'], 3)                              # A6 {s40} not pooled
        self.assertEqual(r['cost_per_accepted_claim']['n'], 3)

    def test_a13_baseline_needs_kind(self):
        arms = dict(ARMS, baseline=dict(ARMS['baseline'], claims=[claim('B9', 'bill-1', status='unjudged')]))
        tmp = tempfile.mkdtemp(); write(tmp, arms)
        with self.assertRaises(SystemExit): report.build(tmp)

    def test_markdown_shows_counts(self):
        md = report.markdown(self.res)
        self.assertIn('1.25 (5/4000)', md)
        self.assertIn('0.333 (1/3)', md)
        self.assertIn('n/a', md)
        self.assertIn('Factual claims (own line', md)
        self.assertIn('cached items 1', md)

if __name__ == '__main__':
    unittest.main()
