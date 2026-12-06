"""t/1445: deterministic genre rules for documents whose genre is 'unknown' (PowerShell's t/1410 rules).
No model call. Provenance of every rule: STIPULATED (no human validation) until the precision check in
README.md is run; the check there is a human-read sample.
Inputs: metadata dict (url, title, source_type) and the snapshot text. Output: (genre, basis) or ('unknown', 'no rule').
Genres added to the existing set (preprint, report, transcript, lab_blog, statute): journal_article, blog_opinion, news.
Rules run in order; the first that fires wins; nothing fires -> 'unknown' (never a guess)."""
import re
from urllib.parse import urlparse

HOST = [  # (suffix or exact host, genre, basis)
    (('doi.org', 'muse.jhu.edu', 'sciencedirect.com', 'tandfonline.com', 'neurips.cc',
      'semanticscholar.org', 'researchgate.net', 'academic.oup.com', 'onlinelibrary.wiley.com', 'nature.com', 'science.org'),
     'journal_article', 'academic host'),
    (('papers.ssrn.com', 'ssrn.com', 'dash.harvard.edu', 'openreview.net', 'transformer-circuits.pub'), 'preprint', 'repository host'),
    (('substack.com', 'medium.com', 'x.com', 'twitter.com', 'pluralistic.net', 'news.ycombinator.com', 'lesswrong.com',
      'fusionaier.org', 'darioamodei.com'), 'blog_opinion', 'blog or social host'),
    (('nytimes.com', 'newyorker.com', 'forbes.com', 'venturebeat.com', 'newsbreak.com', 'nautil.us', 'washingtonpost.com', 'wired.com',
      'theatlantic.com', 'reuters.com', 'bloomberg.com', 'ft.com', 'economist.com', 'theguardian.com'), 'news', 'news host'),
    (('weforum.org', 'belfercenter.org', 'hai.stanford.edu', 'nist.gov', 'deloitte.com', 'hepi.ac.uk', 'brookings.edu', 'rand.org',
      'cset.georgetown.edu', 'oecd.org', 'un.org', 'mckinsey.com', 'pwc.com', 'oii.ox.ac.uk', 'aiindex.stanford.edu'), 'report', 'institution host'),
    (('lawfaremedia.org', 'jdsupra.com', 'law.stanford.edu'), 'blog_opinion', 'law commentary host'),
]

_HDR = {'captured', 'source', 'title', 'type', 'note', 'sources', 'example', 'examples', 'abstract', 'background', 'summary', 'conclusion', 'introduction'}
def _speakers(t):
    """Number of distinct speaker-like labels (at most 4 words, a name-shaped line start) that each occur 4 or more times at a line start."""
    from collections import Counter
    c = Counter(m.strip() for m in re.findall(r'(?m)^\s*(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s+)?([A-Z][A-Za-z.\-]+(?: [A-Z][A-Za-z.\-]+){0,3}):\s', t[:60000]))
    return sum(1 for k, v in c.items() if v >= 4 and k.lower() not in _HDR)
def _body(t):
    i = t.find('---')
    return t[i + 3:] if i >= 0 else t
TXT = [
    # structural cues in the snapshot text: all are plain-string tests
    ('statute', 'bill text cue', lambda t, h: bool(re.search(r'\bBe it enacted\b|\bA BILL\b|\b\d+(?:TH|ST|ND|RD) CONGRESS\b', _body(t)[:1500], re.I))),
    ('journal_article', 'abstract + references', lambda t, h: bool(re.search(r'(?im)^\W*abstract\b', t[:6000])) and bool(re.search(r'(?im)^\W*(references|bibliography)\b', t[-30000:]))),
    ('journal_article', 'doi + references', lambda t, h: bool(re.search(r'\b10\.\d{4,9}/\S+', t[:8000])) and bool(re.search(r'(?im)^\W*(references|bibliography)\b', t[-30000:]))),
    ('journal_article', 'keywords + references', lambda t, h: bool(re.search(r'(?im)^\W*(key ?words|index terms)\b', t[:8000])) and bool(re.search(r'(?im)^\W*(references|bibliography)\b', t[-30000:]))),
    ('journal_article', 'law review footnotes', lambda t, h: len(re.findall(r'\b\d+\s+(?:Harv|Stan|Yale|Colum|U\.|N\.Y\.U|Geo|Cal|Tex|Mich|Va)\.[A-Za-z .]{0,25}(?:L\. ?Rev|Rev\.|J\.)', t)) >= 5),
    ('report', 'executive summary cue', lambda t, h: bool(re.search(r'(?im)^\W*(executive summary|key findings)\b', t[:10000]))),
]
def host_of(url):
    return urlparse(url or '').netloc.lower().replace('www.', '')
def classify(meta, text):
    h = host_of(meta.get('url'))
    if h == 'hai.stanford.edu' and '/news' in (meta.get('url') or ''):
        return 'news', 'host: institution news path'
    for hosts, genre, basis in HOST:
        if h and any(h == x or h.endswith('.' + x) for x in hosts):
            return genre, 'host: ' + basis
    for genre, basis, fn in TXT:
        try:
            if fn(text or '', h): return genre, 'text: ' + basis
        except Exception:
            continue
    return 'unknown', 'no rule'
