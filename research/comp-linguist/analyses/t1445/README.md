# t/1445: deterministic genre rules (full-run judge strata)

Rules: `genre_rules.py` (host, path and snapshot-text cues; no model call). Runner: `run_rules.py` (reads metadata from `ai-triad-sources` origin/main, snapshots from the working tree; paths are this machine's). Output: `genre-assigned.json` (doc id to genre and basis, all 701 non-duplicate documents; existing genres kept as they were).

## Coverage (observed, 701 non-duplicate documents)
Before (PowerShell, t/1410): unknown 621 (88.6%). After: unknown 383 (54.6%); the rules label 238 more.
New labels from the rules: journal_article 150 (65 abstract+references, 61 academic host, 22 doi+references, 1 keywords, 1 law-review footnotes), report 37 on top of the 11 before (26 executive-summary cue, 11 institution host), blog_opinion 32, news 13, statute 3 (bill-text cue); preprint 3 (repository host) on top of 62.
Nothing fires, so the rest stay `unknown` (no guess): mostly PDFs with no URL and no abstract or references block.

## Precision (human-read by me, one reader, no second rater; observed)
Method: random samples of rule-labelled documents, each read from title, URL and the first 300 characters of the snapshot. Rules were changed after samples 1 and 2, so only sample 3 (fresh, rules frozen, seed 3033) is the reported figure.
- Sample 1 (n=45, first rules): 5 clear errors, 2 doubtful. Fixed: transcript text rule dropped (matched header lines), bill-text cue limited to the first 1,500 characters of the body, hai.stanford.edu/news path rule, 'Captured' header excluded.
- Sample 2 (n=45, rules after fix 1): 6 clear errors, 5 doubtful, so strict precision 34/45 = 0.76. Cause: host rules that do not follow genre (jstor.org holding a Carnegie report, link.springer.com holding a WEF story, linkedin.com holding a law review article, house.gov press releases). Fixed: those three hosts and the whole legal-text host rule removed.
- **Sample 3 (n=45, final rules): 43 correct, 0 clearly wrong, 2 doubtful (an arXiv paper with an executive summary labelled report; a vendor blog labelled report). Strict precision 43/45 = 0.956, Wilson 95% [0.85, 0.99].** Genre label equivalence used: preprint and journal_article are one academic-paper class.
- Limits: the sample is mostly academic papers (journal_article 25 of 45, report 11, news 3, blog_opinion 2, statute 0, preprint 0), so the small classes are NOT established: news n=3, blog_opinion n=2, statute (3 documents) n=0 read. The reported figure is for the rule set as a whole, dominated by academic and report. A single reader and rules adjusted on two earlier samples; no second rater. Provenance class: stipulated rules, precision observed on n=45.

## Use
Judge strata (amendment 2 B8) should treat preprint and journal_article as one academic stratum (215 documents); unknown stays a stratum (383) and is reported as such. PowerShell applies `genre-assigned.json` in a data PR (new genre_basis values start with `host:` or `text:`).
