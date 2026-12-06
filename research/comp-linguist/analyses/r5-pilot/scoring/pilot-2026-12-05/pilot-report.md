# r5 pilot report (t/1269, t/1344): OBSERVED data

**Everything in this report is observed.** Judge figures are agent-labelled, never human-validated (D-18). Extraction figures are extraction-only and unjudged unless a column says judged.

**Subset change, stated before any verdict (t/1269#15, #16).** The registered 6-document common subset (t/1269#13) was replaced by the 4 documents arm C completed: algorithmic-accountability-act-2022-2026 (statutory), dreyfus-revisited-third-wave-artificial-intelligence-2026 (table_heavy), ai-regulation-competition-arbitrage-regulatory-capture-2026 (paper), epistemic-boundaries-macroeconomic-realities-technical-2026-1 (report). Reason: budget, not outcome (C could not finish the 6 inside the cap). It is a completion-selected, post-hoc subset, chosen before any verdict existed; every arm is judged on the same 4. C's partial 2026-ai-laws claims are excluded. Transcript and web_article strata are missing from the judged comparison.

**Limitations** (t/1269#12 to #15): (a) effective n = 4 documents, intervals clustered by document, not claim-level; (b) the spec step 4 retry of unresolved claims was not exercised; (c) the dry run under-estimated output tokens 4.5x; (d) dry-run calibration was per model only after the second stop (Claude output per input token was 2.2x Gemini's); (e) B covers the subset documents only, so it has no 12-document rate; (f) coverage loss: no transcript, no web_article. The baseline untraceable share is partly not separable from a changed snapshot (t/1269#11: summaries record no source hash).
# r5 pilot report (spec 7.3)

Every rate is shown with its count (k/n). Judge numbers are agent-labelled, never human-validated (D-18).
Pool rule for recall: evidence Jaccard >= 0.5 (stipulated fallback).
Decision rule 1 (re-extract) uses FIRST-PASS judge acceptance (amendment A12). Final accepted share is secondary. In the pilot there is no judge-driven repair, so a claim is accepted when its status is accepted, or unjudged with a first verdict of accept (A13). An unresolved claim the judge accepted is held back: it counts in first-pass acceptance but not in accepted share, recall or cost per accepted claim. Otherwise the final accepted share equals first-pass acceptance up to its denominator (all claims, not claims with a verdict). Items where the judge returned an error carry no share of the judge cost.
The baseline rows are its KEY POINTS (A13). Stored factual claims carry no quote, so they are untraceable by construction; they are on their own lines below and enter no decision rule and no recall pool.

| arm | type | docs | claims/1k tok | out tok/claim | traceable | unresolved | judge accept, 1st pass (decision) | final accepted (secondary) | pooled recall | cost/accepted |
|---|---|---|---|---|---|---|---|---|---|---|
| A | paper | 1 | 12.14 (237/19516) | 75.7 (17946/237) | 1.000 (237/237) | 0.004 (1/237) | 0.911 (216/237) | 0.911 (216/237) | 0.691 (179/259) | $0.0009 ($0.20/216) |
| A | report | 1 | 9.10 (73/8018) | 83.5 (6094/73) | 1.000 (73/73) | 0.000 (0/73) | 0.861 (62/72) | 0.849 (62/73) | 0.420 (21/50) | $0.0010 ($0.06/62) |
| A | statutory | 1 | 6.49 (78/12022) | 183.2 (14291/78) | 1.000 (78/78) | 0.103 (8/78) | 0.974 (76/78) | 0.872 (68/78) | 0.349 (53/152) | $0.0014 ($0.09/68) |
| A | table_heavy | 1 | 2.59 (19/7344) | 143.6 (2729/19) | 1.000 (19/19) | 0.000 (0/19) | 0.706 (12/17) | 0.632 (12/19) | 0.275 (11/40) | $0.0033 ($0.04/12) |
| A | all types | 4 | 8.68 (407/46900) | 100.9 (41060/407) | 1.000 (407/407) | 0.022 (9/407) | 0.906 (366/404) | 0.880 (358/407) | 0.527 (264/501) | $0.0011 ($0.40/358) |
| B | paper | 1 | 4.46 (87/19516) | 133.1 (11581/87) | 1.000 (87/87) | 0.000 (0/87) | 0.924 (61/66) | 0.701 (61/87) | 0.193 (50/259) | $0.0015 ($0.09/61) |
| B | report | 1 | 0.00 (0/8018) | n/a | – (0/0) | – (0/0) | – (0/0) | – (0/0) | 0.000 (0/50) | – ($0.0124/0) |
| B | statutory | 1 | 4.99 (60/12022) | 227.2 (13629/60) | 1.000 (60/60) | 0.133 (8/60) | 0.933 (56/60) | 0.800 (48/60) | 0.296 (45/152) | $0.0019 ($0.09/48) |
| B | table_heavy | 1 | 6.94 (51/7344) | 90.0 (4590/51) | 1.000 (51/51) | 0.000 (0/51) | 0.608 (31/51) | 0.608 (31/51) | 0.525 (21/40) | $0.0024 ($0.08/31) |
| B | all types | 4 | 4.22 (198/46900) | 169.4 (33544/198) | 1.000 (198/198) | 0.040 (8/198) | 0.836 (148/177) | 0.707 (140/198) | 0.232 (116/501) | $0.0019 ($0.27/140) |
| C | paper | 1 | 15.12 (295/19516) | 83.1 (24513/295) | 1.000 (295/295) | 0.000 (0/295) | 0.966 (285/295) | 0.966 (285/295) | 0.919 (238/259) | $0.0019 ($0.54/285) |
| C | report | 1 | 15.47 (124/8018) | 164.9 (20447/124) | 1.000 (124/124) | 0.000 (0/124) | 0.944 (117/124) | 0.944 (117/124) | 0.920 (46/50) | $0.0030 ($0.35/117) |
| C | statutory | 1 | 13.39 (161/12022) | 156.6 (25215/161) | 1.000 (161/161) | 0.075 (12/161) | 0.937 (149/159) | 0.857 (138/161) | 0.901 (137/152) | $0.0032 ($0.45/138) |
| C | table_heavy | 1 | 16.61 (122/7344) | 347.3 (42365/122) | 1.000 (122/122) | 0.123 (15/122) | 0.840 (100/119) | 0.721 (88/122) | 0.950 (38/40) | $0.0087 ($0.77/88) |
| C | all types | 4 | 14.97 (702/46900) | 160.3 (112540/702) | 1.000 (702/702) | 0.038 (27/702) | 0.934 (651/697) | 0.895 (628/702) | 0.916 (459/501) | $0.0034 ($2.10/628) |
| baseline | paper | 1 | 0.67 (13/19516) | n/a | 0.615 (8/13) | 0.000 (0/13) | 0.000 (0/8) | 0.000 (0/13) | 0.000 (0/259) | – ($0.0097/0) |
| baseline | report | 1 | 1.25 (10/8018) | n/a | 0.800 (8/10) | 0.000 (0/10) | 0.125 (1/8) | 0.100 (1/10) | 0.020 (1/50) | $0.0097 ($0.01/1) |
| baseline | statutory | 1 | 0.50 (6/12022) | n/a | 0.667 (4/6) | 0.000 (0/6) | 0.000 (0/4) | 0.000 (0/6) | 0.000 (0/152) | – ($0.0048/0) |
| baseline | table_heavy | 1 | 1.23 (9/7344) | n/a | 0.111 (1/9) | 0.000 (0/9) | 0.000 (0/1) | 0.000 (0/9) | 0.000 (0/40) | – ($0.0012/0) |
| baseline | all types | 4 | 0.81 (38/46900) | n/a | 0.553 (21/38) | 0.000 (0/38) | 0.048 (1/21) | 0.026 (1/38) | 0.002 (1/501) | $0.0254 ($0.03/1) |

## Factual claims (own line; no rule, no recall)

| arm | type | claims | traceable | judge accept, 1st pass | accepted | cost/accepted |
|---|---|---|---|---|---|---|
| baseline | paper | 5 | 0.000 (0/5) | – (0/0) | 0.000 (0/5) | – ($0.0000/0) |
| baseline | report | 5 | 0.000 (0/5) | – (0/0) | 0.000 (0/5) | – ($0.0000/0) |
| baseline | statutory | 2 | 0.000 (0/2) | – (0/0) | 0.000 (0/2) | – ($0.0000/0) |
| baseline | table_heavy | 9 | 0.000 (0/9) | – (0/0) | 0.000 (0/9) | – ($0.0000/0) |
| baseline | all types | 21 | 0.000 (0/21) | – (0/0) | 0.000 (0/21) | – ($0.0000/0) |

## Judge spend

- **A**: judge $0.2499 on its claims; run total $0.2499; cached items 45 (cost nothing)
- **B**: judge $0.1427 on its claims; run total $0.1427; cached items 0 (cost nothing)
- **C**: judge $0.4332 on its claims; run total $0.4332; cached items 57 (cost nothing)
- **baseline**: judge $0.0254 on its claims; run total $0.0254; cached items 0 (cost nothing)

## Code checks and flags (over traceable claims, first check)

- **A** checks: cited_id_exists 0.000 (0/407); cited_id_owned 0.000 (0/407); numeral_in_evidence 0.074 (30/407) | flags: negation_added 0.010 (4/407); negation_dropped 0.106 (43/407); pointing_word_start 0.039 (16/407)
- **B** checks: cited_id_exists 0.000 (0/198); cited_id_owned 0.000 (0/198); numeral_in_evidence 0.121 (24/198) | flags: negation_added 0.045 (9/198); negation_dropped 0.040 (8/198); pointing_word_start 0.035 (7/198)
- **C** checks: cited_id_exists 0.000 (0/702); cited_id_owned 0.000 (0/702); numeral_in_evidence 0.038 (27/702) | flags: evidence_verb_upgrade 0.001 (1/702); modal_upgrade 0.003 (2/702); negation_added 0.027 (19/702); negation_dropped 0.097 (68/702); pointing_word_start 0.037 (26/702); quantifier_upgrade 0.001 (1/702)
- **baseline** checks: cited_id_exists 0.000 (0/21); cited_id_owned 0.000 (0/21); numeral_in_evidence 0.000 (0/21) | flags: negation_added 0.000 (0/21); negation_dropped 0.000 (0/21); pointing_word_start 0.000 (0/21)

## Judge failures by label (first verdict; per arm, all types)

- **A**: unsupported 0.062 (25/404); strength_changed 0.012 (5/404); missing_qualification 0.012 (5/404); wrong_attribution 0.000 (0/404); wrong_referent 0.007 (3/404); wrong_number_or_date 0.000 (0/404); wrong_polarity 0.000 (0/404); errors 0
- **B**: unsupported 0.119 (21/177); strength_changed 0.000 (0/177); missing_qualification 0.017 (3/177); wrong_attribution 0.000 (0/177); wrong_referent 0.028 (5/177); wrong_number_or_date 0.000 (0/177); wrong_polarity 0.000 (0/177); errors 20
- **C**: unsupported 0.043 (30/697); strength_changed 0.000 (0/697); missing_qualification 0.010 (7/697); wrong_attribution 0.000 (0/697); wrong_referent 0.011 (8/697); wrong_number_or_date 0.000 (0/697); wrong_polarity 0.001 (1/697); errors 0
- **baseline**: unsupported 0.952 (20/21); strength_changed 0.000 (0/21); missing_qualification 0.000 (0/21); wrong_attribution 0.000 (0/21); wrong_referent 0.000 (0/21); wrong_number_or_date 0.000 (0/21); wrong_polarity 0.000 (0/21); errors 0

Per-type breakdowns of checks, flags and labels are in pilot-report.json.

## Subset comparison: the --docs documents only (common subset, t/1269#12 to #16)

**effective n = 4 documents, intervals are clustered** (documents resampled with replacement, 2000 resamples, seed 1334, 95% percentile).

Documents: ai-regulation-competition-arbitrage-regulatory-capture-2026, algorithmic-accountability-act-2022-2026, dreyfus-revisited-third-wave-artificial-intelligence-2026, epistemic-boundaries-macroeconomic-realities-technical-2026-1.

| arm | first-pass acceptance (k/n) | 95% CI | pooled recall (k/n) | 95% CI | Δ acceptance vs baseline | 95% CI | Δ recall vs baseline | 95% CI |
|---|---|---|---|---|---|---|---|---|
| baseline | 0.048 (1/21) | [0.000, 0.111] | 0.002 (1/501) | [0.000, 0.011] | – | – | – | – |
| A | 0.906 (366/404) | [0.797, 0.948] | 0.527 (264/501) | [0.318, 0.671] | 0.858 | [0.706, 0.943] | 0.525 | [0.312, 0.671] |
| B | 0.836 (148/177) | [0.608, 0.933] (8 resamples skipped) | 0.232 (116/501) | [0.122, 0.371] | 0.789 | [0.497, 0.929] (8 resamples skipped) | 0.230 | [0.115, 0.365] |
| C | 0.934 (651/697) | [0.867, 0.962] | 0.916 (459/501) | [0.905, 0.941] | 0.886 | [0.782, 0.956] | 0.914 | [0.901, 0.935] |

**Rule 1** (a new arm beats the baseline by >= 0.10 on first-pass acceptance or pooled recall), over the 4 documents: MET. **The baseline row is not like for like; the decision rests on A, B, C (t/1269#17).** A: Δacc 0.858, Δrecall 0.525; B: Δacc 0.789, Δrecall 0.230; C: Δacc 0.886, Δrecall 0.914.

Leave one document out: without ai-regulation-competition-arbitrage-regulatory-capture-2026: MET; without algorithmic-accountability-act-2022-2026: MET; without dreyfus-revisited-third-wave-artificial-intelligence-2026: MET; without epistemic-boundaries-macroeconomic-realities-technical-2026-1: MET.
The decision does not change when any single document is left out.

**Rule 3** (baseline key points untraceable > 0.10, A13): 0.447 (17/38) over the 4 documents: MET. Without the largest document (ai-regulation-competition-arbitrage-regulatory-capture-2026): 0.480 (12/25): MET.

| document | untraceable / key points | share |
|---|---|---|
| ai-regulation-competition-arbitrage-regulatory-capture-2026 | 5/13 | 0.385 |
| algorithmic-accountability-act-2022-2026 | 2/6 | 0.333 |
| dreyfus-revisited-third-wave-artificial-intelligence-2026 | 8/9 | 0.889 |
| epistemic-boundaries-macroeconomic-realities-technical-2026-1 | 2/10 | 0.200 |

## Cross-family judge check (A14), separate from the headline above

Sample content_sha256 3d42e163c35db99c220e04d9392eb29c93364552e2f931e9f75944dcd2a43373. Claude judge on the sample of baseline, A and B; Gemini verdicts on the same claims.

| arm | both judged / sample | Gemini accept (k/n) [Wilson] | Claude accept (k/n) [Wilson] | both acc / G only / C only / both fail | Claude − Gemini [exact] | McNemar exact p | agreement | kappa |
|---|---|---|---|---|---|---|---|---|
| baseline | 21/21 | 0.048 (1/21) [0.008, 0.227] | 0.095 (2/21) [0.027, 0.289] | 1 / 0 / 1 / 19 | 0.048 [-0.045, 0.048] | 1.0000 | 0.952 | 0.644 |
| A | 80/80 | 0.887 (71/80) [0.800, 0.940] | 0.887 (71/80) [0.800, 0.940] | 66 / 5 / 5 / 4 | 0.000 [-0.078, 0.078] | 1.0000 | 0.875 | 0.374 |
| B | 75/80 | 0.827 (62/75) [0.726, 0.896] | 0.800 (60/75) [0.696, 0.875] | 58 / 4 / 2 / 11 | -0.027 [-0.073, 0.044] | 0.6875 | 0.920 | 0.737 |

Exact interval: Clopper-Pearson on the share of discordant pairs that favour Claude, conditional on the number of discordant pairs, moved to the difference scale.
Pooled over baseline, A and B: Gemini 134/176, Claude 133/176, gap 0.006: same-family preference not shown (gap < 0.10).

**A14 headline, cross-family verdicts only** (Claude for baseline, A and B on their samples; Gemini for C on all its judged claims in the subset):

- baseline: 0.095 (2/21) [Wilson 0.027, 0.289]
- A: 0.887 (71/80) [Wilson 0.800, 0.940]; Δ vs baseline 0.792
- B: 0.800 (60/75) [Wilson 0.696, 0.875]; Δ vs baseline 0.705
- C: 0.934 (651/697) [Wilson 0.913, 0.950]; Δ vs baseline 0.839
- Rule 1 on acceptance under cross-family verdicts: MET. **The baseline row is not like for like; the decision rests on A, B, C (t/1269#17).** Pooled recall is not re-evaluated here: it cannot be re-pooled from 80-claim samples, so the A12 recall above (Gemini pool) is the only recall figure.

**Limitations to state with these figures** (t/1269#11 to #13): the effective n is the number of documents above, so intervals are document-clustered, not claim-level; the step 4 unresolved retry was not exercised; the dry run under-estimated output tokens; part of the baseline untraceable share cannot be separated from a changed snapshot.


## Per document, per arm (the 4 judged documents; observed)

claims = key points for the baseline, all kept claims for a new arm. accepted follows A13/A15 (status accepted, or unjudged with a first verdict of accept; an unresolved claim the judge accepted is held back).

| document | arm | claims | traceable | judged (accept+fail) | judge errors | first-pass acceptance | accepted |
|---|---|---|---|---|---|---|---|
| algorithmic-accountability-act-2022-2026 | baseline | 6 | 4 | 4 | 0 | 0.000 (0/4) | 0 |
| algorithmic-accountability-act-2022-2026 | A | 78 | 78 | 78 | 0 | 0.974 (76/78) | 68 |
| algorithmic-accountability-act-2022-2026 | B | 60 | 60 | 60 | 0 | 0.933 (56/60) | 48 |
| algorithmic-accountability-act-2022-2026 | C | 161 | 161 | 159 | 0 | 0.937 (149/159) | 138 |
| dreyfus-revisited-third-wave-artificial-intelligence-2026 | baseline | 9 | 1 | 1 | 0 | 0.000 (0/1) | 0 |
| dreyfus-revisited-third-wave-artificial-intelligence-2026 | A | 19 | 19 | 17 | 0 | 0.706 (12/17) | 12 |
| dreyfus-revisited-third-wave-artificial-intelligence-2026 | B | 51 | 51 | 51 | 0 | 0.608 (31/51) | 31 |
| dreyfus-revisited-third-wave-artificial-intelligence-2026 | C | 122 | 122 | 119 | 0 | 0.840 (100/119) | 88 |
| ai-regulation-competition-arbitrage-regulatory-capture-2026 | baseline | 13 | 8 | 8 | 0 | 0.000 (0/8) | 0 |
| ai-regulation-competition-arbitrage-regulatory-capture-2026 | A | 237 | 237 | 237 | 0 | 0.911 (216/237) | 216 |
| ai-regulation-competition-arbitrage-regulatory-capture-2026 | B | 87 | 87 | 66 | 20 | 0.924 (61/66) | 61 |
| ai-regulation-competition-arbitrage-regulatory-capture-2026 | C | 295 | 295 | 295 | 0 | 0.966 (285/295) | 285 |
| epistemic-boundaries-macroeconomic-realities-technical-2026-1 | baseline | 10 | 8 | 8 | 0 | 0.125 (1/8) | 1 |
| epistemic-boundaries-macroeconomic-realities-technical-2026-1 | A | 73 | 73 | 72 | 0 | 0.861 (62/72) | 62 |
| epistemic-boundaries-macroeconomic-realities-technical-2026-1 | B | 0 **ARM-LEVEL FAILURE: 0 claims kept on this document** | 0 | 0 | 0 | – | 0 |
| epistemic-boundaries-macroeconomic-realities-technical-2026-1 | C | 124 | 124 | 124 | 0 | 0.944 (117/124) | 117 |

## What the baseline row measured: NOT LIKE FOR LIKE (TL t/1269#17; Comp-Linguist t/1269#20)

The baseline claim judged is the stored key point's whole `point` text, which pairs a statement of what the document says with an appended camp-alignment sentence ("This aligns with the accelerationist view that ..."). The r5 extractor prompt forbids naming a camp unless the document does. **So the baseline's 1/21 measured the appended camp-alignment sentence of the stored points, not the summaries' fidelity to their documents.** It must not be read as "the stored summaries are unfaithful".

Recounted for this report (judged items only; camp word = accelerationis*, safetyis*, skeptic*, sceptic*, case-insensitive; observed):

| arm | judged claims | claims naming a camp | median claim length (characters) |
|---|---|---|---|
| baseline | 21 | 1.000 (21/21) | 518 |
| A | 404 | 0.017 (7/404) | 170 |
| B | 177 | 0.000 (0/177) | 154 |
| C | 697 | 0.042 (29/697) | 185 |

Gemini fail reasons for the baseline that name a camp: 15 of 20.

## Baseline, n = 21 judged key points: LOW-POWERED (TL reading rule, t/1269#17)

First-pass acceptance under Gemini 0.048 (1/21), exact (Clopper-Pearson) 95% [0.001, 0.238]; under Claude 0.095 (2/21), exact [0.012, 0.304].
Every comparison against the baseline rests on these 21 items, so it is reported with this exact interval and flagged as low-powered. The recommendation must not rest on the baseline comparison alone; A versus B versus C (n in the hundreds) carries more weight.

**Baseline fail labels per judge** (first verdicts):

| label | Gemini | Claude |
|---|---|---|
| unsupported | 20 | 17 |
| missing_qualification | 0 | 1 |
| strength_changed | 0 | 1 |
| total fails | 20 of 21 | 19 of 21 |

## Baseline first-sentence sensitivity (NOT an input to any rule)

The 21 baseline points re-judged on their FIRST SENTENCE only (the statement of what the document says; first_sentence of analyses/t1129/s1_sample.py; helper baseline_s1.py, commit ad6541b2a on docs/weekly-2026-49-cl-a14-judge), same judge configuration. Judge errors are counted apart and excluded from the rate.

| judge | accept | fail (labels) | errors | acceptance, errors excluded | exact 95% |
|---|---|---|---|---|---|
| claude-sonnet-5-5 | 3 | 10 (unsupported 7, strength_changed 3) | 8 | 0.231 (3/13) | [0.050, 0.538] |
| gemini-3.1-pro-preview | 9 | 12 (unsupported 12) | 0 | 0.429 (9/21) | [0.218, 0.660] |

Against the whole-point figures above (Gemini 1/21, Claude 2/21), acceptance on the first sentence alone is higher under both judges. The n is small and the Claude pass lost 8 items to errors (one epistemic-boundaries batch), so this is a sensitivity reading only.

## A versus B versus C on the 4 documents (the comparison with weight)

| arm | model | window | claims | judged | judge errors | first-pass acceptance, errors excluded | errors counted as not accepted | exact 95% (claim-level, for reference) | accepted | cost per accepted |
|---|---|---|---|---|---|---|---|---|---|---|
| A | gemini-3.5-flash-lite | 1500 | 407 | 404 | 0 | 0.906 (366/404) | 0.906 (366/404) | [0.873, 0.933] | 358 | $0.0011 ($0.40/358) |
| B | gemini-3.5-flash-lite | 4000 | 198 | 177 | 20 | 0.836 (148/177) | 0.751 (148/197) | [0.773, 0.887] | 140 | $0.0019 ($0.27/140) |
| C | claude-sonnet-5-5 | 1500 | 702 | 697 | 0 | 0.934 (651/697) | 0.934 (651/697) | [0.913, 0.951] | 628 | $0.0034 ($2.10/628) |
The claim-level exact intervals ignore clustering by document and are narrower than the honest interval; the clustered intervals (effective n = 4) are in the subset section above. B lost 20 judge items to errors in one ai-regulation batch (counted apart, not as fails).

## Corpus cost extrapolation: CONSTRUCTED from 4 documents (not observed)

Extraction USD per source token = the arm's run.json document rows over the 4 documents; judge USD per token = the arm's totals.judge_usd (every judged item is in the 4) over the same tokens (46,900 tokens, docs.json source_tokens). Corpus = 12.4M tokens, the word-based estimate (9.34M words x 1.33); a character-based count (chars/4, as docs.json may use) may differ. Claim density, judge share and prices are taken as constant over the corpus, which 4 documents cannot support (C's cost per document varies about 4x with density, t/1269#15).

| arm | extraction USD on the 4 | judge USD on the 4 | accepted on the 4 | corpus extraction USD | corpus judge USD | corpus total USD | USD per 1,000 accepted claims |
|---|---|---|---|---|---|---|---|
| A | 0.1517 | 0.2499 | 358 | 40 | 66 | 106 | 1.12 |
| B | 0.1277 | 0.1427 | 140 | 34 | 38 | 71 | 1.93 |
| C | 1.6710 | 0.4332 | 628 | 442 | 115 | 556 | 3.35 |

**Density basis for A.** The judge figures per source token use the 4-document claim density (A 8.7 claims per 1,000 tokens). On A's 12-document density (11.2, 1680 claims over 149,477 ESTIMATED tokens) the A judge extrapolates to about 86 USD instead of 66, and extraction from the 12-document rows to about 46 instead of 40. **A total 106 to 131 USD depending on the density basis.** B and C have no 12-document run, so they have one basis only. The cost spent on B's 20 judge errors is kept in B's judge figure: it was spent.

## Claims dropped for citing no owned segment (extraction only, unjudged; observed)

Per document, from the run log of the latest run that wrote the document (a redone document keeps only its newer block). Windows per document are not recorded, so "windows in log" counts windows that logged anything: a lower bound.

| document | arm | claims kept | dropped, no owned evidence | drop share of kept + dropped | windows in log |
|---|---|---|---|---|---|
| algorithmic-accountability-act-2022-2026 | A | 78 | 13 | 0.143 (13/91) | 3 |
| algorithmic-accountability-act-2022-2026 | B | 60 | 0 | 0.000 (0/60) | 1 |
| algorithmic-accountability-act-2022-2026 | C | 161 | 0 | 0.000 (0/161) | 4 |
| dreyfus-revisited-third-wave-artificial-intelligence-2026 | A | 19 | 12 | 0.387 (12/31) | 10 |
| dreyfus-revisited-third-wave-artificial-intelligence-2026 | B | 51 | 9 | 0.150 (9/60) | 8 |
| dreyfus-revisited-third-wave-artificial-intelligence-2026 | C | 122 | 57 | 0.318 (57/179) | 23 |
| ai-regulation-competition-arbitrage-regulatory-capture-2026 | A | 237 | 26 | 0.099 (26/263) | 3 |
| ai-regulation-competition-arbitrage-regulatory-capture-2026 | B | 87 | 92 | 0.514 (92/179) | 3 |
| ai-regulation-competition-arbitrage-regulatory-capture-2026 | C | 295 | 17 | 0.054 (17/312) | 7 |
| epistemic-boundaries-macroeconomic-realities-technical-2026-1 | A | 73 | 14 | 0.161 (14/87) | 2 |
| epistemic-boundaries-macroeconomic-realities-technical-2026-1 | B | 0 | 57 | 1.000 (57/57) | 2 |
| epistemic-boundaries-macroeconomic-realities-technical-2026-1 | C | 124 | 10 | 0.075 (10/134) | 1 |

**B on epistemic-boundaries-macroeconomic-realities-technical-2026-1: 0 claims kept; the log shows 57 candidate claims, every one dropped for citing no owned segment.** This is the cause of the arm-level failure in the per-document table.

**window_kinds as stored in run.json: per run, all documents of that run, not subset-restricted.**

- A `window_kinds_last_run`: sentence: 40 windows, 443 kept, 127 dropped
- B `window_kinds`: sentence: 30 windows, 98 kept, 5 dropped; list_item: 1 windows, 13 kept, 0 dropped; table_row: 25 windows, 0 kept, 4 dropped
- B `window_kinds_last_run`: sentence: 7 windows, 87 kept, 149 dropped
- C `window_kinds`: sentence: 63 windows, 797 kept, 67 dropped; list_item: 3 windows, 21 kept, 0 dropped; table_row: 25 windows, 23 kept, 38 dropped
- C `window_kinds_last_run`: list_item: 1 windows, 0 kept, 0 dropped; sentence: 25 windows, 352 kept, 63 dropped
- Arm A has three runs (the first over its documents, then andrew-yang redone, then cognitive-trust). Only the latest run's window_kinds is stored; the first run predates the field and the middle run's is lost. The first run also counted the andrew-yang partial that was later replaced.

## Arm A over all its documents (descriptive only, unjudged outside the 4; TL t/1269#15 (3))

12 documents, 1680 claims, 11.24 claims per 1,000 tokens (denominator 149477 ESTIMATED tokens from sample.json, not measured), unresolved 0.008 (13/1680), hard-check rejected 0.004 (7/1680).
B covers the 4 documents only (no 12-document rate). Baseline key points over all 12 documents: 0.335 (72/215) untraceable.
