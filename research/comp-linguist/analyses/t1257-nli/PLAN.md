# t/1286 (R13 step 1a): local NLI entailment on stored key points vs the t/1129 labels. Plan

Written and committed before any NLI score exists. Owner: Comp-Linguist 2. Reviewer: Comp-Linguist. Local compute only; no model API call. All thresholds below are **stipulated**.

**What the author had seen before writing this.** The label counts per file (below) and the label guides. Not seen: any NLI score, or any per-item pairing of label and score.

## Model and conditions

- `cross-encoder/nli-deberta-v3-small` at the pinned revision `fa2804872c3b4bd748f38c0185cc85775361e735` (`scripts/embed_model_pins.json`). Loaded through `scripts/embed_model_pins.load_cross_encoder` with `HF_HUB_OFFLINE=1` from the local HF cache, which holds `model.safetensors` at that revision. If the load needs the network or falls back to a `.bin`, stop and ask (Security's conditions).
- Label order from the model's `config.json`: 0 contradiction, 1 entailment, 2 neutral. Score = softmax over the three logits.
- Input: premise = the quote (spans joined by a single space, in stored order); hypothesis = sentence 1. Max length 512 tokens; only the premise is truncated. The count of truncated pairs is reported.
- Sentence 1 = `first_sentence(point)` from `analyses/t1129/s1_sample.py`, unchanged.

## Primary score and pre-registered cut

- **Primary score:** `1 - P(entailment)`, higher meaning more likely to overreach.
- **Primary set (labelled pairs, pooled):** positive = `material` overreach; negative = `supported`. `detail-only` and `non-claim` are excluded. Sources:
  - `s1`: 60 stored corpus key points (`analyses/t1129/key.json`; labels `management/historian/s1-labels/labels.jsonl`, severity `severity.jsonl`). Positive = `overreach` with severity `material`; negative = `supported`. Counts: 53 overreach (48 material, 5 detail-only), 6 supported, 1 non-claim.
  - `prompt-test`: 60 (`prompt-test/key.json`, both arms; labels `prompt-test-labels`). 37 material, 10 detail-only, 13 supported.
  - `b-run`: 120 (`b-run/key-b.json`, both arms; labels `b-run-labels`). 69 material, 17 detail-only, 34 supported.
  - `c2-run`: the 60 `c2` items only (`c2-run/key-c2.json`; labels `c2-run-labels`). The 20 anchors repeat `b-run` items and are dropped so that no pair counts twice. Counts over all 80: 60 material, 10 detail-only, 10 supported; the counts for the 60 are reported with the result.
  - Only `s1` comes from the stored corpus. The other three are regenerated summaries of the same kind of pair (sentence 1 vs its quote). The question here is whether the score separates pairs, so they are pooled. The `s1`-only result is reported separately.
- **Labels:** one labeller (Historian), agent-labelled, never human-validated (D-18).
- **Statistic:** ROC AUC (Mann-Whitney). Interval: 95% percentile bootstrap, **resampling documents** (clusters: items from one document are correlated), 2,000 resamples, **seed 1286**.
- **Cut for "useful" (from t/1257#1, stipulated):** AUC >= 0.75 **and** the interval's lower bound > 0.65, on the primary pooled set.
- **Non-degenerate guard:** the primary set must hold at least 20 positives and 20 negatives. If not, the result is "not interpretable", not a pass or a fail. The `s1`-only set (about 48 vs 6) is reported descriptively and never gated.

## Reported but not gated

1. AUC of the primary score with `detail-only` counted as negative (secondary label rule).
2. AUC of `P(contradiction)` alone.
3. AUC of the multi-span variant: the minimum over spans of each span's `1 - P(entailment)`, i.e. the best-supporting span, only for items with more than one span.
4. Per-source AUC (s1, prompt-test, b-run, c2), each with its n of positives and negatives.
5. **Distribution on the stored corpus:** every key point in `ai-triad-data/summaries/*.json` with both `point` and `verbatim` (13,372 at data commit 34a619c9). Quantiles (5/25/50/75/95) of P(entailment), P(contradiction) and P(neutral), overall and per camp. This is a census, so no sampling and no seed. The `s1` stratified weights (`p_incl`) are used only if a corpus-level rate is reported.
6. **Descriptive aside:** Spearman correlation of P(entailment) with the key point's `extraction_confidence` (present on 11,582 of 13,634 points), with its n. Not an input to anything.

## Not measurable here

- **Factual claims vs their evidence:** evidence text is stored on 2 of 5,687 `factual_claims` (`evidence_spans`) and on 7 key points. Reported as n and not scored.

## Reading rules

- Cut met: propose the score as a ranking and flag score for the budget in R12. That proposal is a new ticket, which Comp-Linguist decides; it is not adopted here.
- Cut not met: report AUC, interval and counts. The local NLI score is not used as an overreach detector on this evidence; step 1b on t/1257 (vs the judge) is unchanged.
- Every reported statistic carries its n of positives and negatives, and each case is labelled observed.

## Outputs

`analyses/t1257-nli/score.py` (the run), `scoring/pairs.jsonl` (labelled pairs with scores), `scoring/corpus-quantiles.json`, `scoring/report.md`. No write to the data repo.
