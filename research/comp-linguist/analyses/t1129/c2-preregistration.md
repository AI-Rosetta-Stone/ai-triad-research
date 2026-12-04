# t/1129 experiment (c2): sentence 1 paraphrased from the quote, near-copy barred. Pre-registration

Written before any (c2) output or label exists. TL go and cap: t/1129 decision after p/140#278 (hard cap $1.00). Provenance of every threshold: stipulated. The d <= -0.15, near-copy <= 5% and coverage guard are the TL's (p/140#278); the rest is CL's.

## Why (c2)
(b) restated the quote in its own words and was NOT PASS: 25% of points became near-copies (overlap >= 0.9), none of them material, and 37.4% still failed the 0.5 overlap rule. Material overreach in the non-copy items was 25/45 vs 46/60 for current (post-hoc, -0.21, CI -0.38..-0.03). (c2) asks whether a prompt that bars copying, rather than demanding overlap, lowers material overreach without turning sentence 1 into the quote. A miss closes the prompt route for sentence 1 (TL).

## Arms
- **current**: existing summaries of the same 11 documents (C:/tmp/t1129b-run/cur-same11). Its labels are the 60 current-arm labels already returned for the (b) sheet (Historian, b-run-labels/labels.jsonl), with the guide's mixed rule applied.
- **c2**: the same 11 documents, same pinned model and settings and run harness as the (b) run (flash-lite, dev key, ForceAll), scratch only, with the block in c2-run/block.txt replacing the (b) block in pov-summary-system.prompt and pov-summary-chunk-system.prompt (chunk file: dedent two spaces) and the schema clause 'Sentence 1 says what the verbatim says in other words and adds nothing; put anything else in sentences 2-3.' Nothing else differs from the (b) scratch files. PowerShell posts the three built files' sha256 before the run.
- **Free post-generation check** (c2-run/checks.py, uses b-run/overlap.py unchanged): a document with any quoted key_point whose sentence-1 overlap is >= 0.9 (near-copy) or whose sentence 1 holds a number not in its quote is re-run once; the second run replaces the first in full (no picking). Failures left in the final output are kept and counted. Worst case two runs of 11 documents.

## Sample and labelling
- 60 quoted key_points from c2 (seed 11297 for the draw, per-document cap 8, as in (b)), plus 20 anchor items: current-arm items from the (b) sheet that were already labelled, re-presented under new ids (seed 11298 for the choice and the shuffle). One blinded sheet of 80, arm hidden. Same LABEL-GUIDE as (b) (supported / detail-only / material), one labeller (Historian), one pass.
- Primary measure: material overreach rate in sentence 1.

## Pass rule (all must hold)
1. c2 minus current in material rate d <= -0.15, with the 95% Newcombe upper bound < 0 (current = the 60 labelled current items, mixed rule applied to both arms).
2. Near-copy (overlap >= 0.9) is at most 5% of c2's quoted key_points, over the whole c2 output.
3. Coverage guard: c2 has at least 95% of the current arm's quoted key_points (at least 99 of 104).
4. Diversity: top three-word opening share in c2 <= 0.15 and <= 1.5x the current arm's.
5. Non-degenerate: both arms have both material and not-material items; otherwise 'labeller constant', not interpretable.
6. Labeller consistency: on the 20 anchors, material/not-material agreement with the earlier labels is at least 80% (16 of 20). Below that the labels are not comparable across sheets and the result is reported as not interpretable. (Same labeller, same guide; memory of the earlier sheet is a limit, stated with the result.)

## Reporting (no threshold)
Material count and interval; severity split; near-copy share; share with overlap < 0.2 (sentence 1 unrelated to the quote); mean sentence-1 and quote words (copy_share.py); number-flag count; re-run count; spend.

## Reading rules
- Pass on 1-6: recommend a PowerShell ticket to adopt; stored-summary regeneration is a separate TL/PI spend decision.
- Criterion 1 fails with d in (-0.15, 0): inconclusive with the interval, prompt route closed for sentence 1 (TL).
- d >= 0, or any of 2-4 fails: do not adopt; prompt route closed.
- Criterion 5 or 6 fails: not interpretable; I report it as such and ask the TL.
- Power: n = 60 per arm gives about +-0.17 at a rate near 0.6; an effect under 0.15 is not detectable. Stated, not hidden. One labeller. Flash-lite only.

## Cost
Estimate $0.35 to $0.75 (the (b) run cost $0.674 with 9 of 11 documents re-run; here the check fires only on near-copies, 1% on current, so fewer re-runs are expected). Hard cap $1.00. Historian: 80 items, no model spend. Envelope: about $7.12 of $15 spent before this.
