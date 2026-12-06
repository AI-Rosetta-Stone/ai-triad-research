# t/1350 (R13 step 1b): local NLI checker vs the r5 pilot judge. Report

Plan: `../PLAN.md`, committed 0a3f2b69f before any score. Run: `../score_judge.py`, output in `result.json` and `items-scored.jsonl` (no claim or evidence text). Model `cross-encoder/nli-deberta-v3-small` at fa2804872c3b, loaded offline from safetensors. Local, $0, no model call. Every case is **observed** unless it is labelled constructed. All thresholds are stipulated.

## Summary

The pinned local NLI checker does **not** reproduce the judge. On 1,164 de-duplicated pilot claims from arms A, B and C (108 Gemini fails, 1,056 accepts), it ranks fails above accepts with AUC 0.720 (window-clustered 95% interval [0.664, 0.771], 105 clusters; document-clustered [0.678, 0.783], effective n = 4 documents). That misses G1 (needs AUC >= 0.75 with a lower bound above 0.65). At its own decision boundary, P(entailment) < 0.5, it catches 73 of 108 judge fails (0.676, Wilson [0.583, 0.757]) and passes 692 of 1,056 judge accepts (0.655, Wilson [0.626, 0.683]). That misses G2, which needs both rates at least 0.80. Kappa is 0.140 (n = 1,164; fail prevalence 0.093 by the judge, 0.375 by the NLI). It is blind to strength changes (0 of 5 caught) and weak on missing qualifications (4 of 12). It also calls 51 of 222 accepted verbatim-copied claims not entailed, because footnote numbers and trailing fragments in the segments flip it to "neutral". Under the plan's reading rule, the checker stays deferred.

## Data

| | count |
|---|---|
| Items scored (all arms, baseline included) | 1,205 |
| Duplicate (claim, evidence) copies removed | B 53, C 61 (first copy kept in the order A, B, C) |
| Duplicates whose copies differ | 7: an A verdict against a B judge **error**, all in one ai-regulation batch. Dropped as the plan's code is written: 7 A items, 2 of them fails |
| Gemini errors excluded (primary) | B 13 (the other 7 of B's 20 are the duplicates above) |
| Primary set | **1,164**: 108 fail, 1,056 accept (A 36/361, B 28/103, C 44/592) |
| Truncated pairs (> 512 tokens) | 0 |

Sensitivity on the 7 dropped pairs (not in the plan, post hoc): with the 7 A items kept, AUC is 0.712 (110 / 1,061), fail recall 73/110 and accept recall 697/1,061. The conclusion is unchanged. The plan said "pairs whose duplicates carry different verdicts". An error is arguably not a verdict, so the stricter reading is shown here.

## Gates (reference = Gemini first verdict)

| Gate | Criterion | Result | |
|---|---|---|---|
| Guard | >= 20 fail and >= 20 accept | 108 / 1,056 | met |
| G1 ranking | AUC >= 0.75 and lower bound > 0.65 (window-clustered) | AUC 0.720 [0.664, 0.771] (108 / 1,056; 105 clusters, 2,000 resamples, seed 1257) | **FAIL** |
| G2 agreement at P(ent) < 0.5 | fail recall >= 0.80 (Wilson lower >= 0.70) and accept recall >= 0.80 (Wilson lower >= 0.70) | fail recall 73/108 = 0.676 [0.583, 0.757]; accept recall 692/1,056 = 0.655 [0.626, 0.683] | **FAIL** |

Not gated: raw agreement 0.657 (n = 1,164), Cohen's kappa 0.140, PABAK 0.314, prevalence of fail 0.093 (judge) and 0.375 (NLI). The document-clustered interval [0.678, 0.783] rests on 4 documents and is no better evidence. The Wilson intervals are per item, not clustered.

**Reading rule applied:** G1 fails, so the local checker stays deferred on this evidence. No proposal follows.

## Where it fails

**By judge fail label** (at P(ent) < 0.5; mean score = mean of 1 - P(ent); accepts: n = 1,056, mean 0.352):

| Gemini label | n | NLI fails | fail recall (Wilson) | mean score | AUC vs accepts |
|---|---|---|---|---|---|
| unsupported | 74 | 59 | 0.797 [0.692, 0.873] | 0.796 | 0.770 |
| wrong_referent | 16 | 9 | 0.562 [0.332, 0.769] | 0.605 | 0.698 |
| missing_qualification | 12 | 4 | 0.333 [0.138, 0.609] | 0.367 | 0.587 |
| strength_changed | 5 | 0 | 0.0 [0.0, 0.434] | 0.013 | (n < 10) |
| wrong_polarity | 1 | 1 | 1.0 [0.207, 1.0] | 1.000 | (n < 10) |

The checker sees "unsupported" (content missing from the evidence) about as well as step 1a's labels predicted. It does not see the subtler errors: a claim that drops a hedge or strengthens a modal still reads as entailed.

**False fails on accepted claims.** 364 of 1,056 accepts (0.345) fall below P(ent) 0.5. P(ent) is bimodal: the accept quartiles are 0.019 / 0.972 / 0.992, and the 5th percentile is 0.000. A post-hoc count, not in the plan: 222 accepted claims appear word for word (after lowercasing and stripping punctuation) inside their joined evidence, and the NLI calls 51 of them (0.230) not entailed. On inspection the evidence segments carry footnote numbers and dangling fragments from the window cut ("… general performance.49 And of course, aside from"). A **constructed** probe on that sentence: P(ent) 0.002 with the trailing fragment, 0.990 without it, and 0.984 for the bare sentence against itself. The model is sensitive to premise residue that the judge ignores. The best-single-segment variant does not help (AUC 0.665 vs 0.655 for the joined premise, on the 464 multi-segment items, 42 / 422).

## By arm

| Arm | fail / accept | AUC (window CI, clusters) | fail recall | accept recall | kappa |
|---|---|---|---|---|---|
| A | 36 / 361 | 0.749 [0.670, 0.838] (30) | 0.722 | 0.676 | 0.170 |
| B | 28 / 103 | 0.785 [0.674, 0.886] (17) | 0.750 | 0.748 | 0.399 |
| C | 44 / 592 | 0.668 [0.558, 0.768] (58) | 0.591 | 0.627 | 0.069 |

C, the densest arm, is where it does worst.

## Cross-family (A14 sample, arms A and B)

There are 137 overlap items, 132 of them with both judges' verdicts (B's sampled duplicates of A items and Gemini errors account for the rest of the 160 drawn).

