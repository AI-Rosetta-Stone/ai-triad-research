# Tests for a14_sample.py on CONSTRUCTED data (t/1333): every input is invented; expected values worked by hand.
# Run: python -X utf8 -I test_a14_sample.py
import hashlib, json, os, sys, tempfile, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import a14_sample as s

def write_arm(tmp, arm, claims):
    d = os.path.join(tmp, 'arms', arm); os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, 'claims.jsonl'), 'w', encoding='utf-8') as f:
        for c in claims: f.write(json.dumps(c) + '\n')

def c(cid, doc, kind=None, traceable=True, ev=('s1',), status='unjudged', hard=()):
    r = dict(id=cid, doc=doc, traceable=traceable, evidence=list(ev) if traceable else [], status=status, hard_check_failures=list(hard))
    if kind: r['kind'] = kind
    return r

def pilot(counts, extra=None):
    """counts: {doc: eligible claims per arm}; same counts for all three arms."""
    tmp = tempfile.mkdtemp()
    for arm in s.ARMS:
        kind = 'key_point' if arm == 'baseline' else None
        cl = [c(f'{arm}-{d}-{i}', d, kind) for d, k in counts.items() for i in range(k)]
        write_arm(tmp, arm, cl + (extra or {}).get(arm, []))
    return tmp

class AllocateTest(unittest.TestCase):
    def test_proportional_largest_remainder(self):
        # 100 eligible: quotas 80*[50,30,15,5]/100 = 40, 24, 12, 4 -> exact
        seats, n = s.allocate({'a': 50, 'b': 30, 'c': 15, 'd': 5})
        self.assertEqual((seats, n), ({'a': 40, 'b': 24, 'c': 12, 'd': 4}, 80))

    def test_remainders_and_min_one(self):
        # 6 docs, 200 eligible: quotas 0.4*[101,60,30,6,2,1] = 40.4, 24, 12, 2.4, 0.8, 0.4
        # floors 40,24,12,2,0->1,0->1 = 80 already; no free seat
        seats, n = s.allocate({'a': 101, 'b': 60, 'c': 30, 'd': 6, 'e': 2, 'f': 1})
        self.assertEqual(sum(seats.values()), 80)
        self.assertEqual((seats['e'], seats['f']), (1, 1))

    def test_free_seats_go_to_largest_remainder(self):
        # 90 eligible: quotas 80*[45,27,18]/90 = 40, 24, 16 -> exact; use [46,27,17]: 40.89, 24.0, 15.11
        # floors 40, 24, 15 = 79; one free seat -> largest remainder 'a' (0.89)
        seats, _ = s.allocate({'a': 46, 'b': 27, 'c': 17})
        self.assertEqual(seats, {'a': 41, 'b': 24, 'c': 15})

    def test_overshoot_from_min_one_taken_back(self):
        # 1000 eligible: quotas 80*[996,1,1,1,1]/1000 = 79.68, 0.08 x4 -> floors 79,0,0,0,0 -> min-one 79,1,1,1,1 = 83
        # take 3 back from docs holding > 1, smallest remainder first -> only 'a' qualifies -> 76
        seats, n = s.allocate({'a': 996, 'b': 1, 'c': 1, 'd': 1, 'e': 1})
        self.assertEqual((seats, n), ({'a': 76, 'b': 1, 'c': 1, 'd': 1, 'e': 1}, 80))

    def test_fewer_eligible_than_target(self):
        seats, n = s.allocate({'a': 20, 'b': 10, 'c': 0})
        self.assertEqual((seats, n), ({'a': 20, 'b': 10, 'c': 0}, 30))

class DrawTest(unittest.TestCase):
    DOCS = {'d1', 'd2', 'd3'}

    def test_determinism_and_check(self):
        tmp = pilot({'d1': 60, 'd2': 40, 'd3': 20, 'other': 50})
        a, b = s.draw(tmp, self.DOCS), s.draw(tmp, self.DOCS)
        self.assertEqual(a, b)
        self.assertEqual(s.main([tmp, '--docs', 'd1,d2,d3']), 0)
        self.assertEqual(s.main([tmp, '--docs', 'd1,d2,d3', '--check']), 0)
        p = os.path.join(tmp, 'a14-sample.json')
        with open(p, encoding='utf-8') as f: d = json.load(f)
        d['arms']['A']['ids'][0] = 'tampered'
        with open(p, 'w', encoding='utf-8') as f: json.dump(d, f)
        self.assertEqual(s.main([tmp, '--docs', 'd1,d2,d3', '--check']), 1)

    def test_subset_only_and_sum(self):
        tmp = pilot({'d1': 60, 'd2': 40, 'd3': 20, 'other': 50})
        r = s.draw(tmp, self.DOCS)
        for arm in s.ARMS:
            v = r['arms'][arm]
            self.assertEqual((v['n'], len(v['ids']), v['short_of_target']), (80, 80, 0))
            self.assertFalse(any('-other-' in i for i in v['ids']))
            self.assertEqual(v['allocated_by_doc'], {'d1': 40, 'd2': 27, 'd3': 13})   # 40, 26.67, 13.33 -> 40, 26+1, 13

    def test_order_is_sha256_ascending_within_document(self):
        tmp = pilot({'d1': 30, 'd2': 0, 'd3': 0})
        r = s.draw(tmp, {'d1'})
        ids = r['arms']['A']['ids']
        every = sorted((f'A-d1-{i}' for i in range(30)), key=lambda x: hashlib.sha256(('r5-a14-20261205:' + x).encode()).hexdigest())
        self.assertEqual(ids, every)                                               # 30 < 80: all, in hash order

    def test_eligibility(self):
        extra = {'baseline': [c('fact', 'd1', kind='factual_claim'), c('untr', 'd1', kind='key_point', traceable=False)],
                 'A': [c('rej', 'd1', status='rejected', hard=('numeral_in_evidence',)), c('noev', 'd1', ev=()),
                       c('unres', 'd1', status='unresolved')]}
        tmp = pilot({'d1': 2, 'd2': 0, 'd3': 0}, extra)
        r = s.draw(tmp, self.DOCS)
        self.assertEqual(r['arms']['baseline']['n'], 2)                            # factual and untraceable out
        self.assertEqual(sorted(r['arms']['A']['ids']), sorted(['A-d1-0', 'A-d1-1', 'unres']))  # rejected and no-evidence out

if __name__ == '__main__':
    unittest.main()
