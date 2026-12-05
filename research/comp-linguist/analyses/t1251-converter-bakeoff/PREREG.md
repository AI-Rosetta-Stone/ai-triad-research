# t/1251 (R10): document converter bake-off. Pre-registration

Written 2026-12-05 before any candidate has been run. Every threshold below is **stipulated** (mine); none is derived from data. Parent: t/1241. Sample: `sample.json`, drawn by `draw.py` (seed 12511); both hashes are in the ticket comment that freezes this file.

## Question
Does a layout-aware PDF parser give us snapshots that the rest of the pipeline can use better than the current chain (markitdown, then pdftotext, then mutool), without losing what the current chain already gets right?

## What the corpus already shows (observed, 905 snapshots)
8% of snapshots contain a markdown table row; 48% have line-end hyphen breaks; 7 are extraction-failed stubs; 311 key-point quotes carry cp437 mojibake (t/1249); 376 stored quotes are arrays, which the quote guard produces for quotes whose letters appear in order but in pieces, a symptom of a wrong reading order.

## Order of work (fixed)
1. t/1249 reports first. If the mojibake is a decoding bug in the current chain, it is fixed (or the decode corrected in the baseline run) and the **baseline is the chain after that fix, tagged by commit**. Otherwise the baseline is the chain as it is.
2. Licence check, before any install, by Security/PM: Docling, MinerU, Marker, PyMuPDF4LLM, olmOCR. A candidate whose licence cannot be used in our hosted, MIT-licensed product is run for information only and cannot pass rule 6. (Several have copyleft or restricted terms; I have not verified any.)
3. Run. Each candidate in its own new, empty virtualenv outside the repo; scripts live elsewhere; PDFs are copied to a scratch folder and are untrusted input (never run a tool from inside it).

## Sample (frozen in `sample.json`)
25 PDFs from the 644 single, non-copy sources with a stored summary and a raw PDF: 10 whose summaries hold at least one array-valued quote ("interleaved") and 15 with none, 5 per snapshot-size tertile where the stratum exists. No interleaved document falls in the smallest tertile, so that stratum is empty. **Selection caveat:** the interleaved group was chosen on the outcome we measure, so the main measure is reported overall and by group, never only for the interleaved group. Failure arm: the 7 extraction-failed stubs, reported separately.

## Candidates
The baseline; Docling; MinerU; Marker; PyMuPDF4LLM (information only unless its licence allows it); olmOCR only if a suitable GPU exists (none was visible on the machine that drew the sample). Any model-API arm (a vision model) needs a TL go with estimate and cap and is not part of this registration.

## Measures (computed on the same scripts for every candidate)
- **M1, quote survival (primary).** For each stored key-point quote of the 25 documents (string or array), run the existing quote guard against the candidate's text and against the baseline's text. M1 = share resolving EXACT or SNAPPED on the candidate minus the share on the baseline, paired by quote, reported overall and by group. **M1b, regressions:** quotes that resolve EXACT or SNAPPED on the baseline but not on the candidate, as a share of all quotes.
- **M2, numeric recall.** Numeric tokens (digits with optional decimal and percent) recovered by the candidate as a share of the union found by all candidates on that PDF (pooled reference), per document, then the median.
- **M3, mojibake.** Count of the t/1249 pattern per document.
- **M4, throughput.** Seconds per page on our hardware, and peak memory.
- **Descriptive, not gating:** markdown table rows with a digit cell; line-end hyphen breaks per 1,000 lines; headings kept; the share of the 7 stubs that yield at least 3 KB of text. These cannot be validated automatically (a table can be well formed and wrong), so they inform the writeup only. If the primary measures separate candidates, Historian checks the first table of 8 PDFs blind (cells in the right rows and columns) for the top two.

## Rule: a candidate is worth an integration ticket only if ALL hold
1. M1 is at least +5 percentage points over the baseline, and an exact paired sign test across the 25 documents gives p below 0.05 (one-sided, gain).
2. M1b is at most 2% of quotes.
3. Median M2 is not lower than the baseline's by more than 1 percentage point.
4. M3 is not higher than the baseline's.
5. M4 is at most 30 seconds per page on our hardware, or a hosted option is named with its cost (the TL decides).
6. The licence allows use in the product (Security/PM written answer).
Otherwise: keep the chain, report which rule failed. Stop rule: any candidate that uses more than 40 hours of total CPU on the 25 PDFs is stopped and reported as too slow.

## Limits stated in advance
25 documents cannot detect a gain smaller than the one in rule 1 reliably; one corpus of policy and research PDFs, mostly English; the guard's outcomes depend on the guard (a better converter can also change which text the model quoted, but here the quotes are fixed, so M1 measures only the text); M2 is relative to a pooled union, so a token every candidate misses is invisible; table and layout quality are not measured automatically.

## Cost
No API spend. Compute is local (hours, not days; the 40-hour stop rule bounds it) and model downloads are network use only. No stored data changes; nothing is committed to the data repos.
