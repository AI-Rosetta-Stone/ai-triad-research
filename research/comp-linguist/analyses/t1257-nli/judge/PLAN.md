# t/1350 (R13 step 1b): local NLI checker vs the r5 pilot judge. Plan

Written and committed before any NLI score exists on these items. Owner: Comp-Linguist 2. Reviewer: Comp-Linguist. Go: p/399#31. Local compute only, no model API call, $0. Every threshold below is **stipulated** (no evidence pointer).

**Question.** Spec r5 moved the local groundedness checker to the deferred register: it comes back "if it passes the judge gate at lower cost". This step asks whether the pinned local NLI cross-encoder reproduces the strong-model judge's accept/fail verdicts on the pilot's judged claims. Step 1a (t/1286, AUC 0.869 against agent labels) is the reason to test it. That test used a label construct close to NLI "neutral" (Comp-Linguist's caveat, p/399#3). This one uses the judge's verdicts.

**What the author had seen before writing this.** Per-arm counts of verdicts and fail labels (Gemini and Claude), the item format (claim plus evidence segments), the number of (claim, evidence) duplicates (99 keys with 114 extra copies), per-arm and per-document item counts, and 63 window ids. Not seen: any NLI score on these items, or any pairing of score with verdict.

## Data (all observed)

- Source: a read-only copy of `C:/tmp/r5-pilot` (`arms/`, `a14-sample.json`, `docs.json`). Nothing is written to the pilot directory, and no pilot data is committed.
- Items: `arms/<arm>/judge-items.json` (`mutations` list: `id`, `claim`, `evidence[{id, text}]`, `window`), arms `A`, `B`, `C` and `baseline`, on the 4 judged documents (t/1269#16).
- **Primary reference:** the Gemini first verdict, `arms/<arm>/verdicts-detail.json` (`verdict` accept | fail | error; `label` on fails). Positive = `fail`, negative = `accept`. Items with `error` (B: 20, one batch) are excluded and counted.
- **Cross-family reference:** the Claude verdicts on the A14 sample, `arms/<arm>/cross/verdicts-detail.json` (baseline 21, A 80, B 80), where they overlap the primary items by id.
- **Primary set = arms A, B and C** (the pilot arms, like for like). The baseline (21 items) is reported separately and never pooled or gated: its claims carry the appended camp-alignment sentence, so its verdicts measure something else (t/1344, "not like for like", t/1269#20).
- **Duplicates:** an item whose (claim text, evidence texts in order) equals an earlier one counts once, keeping the first in the order A, B, C. Removed copies are counted, and so are any pairs whose duplicates carry different verdicts (those pairs are dropped and listed).

## Model and conditions (as in step 1a)

- `cross-encoder/nli-deberta-v3-small`, pinned revision `fa2804872c3b4bd748f38c0185cc85775361e735` (`scripts/embed_model_pins.json`), loaded with `scripts/embed_model_pins.load_cross_encoder` under `HF_HUB_OFFLINE=1` from the local cache (`model.safetensors`). If the load needs the network or falls back to `.bin`, stop and ask (Security's conditions).
- Label order from `config.json`: 0 contradiction, 1 entailment, 2 neutral; softmax over the 3 logits.
- **Input:** premise = the evidence segment texts joined by a single space, in stored order; hypothesis = the claim. Max length 512 tokens. The count of truncated pairs is reported.
- **Primary score:** `1 - P(entailment)` on the joined premise (higher = more likely fail).

## Gates (primary set; reference = Gemini)

**Guard (non-degenerate data):** at least 20 positives and 20 negatives after exclusions. If not met, the result is "not interpretable", neither pass nor fail.

**G1, ranking:** ROC AUC (Mann-Whitney) >= 0.75 **and** the 95% interval's lower bound > 0.65 (the same cut as t/1257#1 and step 1a).

**G2, agreement at a fixed operating point ("matches the judge"):** NLI says fail when P(entailment) < 0.5 (the model's own decision boundary, fixed here and not tuned). Required, both together:
- fail recall (judge fails the NLI also fails) >= 0.80 with Wilson 95% lower bound >= 0.70, **and**
- accept recall (judge accepts the NLI also accepts) >= 0.80 with Wilson 95% lower bound >= 0.70.

Requiring both rates excludes both degenerate modes: a constant checker (all accept or all fail) scores 0 on one of them, and a diverging checker fails both. Raw agreement and kappa are reported, never gated, because at this prevalence (about 9% fail: 113 of 1,278 judged A, B and C items before de-duplication) a constant "accept" already agrees about 92% of the time. Cohen's kappa is reported with its n, the prevalence of both raters and PABAK beside it, each named as such.

**Intervals:** percentile bootstrap, 2,000 resamples, **seed 1257**, resampling **clusters = (arm, window)** (claims from one window share evidence and are correlated). There are only 4 documents, so a document-clustered interval is reported as well, labelled "effective n = 4 documents". G1 is read on the window-clustered interval. If the document-clustered lower bound is <= 0.65 while the window-clustered one passes, the report says so plainly. Wilson intervals for G2's rates are per item and are labelled per-item, not clustered.

**Reading rules.**
- G1 and G2 both pass: propose bringing the checker back from the deferred register as a judge replacement candidate for a larger test. That proposal is a new ticket, and Comp-Linguist decides it; nothing is adopted here.
- G1 passes and G2 fails: the checker ranks but does not match the judge. It is at most a candidate pre-filter or ordering signal (see the descriptive pre-filter below), not a replacement.
- G1 fails: the checker stays deferred on this evidence.
- Every figure carries its n of positives and negatives (or of items), and every case is observed.

## Reported, not gated

1. **Per-class fail recall** at the G2 operating point and the mean primary score, by Gemini fail label (`unsupported`, `wrong_referent`, `strength_changed`, `missing_qualification`, `wrong_polarity`, ...), each with its n. Per-class AUC against all accepts where the class has n >= 10.
2. **Per arm** (A, B, C): AUC, the G2 rates, n.
3. **Best single segment:** score = min over segments of `1 - P(entailment)` (premise = one segment), for items with more than one segment, with AUC and n. Also P(contradiction) alone as a score.
4. **Cross-family:** on the A14 overlap (A and B; baseline separately), for each reference (Gemini, Claude, and items where the two judges agree): AUC and G2 rates with n. Gemini vs Claude agreement on the same items (raw, kappa, both prevalences) is the ceiling against which the NLI agreement is read.
5. **Pre-filter, held out:** the threshold on the primary score that keeps fail recall >= 0.95 is chosen on arm A alone, then applied to B and C. Report there the fail recall reached and the share of items it would let skip the judge, with n. This is descriptive: the threshold is chosen on data, so it is not a gate.
6. **Baseline (21):** scores, per-judge AUC if both classes have at least 1 item, n stated. Never pooled.
7. Truncated pairs; cached vs fresh verdict split; the duplicate and conflict counts.

## Outputs

`analyses/t1257-nli/judge/score_judge.py` (the run), `judge/scoring/items-scored.jsonl` (id, arm, doc, window, verdicts, scores; no claim or evidence text, so no pilot text is committed), `judge/scoring/result.json`, `judge/scoring/report.md`. No write to the pilot directory or the data repo.
