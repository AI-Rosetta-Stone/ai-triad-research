# t/1251 sample draw. Seed 12511. Stratified: 15 PDFs whose stored summaries hold >=1 array-valued (interleaved) key-point quote,
# 15 with none; within each, 5 per snapshot-size tertile. Plus the failure arm: every snapshot that is an extraction-failed stub.
# Excludes duplicate_of copies and sources with no raw PDF. Run: python -I draw.py
import glob, json, os, random, re
S = 'C:/Users/jsnov/repos/ai-triad-sources'
D = 'C:/Users/jsnov/repos/ai-triad-data/summaries'
rows = []
fail = []
for d in sorted(os.listdir(S)):
    if d.startswith('_') or not os.path.isdir(f'{S}/{d}'):
        continue
    mp, sp, raw = f'{S}/{d}/metadata.json', f'{S}/{d}/snapshot.md', f'{S}/{d}/raw'
    if not (os.path.exists(mp) and os.path.exists(sp) and os.path.isdir(raw)):
        continue
    pdfs = [f for f in os.listdir(raw) if f.lower().endswith('.pdf')]
    if not pdfs:
        continue
    m = json.load(open(mp, encoding='utf-8'))
    if m.get('duplicate_of'):
        continue
    t = open(sp, encoding='utf-8', errors='replace').read()
    if 'PDF EXTRACTION FAILED' in t:
        fail.append(dict(doc=d, pdf=pdfs[0], bytes=len(t)))
        continue
    arr = 0
    fp = f'{D}/{d}.json'
    if os.path.exists(fp):
        j = json.load(open(fp, encoding='utf-8'))
        for v in j.get('pov_summaries', {}).values():
            for kp in v.get('key_points', []):
                if isinstance(kp.get('verbatim'), list) and len(kp['verbatim']) > 1:
                    arr += 1
    rows.append(dict(doc=d, pdf=pdfs[0], bytes=len(t), arrays=arr))
rows = [r for r in rows if os.path.exists(f'{D}/{r["doc"]}.json')]
rows.sort(key=lambda r: r['bytes'])
n = len(rows)
for i, r in enumerate(rows):
    r['tertile'] = 0 if i < n / 3 else (1 if i < 2 * n / 3 else 2)
rnd = random.Random(12511)
sample = []
for has_arr in (True, False):
    for ter in (0, 1, 2):
        pool = sorted([r for r in rows if (r['arrays'] > 0) == has_arr and r['tertile'] == ter], key=lambda r: r['doc'])
        rnd.shuffle(pool)
        for r in pool[:5]:
            r = dict(r); r['stratum'] = f'{"interleaved" if has_arr else "none"}-t{ter}'
            sample.append(r)
json.dump(dict(seed=12511, population=n, sample=sample, failure_arm=fail), open('sample.json', 'w', encoding='utf-8'), indent=1)
print('population', n, 'sample', len(sample), 'failure arm', len(fail))
print({s: sum(1 for r in sample if r['stratum'] == s) for s in sorted({r['stratum'] for r in sample})})
