# r5 pilot sample draw (t/1264, W0). Seed 12641. Two documents per stratum, six strata, so 12 documents.
# The corpus metadata has no document type (source_type is only pdf / web_article / plaintext), so strata are
# computed from the snapshot text and the title by the rules below. They are labelled "pilot strata", not document types.
# The corpus holds very few statutory texts (observed 2026-12-05: titles that name an act, with section structure and
# definitions), so that stratum is nearly its whole population. The statutory floor is 1,000 tokens, others 2,000.
# Each document must have a stored summary (the baseline arm), a snapshot that is not an extraction-failed stub,
# and a snapshot of 2,000 to 30,000 estimated tokens (words * 1.33), so the pilot stays near 165,000 tokens in total.
# Run: python -I draw.py   (writes sample.json next to this file)
import json, os, random, re

S = 'C:/Users/jsnov/repos/ai-triad-sources'
D = 'C:/Users/jsnov/repos/ai-triad-data/summaries'
HERE = os.path.dirname(os.path.abspath(__file__))

SEC = re.compile(r'\bSec(?:tion|\.)\s+\d+', re.I)
DEF = re.compile(r'\b(?:means|shall mean|is defined as|are defined as)\b', re.I)
ROW = re.compile(r'^\s*\|.+\|\s*$', re.M)
LAWTITLE = re.compile(r'^(?:The )?[A-Z][\w ,&\-]+ Act(?: of \d{4})?(?: \([^)]*\))?$')  # a title that is the name of an act
ARXIV = re.compile(r'^\d{4}\.\d{4,5}')


def stratum(meta, text):
    toks = len(text.split()) * 1.33
    st = meta.get('source_type')
    if st == 'plaintext':
        return 'transcript'
    if st == 'web_article':
        return 'web_article'
    if LAWTITLE.match((meta.get('title') or '').strip()) and len(SEC.findall(text)) >= 4 and len(DEF.findall(text)) >= 3:
        return 'statutory'
    if len(ROW.findall(text)) >= 25:
        return 'table_heavy'
    title = (meta.get('title') or '')
    if ARXIV.match(title) or re.search(r'\babstract\b', text[:3000], re.I):
        return 'paper'
    return 'report'


rows = []
for d in sorted(os.listdir(S)):
    mp, sp = f'{S}/{d}/metadata.json', f'{S}/{d}/snapshot.md'
    if d.startswith('_') or not (os.path.exists(mp) and os.path.exists(sp)):
        continue
    if not os.path.exists(f'{D}/{d}.json'):
        continue
    meta = json.load(open(mp, encoding='utf-8'))
    if meta.get('duplicate_of'):
        continue
    text = open(sp, encoding='utf-8', errors='replace').read()
    if 'PDF EXTRACTION FAILED' in text:
        continue
    toks = int(len(text.split()) * 1.33)
    sg = stratum(meta, text)
    if not (1000 if sg == 'statutory' else 2000) <= toks <= 30000:
        continue
    rows.append(dict(doc=d, title=(meta.get('title') or '')[:80], source_type=meta.get('source_type'),
                     est_tokens=toks, stratum=sg))

rnd = random.Random(12641)
sample, pop = [], {}
for s in ('statutory', 'table_heavy', 'paper', 'report', 'web_article', 'transcript'):
    pool = sorted([r for r in rows if r['stratum'] == s], key=lambda r: r['doc'])
    pop[s] = len(pool)
    rnd.shuffle(pool)
    sample += pool[:2]
out = dict(seed=12641, eligible=len(rows), stratum_population=pop, sample=sample,
           total_est_tokens=sum(r['est_tokens'] for r in sample))
json.dump(out, open(f'{HERE}/sample.json', 'w', encoding='utf-8'), indent=1)
print(pop, 'sample', len(sample), 'tokens', out['total_est_tokens'])
