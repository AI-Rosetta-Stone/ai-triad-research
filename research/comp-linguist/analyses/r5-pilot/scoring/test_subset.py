# Tests for report.py --docs (subset.py) on CONSTRUCTED data (t/1334). Every input is invented and every expected
# value is worked out by hand below; no number here is a pilot result. Run: python -X utf8 -I test_subset.py
import json, os, sys, tempfile, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import report

DOCS = {'d1': {'stratum': 'paper', 'source_tokens': 1000}, 'd2': {'stratum': 'report', 'source_tokens': 1000},
        'd3': {'stratum': 'statutory', 'source_tokens': 1000}, 'dx': {'stratum': 'paper', 'source_tokens': 1000}}
SUB = ['d1', 'd2', 'd3']

def cl(cid, doc, kind=None, traceable=True):
    c = dict(id=cid, doc=doc, status='unjudged', traceable=traceable, evidence=[cid] if traceable else [],
             hard_check_failures=[], flags=[])   # evidence = own id: no two claims pool together
    if kind: c.update(kind=kind, camp='skeptic')
    return c

def V(*ok, fail=()): return {**{i: {'verdict': 'accept'} for i in ok}, **{i: {'verdict': 'fail', 'label': 'unsupported', 'reason': 'x'} for i in fail}}

def run(docs): return {'model': 'm', 'window': 1500, 'docs': {d: {'input_tokens': 1, 'output_tokens': 1, 'extract_cost_usd': 0.0,
                                                                  'judge_cost_usd': 0.01} for d in docs}}

# baseline key points: d1 b1-b4 (2 acc, 2 fail); d2 b5,b6 untraceable + b7 acc, b8 fail; d3 b9 acc, b10 fail
BASE = [cl(f'b{i}', 'd1', 'key_point') for i in (1, 2, 3, 4)] + [cl('b5', 'd2', 'key_point', False), cl('b6', 'd2', 'key_point', False),
        cl('b7', 'd2', 'key_point'), cl('b8', 'd2', 'key_point'), cl('b9', 'd3', 'key_point'), cl('b10', 'd3', 'key_point')]
