# t/1129 option (b): restate sentence 1 from the quote, with an overlap check. Pre-registration

Written before any (b) output or label exists. Provenance class of every threshold below: stipulated (no prior evidence fixes them; chosen from the t/1129#21 result, where n=30 per arm gave a difference CI of -0.203..+0.269, too wide to see anything under about 0.25).

## Question
Does generating sentence 1 of a key_point point as a restatement of its own quote, and rejecting a sentence 1 whose content overlaps the quote too little, lower material overreach in sentence 1 compared with the current prompt?

## Arms
- **current**: the existing summaries from the t/1129#21 current arm (scratch C:/tmp/t1109r/data/summaries, same 11 documents; no new spend).
- **restate**: same 11 documents, same pinned model and settings as the current arm, with the (b) prompt: sentence 1 must restate what the quote says using the quote's own terms (no number, named actor or strength word absent from the quote), sentence 2 onward carry interpretation. Scratch prompt files get new sha entries recorded here before the run.
- **Overlap check** (post-generation, free): content-token overlap of sentence 1 with the quote span(s), stop words removed. Threshold fixed here at 0.5 (stipulated). The pipeline regenerates per document, not per key point: a document with any key point below the threshold is re-run once with the same prompt, and the second run replaces the first in full for that document (no picking the better of two). Failures in the final output are kept and counted, not dropped. Worst case is two runs of 11 documents, inside the cap. The check, prompt block and code are in analyses/t1129/b-run/ and posted on the ticket before the run.

## Sample and labelling
- 60 key_points per arm drawn from key points that have a quote, seed 11295 for the draw and 11296 for the shuffle, both arms in one blinded sheet of 120 items (Historian).
- Labels and guide: the t/1129 prompt-test LABEL-GUIDE (supported / partly / unsupported) plus the severity split (material / minor) from SEVERITY-GUIDE. One labeller. This limits the result and is stated with it.
- Primary measure: material overreach rate in sentence 1 (material count / 60 per arm).

## Pass rule (all must hold)
1. restate minus current in material rate is at most -0.15, and the 95% Newcombe interval for the difference has an upper bound below 0.
2. Coverage: restate keeps at least 95% of the current arm's key_point count with a quote.
3. Diversity: top three-word opening share in restate is at most 0.15 and no more than 1.5x the current arm's (the t/1129#21 line raised repeated lead-ins 6 to 23).
4. Non-degenerate: both arms contain both material and not-material items. If an arm has none of one class, the result is "labeller constant" and reported as not interpretable, not as a pass.
5. Overlap-check failure after one regeneration is at most 10% of key points.

## Reading rules
- Pass on 1-5: recommend a PowerShell ticket to adopt, with a stored-summary regeneration go requested separately (a PI/TL spend decision).
- Rule 1 fails with the point estimate in (-0.15, 0): report as inconclusive with the interval, no merge.
- Point estimate at or above 0, or any of 2-3 fails: do not adopt; (b) is closed as tried.
- The result is reported with the material count per arm, the interval, the severity split, and "one labeller".
- Power note: n=60 per arm gives an interval about +-0.17 at a rate near 0.6, so a true effect smaller than 0.15 is not detectable here. That is stated, not hidden.

## Cost
- Model: restate arm only, 11 documents. The t/1129#21 run of one arm cost about $0.54. Estimate $0.55 to $1.10 with regeneration; requested cap $1.50. Judges stay pinned to gemini-3.1-pro-preview if any judge call is used (none planned; labelling is by Historian).
- Envelope: PI corpus envelope $15; about $6.45 spent; cap would leave about $7.05 unspent after the maximum.
- Historian: 120 items on one sheet, versus 60 in the last test; no model spend.
