# t/1286 (R13 step 1a): local NLI entailment vs the t/1129 overreach labels. Report

Comp-Linguist 2, 2026-12-05. Run under `../PLAN.md` (committed ef622a81a before any score existed). Model: `cross-encoder/nli-deberta-v3-small` at the pinned revision fa2804872c3b, loaded offline from safetensors. Local CPU, $0, no API call. Labels: one labeller (Historian), agent-labelled, not human-validated (D-18). All cases are observed.

## Summary

The local NLI score, `1 - P(entailment)` of sentence 1 given its quote, separates material overreach from supported points on the pooled t/1129 labels: **AUC 0.869, 95% document-bootstrap interval 0.787 to 0.925** (198 positives vs 60 negatives, 60 documents, 2,000 resamples, seed 1286). That **meets the pre-registered cut** (AUC >= 0.75, lower bound > 0.65), and the set is non-degenerate (at least 20 per class). Removing the 18 duplicate pairs barely moves it (0.865, 0.781 to 0.923; 185 vs 57). Three limits stand. The stored-corpus subset alone is too small to say anything (6 supported items). The score is good for ranking but a poor stand-alone filter: at P(entail) < 0.5 it flags 89% of material items, and also 40% of supported ones. On the stored corpus, 76% of key points fall below 0.5. **Construct caveat (Comp-Linguist review, p/399#3).** The label guide defines overreach as sentence 1 going beyond the quote, which is close to what NLI "neutral" means. So the score and the labels measure overlapping constructs. The pass shows the model can reproduce this labeller's judgement, not that it finds the damage that matters downstream. **Decision (Comp-Linguist):** no R12 proposal, since R12 is superseded by r5. The result is kept as the case for t/1257 step 1b, which tests it against the judge.

## Labelled set (n per stratum)

| Source | material | detail-only | supported | non-claim | Origin |
|---|---|---|---|---|---|
| s1 | 48 | 5 | 6 | 1 | stored corpus |
| prompt-test | 37 | 10 | 13 | 0 | regenerated |
| b-run | 69 | 17 | 34 | 0 | regenerated |
| c2 (60, anchors dropped) | 44 | 9 | 7 | 0 | regenerated |
| **Primary set** | **198** | excluded | **60** | excluded | |

No pair was truncated at 512 tokens (0 of 300).

## Results

| Measure | AUC | 95% interval | pos / neg | Gated |
|---|---|---|---|---|
| **Primary: 1 - P(ent), material vs supported** | **0.869** | **0.787 to 0.925** | 198 / 60 | **yes: passes** |
| Detail-only counted as negative | 0.791 | 0.735 to 0.853 | 198 / 101 | no |
| P(contradiction) alone | 0.603 | 0.515 to 0.715 | 198 / 60 | no |
| Multi-span items: best span, min of 1 - P(ent) | 0.853 | 0.687 to 1.0 | 17 / 8 | no |
| Same items, joined-quote score | 0.846 | 0.677 to 0.975 | 17 / 8 | no |
| Per source: s1 (stored) | 0.757 | 0.407 to 0.982 | 48 / 6 | no |
| Per source: prompt-test | 0.938 | 0.842 to 1.0 | 37 / 13 | no |
| Per source: b-run | 0.887 | 0.764 to 0.962 | 69 / 34 | no |
| Per source: c2 | 0.847 | 0.717 to 0.953 | 44 / 7 | no |
| **Deviation:** primary with 18 duplicate pairs removed | 0.865 | 0.781 to 0.923 | 185 / 57 | no |

**Deviation from the plan.** prompt-test and b-run share 18 identical (sentence 1, quote) pairs (their current-prompt arms). The plan did not foresee this. The registered primary is reported as run. The deduplicated figure is a sensitivity check added after the fact. The 18 pairs were labelled twice, blind, and the labeller gave the same label both times in all 18 (18/18). That is a within-rater consistency count, not inter-rater agreement.

**Median P(entailment) by label:** supported 0.914 (n = 60, IQR 0.055 to 0.988); detail-only 0.009 (n = 41); material 0.001 (n = 198). The detector is reading entailment, not contradiction: overreach shows up as "neutral" (the quote does not say it), which fits the label guide's definition.

**Operating points (descriptive, not tuned):**

| Cut | material flagged | detail-only flagged | supported flagged |
|---|---|---|---|
| P(ent) < 0.5 | 177/198 (89%) | 31/41 (76%) | 24/60 (40%) |
| P(ent) < 0.1 | 169/198 (85%) | 27/41 (66%) | 17/60 (28%) |

## Stored corpus census (no labels)

All 13,372 stored key points with a `point` and a `verbatim` (data commit 34a619c9). Argmax label: neutral 9,365 (70.0%), entailment 3,165 (23.7%), contradiction 842 (6.3%). P(entailment) quantiles: 5% 0.0002, 25% 0.0007, median 0.0037, 75% 0.347, 95% 0.994. Per camp, the median P(ent) is 0.0053 for accelerationist (n = 3,519), 0.0043 for safetyist (n = 5,191) and 0.0026 for skeptic (n = 4,662).

Read with the labelled results, most stored sentence-1s are not entailed by their own quotes. That matches t/1129's finding that sentence 1 adds interpretation to the quote. It also means a P(ent) flag would mark most of the corpus, so it cannot work as a budget gate on its own. It can only order items within a budget.

**Aside (descriptive, not an input):** Spearman's rho between P(entailment) and the stored self-rated `extraction_confidence` is 0.127 (n = 10,961 points with a numeric value; 23 distinct values).

## What this does and does not show

- It shows the pinned local model ranks overreach well on sentence 1 vs quote pairs of this kind (pooled, 60 documents). Three of the four sources are regenerated summaries, not the stored corpus.
- It does not show the result on the stored corpus specifically: s1 has 6 supported items, and its interval (0.41 to 0.98) is uninformative.
- It does not compare the local model with the r5 judge. That is step 1b (t/1257), blocked on t/1267 and t/1269.
- Factual claims vs their evidence were not measurable: evidence text is stored on 2 of 5,687 `factual_claims`.

## Files

`../PLAN.md` (pre-registration), `../score.py` (the run; the dedup block is marked DEVIATION), `labels/` (read-only copies of the Historian label files, which are not on origin/main), `pairs.jsonl` (300 labelled pairs with scores), `labelled-result.json`, `corpus-quantiles.json`.
