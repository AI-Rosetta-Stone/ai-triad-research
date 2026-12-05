# t/1251 results: Docling against the repaired baseline (CL scoring, 2026-12-05)

Frozen prereg (PREREG.md, sha256 a21a4d02...). Docling 2.156.0 run by PowerShell (C:/tmp/t1251/REPORT_docling.md); baseline = stored snapshots read through Read-SnapshotForModel after the t/1249 repairs. 25 sample PDFs, 318 stored key-point quotes (an array-valued quote is its spans joined by one space). Quote guard: Resolve-VerbatimQuote, EXACT or SNAPPED counts as resolved. Scripts and raw per-quote decisions are in this folder.

| Rule | Registered | Observed | Result |
|---|---|---|---|
| 1 M1 gain, sign test | at least +5 points and p < 0.05 | +1.26 points (baseline 268/318 = 0.843, Docling 272/318 = 0.855); 11 gains, 7 regressions; per document 5 up, 3 down, 17 tied; exact one-sided sign test p = 0.363 | FAIL |
| 2 M1b regressions | at most 2% of quotes | 7/318 = 2.20% | FAIL (narrowly) |
| 3 M2 median numeric recall | not more than 1 point under baseline | baseline 0.9956, Docling 0.9591 (3.65 points under) | FAIL |
| 4 M3 mojibake | not higher | 0 and 0 (approximate pattern, same for both) | PASS |
| 5 M4 speed | at most 30 s/page | 3.2 s/page, peak 3.05 GB, no GPU | PASS |
| 6 licence | cleared | Security t/1251#3: Docling cleared | PASS |

**Verdict under the registered rule: no integration ticket; keep the chain.** Rules 1, 2 and 3 fail.

By group (M1): interleaved stratum n=143, +2.10 points (5 gains, 2 regressions); no-array stratum n=175, +0.57 points (6 gains, 5 regressions). The 30 array-valued quotes: baseline resolves 2, Docling 5 (3 gains, 0 regressions). Overall guard decisions, baseline then Docling: exact 203 / 253, snapped 65 / 19, interleaved 33 / 27, dropped 17 / 19.

**Descriptive, not gating.** Docling output has 559 markdown table rows with a digit cell, the baseline none; line-end hyphen breaks 1.1 against 39.0 per 1,000 lines; headings 851 against 54; 6 of the 7 failure-arm stubs yield at least 3 KB of text (the seventh, a 1-page PDF, yields 0). Tables were not checked for correctness (not measured automatically; Historian blind check was reserved for a candidate that passes).

**Why rule 3 fails.** Docling drops text inside charts (axis labels), writes number ranges in a different token form, and keeps footnote markers apart; an exploratory variant that strips the baseline's own capture header leaves the gap at about 3.6 points, so the shortfall is not that artefact.

**Limits (add to those in PREREG.md).** The stored quotes were written by a model reading the baseline's text, so they match the baseline's text conventions; M1 can only show that a converter keeps what was quoted, not that its text would have been quoted better. n=25 documents and 318 quotes; 17 of 25 documents tied, so the sign test has 8 informative documents. M2 is against the union of two candidates only. The M3 pattern is approximate. Marker, MinerU and PyMuPDF4LLM are not scored (not cleared; information only); olmOCR not run (no GPU).
