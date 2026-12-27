"""t/3542: how well tested is each item, and how much force would each past rewrite have needed?

Read-only, no AI calls. All constants STIPULATED (PI question p/97#140).

Standing of an item's CURRENT wording, in points:
    tests = held challenges + 0.25 * uses without a challenge - weakened     (since the wording last changed)
    S = log2(1 + max(0, tests))
Recent change: C = reflection rewrites in the 90 days before, capped at 2.
Size of the change: Z = 0 nothing lost, 1 some entries lost, 2 most entries lost (from direction.jsonl).
Needed force = S + C + Z.  Edit strength points: 1 slight, 2 missed something, 4 partly wrong, 8 wrong.

'held' in the saved record means used and attacked, not survived (see verdict_check.py), so S measures use.

Needs direction.jsonl (run direction.py first) and changes.jsonl (build.py).
Usage: python -I -X utf8 standing.py
"""
import collections
import csv
import datetime as dt
import json
import math
import pathlib

HERE = pathlib.Path(__file__).parent
DATA = pathlib.Path('C:/Users/jsnov/repos/ai-triad-data/taxonomy/Origin')
UNCHALLENGED_WEIGHT = 0.25
RECENT_DAYS = 90
RECENT_CAP = 2


def day(s):
    return dt.date.fromisoformat(str(s)[:10])


def tests_between(record, start, end):
    """Tests dated after `start` (exclusive, None = from the beginning) and up to `end` (inclusive)."""
    held = unch = weak = 0
    for r in record:
        try:
            d = day(r.get('date'))
        except Exception:
            continue
        if (start and d <= start) or (end and d > end):
            continue
        v = r.get('verdict')
        if v == 'held':
            held += 1
        elif v in ('weakened', 'conceded', 'refuted', 'fell'):
            weak += 1
        else:
            unch += 1
    return held, unch, weak


def standing(held, unch, weak):
    return math.log2(1 + max(0.0, held + UNCHALLENGED_WEIGHT * unch - weak))


nodes = {}
verdicts = collections.Counter()
for camp in ('safetyist', 'accelerationist', 'skeptic'):
    for n in json.loads((DATA / f'{camp}.json').read_text(encoding='utf-8'))['nodes']:
        nodes[n['id']] = n
        for r in ((n.get('graph_attributes') or {}).get('debate_tested') or {}).get('record') or []:
            verdicts[r.get('verdict')] += 1
print('items', len(nodes), '| verdict values in records:', dict(verdicts))


def change_dates(n):
    return sorted(day(h['date']) for h in (n.get('description_history') or []) if h.get('source') != 'initial' and h.get('date'))


# 1. standing of every item's current wording, today
bands = collections.Counter()
whole_life = collections.Counter()
no_record = 0
for n in nodes.values():
    dtst = (n.get('graph_attributes') or {}).get('debate_tested') or {}
    rec = dtst.get('record') or []
    if not dtst:
        no_record += 1
    ch = change_dates(n)
    s_now = standing(*tests_between(rec, ch[-1] if ch else None, None))
    s_life = standing(*tests_between(rec, None, None))
    bands[min(5, int(s_now))] += 1
    whole_life[min(5, int(s_life))] += 1
print('items with no debate_tested record at all:', no_record)
print('standing of the CURRENT wording (floor of S; 5 = 5 or more):', sorted(bands.items()))
print('standing if tests of earlier wordings counted too:           ', sorted(whole_life.items()))

# 2. past rewrites: needed force at the time
direction = {}
for line in (HERE / 'direction.jsonl').read_text(encoding='utf-8').splitlines():
    x = json.loads(line)
    direction[x['row']] = x
key = json.loads((HERE / 'sample-key.json').read_text(encoding='utf-8'))
judged = {j['id']: j for j in csv.DictReader(open(HERE / 'judgments.tsv', encoding='utf-8'), delimiter='\t')}
harm_by_row = {row: judged[sid]['harm'] for sid, row in key.items() if sid in judged}
rows = [json.loads(line) for line in (HERE / 'changes.jsonl').read_text(encoding='utf-8').splitlines()]

need_all = collections.Counter()
need_by_harm = collections.defaultdict(collections.Counter)
parts = collections.defaultdict(list)
for r in rows:
    x = direction.get(r['row'])
    if r.get('kind') != 'past' or not x:
        continue
    n = nodes.get(r['node_id'])
    if not n:
        continue
    when = day(r['date'])
    rec = ((n.get('graph_attributes') or {}).get('debate_tested') or {}).get('record') or []
    earlier = [c for c in change_dates(n) if c < when]
    S = standing(*tests_between(rec, earlier[-1] if earlier else None, when))
    C = min(RECENT_CAP, sum(1 for c in earlier if (when - c).days <= RECENT_DAYS))
    Z = 0 if x['lost'] == 0 else (2 if x['lost'] * 2 > x['old_items'] else 1)
    need = S + C + Z
    level = 1 if need <= 1 else 2 if need <= 2 else 4 if need <= 4 else 8 if need <= 8 else 99
    need_all[level] += 1
    h = harm_by_row.get(r['row'])
    if h in ('Y', 'N'):
        need_by_harm[h][level] += 1
        parts[h].append((round(S, 1), C, Z))
print('\nPast rewrites that could be compared:', sum(need_all.values()))
print('weakest edit strength that would have passed (1 slight, 2 missed, 4 partly wrong, 8 wrong, 99 none):')
print('  all:', sorted(need_all.items()))
print('  hand-judged harmful:', sorted(need_by_harm['Y'].items()), 'n', sum(need_by_harm['Y'].values()))
print('  hand-judged not harmful:', sorted(need_by_harm['N'].items()), 'n', sum(need_by_harm['N'].values()))
for h in ('Y', 'N'):
    p = parts[h]
    print(f'  {h}: mean S {sum(a for a, _, _ in p) / len(p):.2f}, mean C {sum(b for _, b, _ in p) / len(p):.2f}, '
          f'mean Z {sum(c for _, _, c in p) / len(p):.2f}')
x = nodes['saf-intentions-161']
rec = x['graph_attributes']['debate_tested']['record']
ch = change_dates(x)
print('\nsaf-intentions-161: changes', [str(c) for c in ch], '| whole-life tests (held, unchallenged, weakened)', tests_between(rec, None, None),
      '| since last change', tests_between(rec, ch[-1], None), '| last_tested', x['graph_attributes']['debate_tested'].get('last_tested'))
