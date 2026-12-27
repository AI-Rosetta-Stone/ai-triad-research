"""t/3542: why are only 12 of 9,442 per-debate verdicts 'weakened'? Read-only, no AI calls.

For every 'held' entry whose debate is still saved, recompute from the debate's argument network:
the item's claims (claims whose taxonomy_refs name it), which were attacked, how they ended.
Writes verdict-sample.md: 20 'held' entries for a hand read (10 where an attacked claim ended below 0.5,
10 drawn from the rest), seed fixed.

Usage: python -I -X utf8 verdict_check.py
"""
import collections
import glob
import json
import pathlib
import random

HERE = pathlib.Path(__file__).parent
DATA = pathlib.Path('C:/Users/jsnov/repos/ai-triad-data')

entries = []
died_hist = collections.Counter()
weak_how = collections.Counter()
for camp in ('safetyist', 'accelerationist', 'skeptic'):
    for n in json.loads((DATA / 'taxonomy/Origin' / f'{camp}.json').read_text(encoding='utf-8'))['nodes']:
        for r in ((n.get('graph_attributes') or {}).get('debate_tested') or {}).get('record') or []:
            co = r.get('claim_outcomes') or {}
            if r.get('verdict') in ('held', 'weakened', 'open'):
                died_hist[(r['verdict'], min(3, co.get('died', 0)))] += 1
            if r.get('verdict') == 'weakened':
                weak_how['concession' if r.get('concession') else 'claims died'] += 1
            entries.append((n['id'], n['label'], r))
print('entries', len(entries), collections.Counter(r['verdict'] for _, _, r in entries))
print('died claims by verdict (verdict, died capped at 3):', sorted(died_hist.items()))
print('weakened entries came from:', dict(weak_how))

cache = {}


def debate(did):
    if did not in cache:
        p = DATA / 'debates' / f'debate-{did}.json'
        cache[did] = json.loads(p.read_text(encoding='utf-8')) if p.exists() else None
    return cache[did]


def refs(c):
    return {(x if isinstance(x, str) else x.get('node_id')) for x in (c.get('taxonomy_refs') or [])}


rows = []
missing = 0
for nid, label, r in entries:
    if r.get('verdict') != 'held':
        continue
    d = debate(r['debate_id'])
    if not d:
        missing += 1
        continue
    an = d.get('argument_network') or {}
    nodes = {c['id']: c for c in an.get('nodes') or []}
    edges = an.get('edges') or []
    mine = [c for c in nodes.values() if nid in refs(c) and c.get('speaker') not in ('system', 'document')]
    attacked = []
    for c in mine:
        atk = [(e, nodes.get(e['source'])) for e in edges if e.get('type') == 'attacks' and e.get('target') == c['id']]
        atk = [(e, a) for e, a in atk if a]
        if atk:
            attacked.append((c, atk))
    if not attacked:
        continue
    low = min((c.get('computed_strength') if c.get('computed_strength') is not None else 1) for c, _ in attacked)
    shared = sum(1 for c, _ in attacked if any(o is not c and refs(o) == refs(c) and o.get('speaker') == c.get('speaker')
                                               and o.get('turn_number') == c.get('turn_number') for o in mine))
    rows.append({'node': nid, 'label': label, 'debate': r['debate_id'], 'date': r.get('date'), 'low': low,
                 'attacked': attacked, 'n_claims': len(mine), 'shared': shared,
                 'saved_strongest': (r.get('strongest_attack_encountered') or {}).get('strength')})
print('held entries:', sum(1 for _, _, r in entries if r['verdict'] == 'held'), '| debate not saved:', missing,
      '| recomputed with an attacked claim:', len(rows))
for cut in (0.5, 0.3, 0.1):
    print(f'  held entries where an attacked claim of the item ended below {cut}:', sum(1 for x in rows if x['low'] < cut))
print('  attacked claims per held entry that share their item list with another claim of the same turn:',
      sum(x['shared'] for x in rows), 'of', sum(len(x['attacked']) for x in rows))

rng = random.Random(3542)
lowrows = [x for x in rows if x['low'] < 0.5]
rest = [x for x in rows if x['low'] >= 0.5]
sample = rng.sample(lowrows, min(10, len(lowrows))) + rng.sample(rest, min(10, len(rest)))
rng.shuffle(sample)
out = ['# t/3542 verdict check: 20 entries marked held, for a hand read\n']
for i, x in enumerate(sample, 1):
    out.append(f"## V{i:02d} {x['node']} \"{x['label']}\"\n\ndebate `{x['debate'][:8]}` {x['date']} | item's claims in this debate: {x['n_claims']}\n")
    for c, atk in x['attacked'][:4]:
        out.append(f"- **{c['id']}** ({c.get('speaker')}, ended {c.get('computed_strength')}, started {c.get('base_strength')}): {str(c.get('text'))[:420]}")
        for e, a in atk[:3]:
            out.append(f"  - attacked by **{a['id']}** ({a.get('speaker')}, {e.get('attack_type')}, ended {a.get('computed_strength')}): {str(a.get('text'))[:420]}")
    out.append('')
(HERE / 'verdict-sample.md').write_text('\n'.join(out), encoding='utf-8', newline='\n')
(HERE / 'verdict-sample-key.json').write_text(json.dumps(
    [{'id': f'V{i:02d}', 'node': x['node'], 'debate': x['debate'], 'low': x['low']} for i, x in enumerate(sample, 1)], indent=1), encoding='utf-8')
print('sample written:', len(sample))