| Reference | fail / accept | NLI AUC (window CI) | fail recall | accept recall | kappa |
|---|---|---|---|---|---|
| Gemini | 21 / 111 | 0.851 [0.743, 0.935] | 19/21 = 0.905 | 80/111 = 0.721 | 0.401 |
| Claude | 22 / 115 | 0.720 [0.572, 0.830] | 17/22 = 0.773 | 79/115 = 0.687 | 0.293 |
| Both judges agree | 14 / 104 | 0.885 [0.802, 0.959] | 13/14 = 0.929 | 76/104 = 0.731 | 0.359 |
| *Gemini vs Claude (ceiling)* | n = 132 | | both fail 14, Gemini only 7, Claude only 7, both accept 104 | raw 0.894 | **0.604** (PABAK 0.788; prevalence 0.159 each) |

The sample is restricted to eligible claims (traceable, with evidence, not hard-check rejected), so its AUC against Gemini is higher than on the full set. Against either judge, and against their consensus, the NLI's agreement (kappa 0.29 to 0.40) stays well below the judges' agreement with each other (0.604). Even on the cleanest reference, its accept recall is 0.73: it would reject about 1 in 4 claims both judges accept.

## Pre-filter, held out (descriptive)

The threshold that keeps fail recall >= 0.95 on arm A is a score of 0.004, i.e. call the judge unless P(ent) > 0.996 (35 of A's 36 fails caught). Applied to B and C (767 items, 72 fails), it catches 70 of 72 fails (0.972, Wilson [0.904, 0.992]) and would skip the judge on 93 items (0.121). As a pre-filter it would save about 12% of judge calls at the cost of about 3% of fails. The threshold was chosen on data, so this is a description, not a gate.

## Baseline (21, not pooled, not gated)

Gemini fails 20 of 21; the NLI fails 15 of those 20 (0.75, exact [0.509, 0.913]) and passes the 1 accept. Claude fails 19; the NLI fails 15 of those 19 (0.789, exact [0.544, 0.939]) and passes both accepts. AUC 0.85 (Gemini, 20 / 1) and 0.92 (Claude, 19 / 2), on 1 and 2 negatives, which is uninformative. The baseline claims carry the appended camp sentence (t/1344), which no evidence supports, so the NLI's "neutral" here is expected.

## Other

- Cached verdicts: 45 primary items had a cached Gemini verdict, only 1 of them a fail (AUC 0.455 on 1 / 44, uninformative). Fresh: AUC 0.721 (107 / 1,012).
- P(contradiction) alone ranks the wrong way (AUC 0.367): judge fails are mostly "neutral", not contradictions.

## Limits

- One judge run per arm is the reference. Inter-judge kappa is 0.604, so part of the NLI's disagreement is disagreement any single judge would show. The consensus row bounds this, and the gap remains.
- Four documents. Window clusters (105) are correlated within a document. The document-clustered interval is reported but rests on n = 4.
- Premise normalisation (stripping footnote markers and cut fragments) was not in the plan and was not tried. It might lift accept recall, but it would need a new pre-registered test, and it would not address strength_changed or missing_qualification.