BASE_V = V('b1', 'b2', 'b7', 'b9', fail=('b3', 'b4', 'b8', 'b10'))
# arm A: d1 a1-a4 all accept; d2 a5, a6 accept; d3 a7, a8 fail; plus a claim in dx, outside the subset
A = [cl(f'a{i}', 'd1') for i in (1, 2, 3, 4)] + [cl('a5', 'd2'), cl('a6', 'd2'), cl('a7', 'd3'), cl('a8', 'd3'), cl('ax', 'dx')]
A_V = V('a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'ax', fail=('a7', 'a8'))
# arm C: d1 c1 accept, c2 fail
C = [cl('c1', 'd1'), cl('c2', 'd1')]
C_V = V('c1', fail=('c2',))

def write(tmp, sample=True):
    def dump(o, *p):
        with open(os.path.join(tmp, *p), 'w', encoding='utf-8') as f: json.dump(o, f)
    dump(DOCS, 'docs.json')
    for arm, claims, v, docs in (('baseline', BASE, BASE_V, SUB), ('A', A, A_V, SUB + ['dx']), ('C', C, C_V, SUB)):
        os.makedirs(os.path.join(tmp, 'arms', arm))
        dump(run(docs), 'arms', arm, 'run.json'); dump(v, 'arms', arm, 'verdicts-detail.json')
        with open(os.path.join(tmp, 'arms', arm, 'claims.jsonl'), 'w', encoding='utf-8') as f:
            for c in claims: f.write(json.dumps(c) + '\n')
    if sample:
        for arm in ('baseline', 'A'): os.makedirs(os.path.join(tmp, 'arms', arm, 'cross'))
        dump({'content_sha256': 'constructed', 'arms': {'baseline': {'ids': ['b1', 'b2', 'b3', 'b4', 'b7', 'b8', 'b9', 'b10']},
                                                        'A': {'ids': ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']}}}, 'a14-sample.json')
        # Claude: baseline accepts b1, b3, b9 (vs Gemini b1, b2, b7, b9); A identical to Gemini
        dump(V('b1', 'b3', 'b9', fail=('b2', 'b4', 'b7', 'b8', 'b10')), 'arms', 'baseline', 'cross', 'verdicts-detail.json')
        dump(V('a1', 'a2', 'a3', 'a4', 'a5', 'a6', fail=('a7', 'a8')), 'arms', 'A', 'cross', 'verdicts-detail.json')

class SubsetTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(); write(self.tmp); self.s = report.build(self.tmp, SUB)['subset']

    def test_headline_uses_subset_only(self):
        # baseline acceptance (2+1+1)/(4+2+2) = 4/8; A 6/8 (ax in dx is outside)
        self.assertEqual(self.s['arms']['baseline']['acceptance'][:3], (4, 8, 0.5))
        self.assertEqual(self.s['arms']['A']['acceptance'][:3], (6, 8, 0.75))
        # recall: clusters (all distinct) d1 2+4+1 = 7, d2 1+2 = 3, d3 1 -> 11; baseline 4/11, A 6/11
        self.assertEqual(self.s['arms']['baseline']['recall'][:2], (4, 11))
        self.assertEqual(self.s['arms']['A']['recall'][:2], (6, 11))
        self.assertAlmostEqual(self.s['arms']['A']['d_acceptance'][0], 0.25)
        self.assertEqual(self.s['effective_n_documents'], 3)

    def test_rule1_and_leave_one_out(self):
        r = self.s['rule1']
        self.assertTrue(r['triggered'])
        # without d1: acc 2/4 vs 2/4, recall 2/4 vs 2/4 -> not met; without d2 or d3 it stays met
        self.assertEqual(r['leave_one_out'], {'d1': False, 'd2': True, 'd3': True})
        self.assertEqual(r['changes_if_one_goes'], ['d1'])

    def test_rule3_per_document_and_largest_out(self):
        r = self.s['rule3']
        self.assertEqual(r['per_doc']['d2'][:2], (2, 4))
        self.assertEqual(r['all'][:2], (2, 10)); self.assertTrue(r['all'][3])          # 0.20 > 0.10
        self.assertEqual(r['largest_doc'], 'd2')                                        # d1, d2 tie at 4: id breaks it
        self.assertEqual(r['without_largest'][:2], (0, 6)); self.assertFalse(r['without_largest'][3])

    def test_bootstrap_is_seeded_and_brackets_the_point(self):
        again = report.build(self.tmp, SUB)['subset']
        self.assertEqual(self.s['arms']['A']['acceptance'], again['arms']['A']['acceptance'])
        k, n, p, b = self.s['arms']['A']['acceptance']
        self.assertLessEqual(b['lo'], p); self.assertGreaterEqual(b['hi'], p)
        self.assertEqual(b['valid'] + b['skipped'], 2000)

    def test_cross_family_table(self):
        b = self.s['cross_family']['arms']['baseline']
        self.assertEqual(b['table'], {'both_accept': 2, 'gemini_only': 2, 'claude_only': 1, 'both_fail': 3})
        self.assertEqual((b['gemini_accept'][:2], b['claude_accept'][:2]), ((4, 8), (3, 8)))
        self.assertAlmostEqual(b['diff_claude_minus_gemini'], -0.125)                  # (1 - 2) / 8
        self.assertAlmostEqual(b['mcnemar_exact_p'], 1.0)                              # 1 of 3 discordant
        self.assertAlmostEqual(b['agreement'], 0.625)                                  # 5 / 8
        self.assertAlmostEqual(b['kappa'], 0.25)                                       # pe = 0.5
        lo, hi = b['diff_exact_interval']; self.assertLess(lo, -0.125); self.assertGreater(hi, -0.125)
        a = self.s['cross_family']['arms']['A']
        self.assertEqual((a['diff_claude_minus_gemini'], a['mcnemar_exact_p'], a['kappa']), (0.0, 1.0, 1.0))
        p = self.s['cross_family']['pooled']                                           # 10 vs 9 of 16: gap 0.0625
        self.assertAlmostEqual(p['gap'], 0.0625); self.assertFalse(p['same_family_preference'])

    def test_headline_cross_family(self):
        h = self.s['headline_cross_family']
        self.assertEqual(h['acceptance']['baseline'][:2], (3, 8))                      # Claude on the sample
        self.assertEqual(h['acceptance']['C'][:2], (1, 2))                             # Gemini, all of C in the subset
        self.assertAlmostEqual(h['d_vs_baseline']['A'], 0.375); self.assertTrue(h['meets'])

    def test_markdown(self):
        md = report.markdown(report.build(self.tmp, SUB))
        self.assertIn('effective n = 3 documents, intervals are clustered', md)
        self.assertIn('2000 resamples, seed 1334', md)
        self.assertIn('The decision changes if one of these goes: d1', md)
        self.assertIn('Cross-family judge check (A14)', md)

    def test_no_sample_and_unknown_doc(self):
        tmp = tempfile.mkdtemp(); write(tmp, sample=False)
        self.assertIsNone(report.build(tmp, SUB)['subset']['cross_family'])
        with self.assertRaises(SystemExit): report.build(tmp, ['d1', 'nope'])

if __name__ == '__main__':
    unittest.main()
