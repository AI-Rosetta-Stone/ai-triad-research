# t/1409: stance gold set (100 claim-node pairs)

Phase 0 of the reprocessing (t/1407). Used by the pilot rule P3 and P4 in `docs/claim-enrichment-spec-v2.md` (recall and confusion for the node-stance pass; model choice). **Provenance class: stipulated.** The labels come from one cross-family model judge (`claude-sonnet-5-5`) and one reader (Comp-Linguist), with disagreements adjudicated by the reader. No human outside the project validated them (D-18).

## Label definitions
Exactly the definitions in `claim-enrichment-spec-v2.md` section E1: `supports`, `disputes`, `qualifies`, `mentions`, `none`. A reported claim is labelled by what the embedded proposition says, with the holder named in it. Refinement made during adjudication (to be folded into E1 on the next spec edit): `mentions` needs the claim to concern the **specific subject** of the node's position; a shared general domain ("AI regulation", "AI and law") is `none`.

## How it was built
1. **Pool 1 (`build_pool.py`, seed 1409, $0).** Claims: arm A pilot claims, 12 pilot documents, status not rejected (1,673). Nodes: perspective nodes (acc, saf, skp) by MiniLM top 3, cosine at least 0.45. 2,558 candidate pairs; 240 drawn round-robin over 48 cells (node camp x pilot stratum x cosine band). Leakage check: no claim had cosine 0.98 or more to any of the 664 golden attribution claims (that set has debate claims and no document ids, so no document exclusion applies).
2. **Pool 2 (`build_pool2.py`, seed 14091, $0).** Pool 1 labels gave only 4 `disputes` and 2 `qualifies` of 239, so a second pool of 140 pairs was drawn from the pairs not in pool 1, **restricted to cosine at least 0.60** (479 candidate pairs, 25 cells). An earlier version of the script also admitted claims with a negation or contrast cue; that regex was malformed (raw backspace bytes instead of word boundaries, caught by the repo's control-character check) and never matched, so the pool was cosine-only. The script is corrected to say so, and rerunning it reproduces `pool2.json` byte for byte. Pool 2 therefore leans toward closer pairs, not toward disputes by design; it still raised the dispute count (7 of 140, against 4 of 239 in pool 1).
3. **Judge labels (`label_pool.ps1`).** One call per pair, claim proposition plus node label and description (the evidence text was not sent; this deviates from spec E1 and is reported on t/1409). 380 pairs labelled; 2 replies were unparsable (sg-009, sh-101) and are excluded. Judge distribution over the 378 parsed pairs: none 174, mentions 143, supports 46, disputes 11, qualifies 4.
4. **Selection (`select_gold.py`, seed 1409).** The target quotas (25 supports, 25 disputes, 20 qualifies, 20 mentions, 10 none) could not be met: the pool held 11 disputes and 4 qualifies. All 11 and 4 were taken (the final counts, 10 and 3, are after adjudication), and the rest filled with 25 supports, 30 mentions and 30 none.
5. **Reader labels (`my_labels.json`).** I labelled the 100 items blind to the judge's label (from `blind.json`, which has no judge label), reading a **truncated** node description (first 130 to 230 characters); the judge saw the full description.
6. **Adjudication (`gold.json`).** Where reader and judge differ (24 items), I decided the final label after reading the judge's reason and, where it cited text I had not seen, the full node description. Each adjudication has a one-line reason in `gold.json`.

## Result
- **Agreement before adjudication:** 76 of 100 raw; Cohen's kappa **0.676** (n = 100; label prevalence: reader supports 24, disputes 11, qualifies 3, mentions 39, none 23; judge supports 25, disputes 11, qualifies 4, mentions 30, none 30). Most disagreement is `mentions` versus `none` (14 of 24).
- **Final composition (n = 100):** none 33, mentions 31, supports 23, disputes 10, qualifies 3. Camps: acc 33, saf 34, skp 33.
- **The final labels equal the judge's on 93 and the reader's on 83**: the judge was right more often on the disagreements, because I read truncated descriptions.

## What this set can and cannot support (read before using it)
- **Disputes: 10 positives.** A recall estimate on 10 positives has a Wilson 95% interval of roughly 0.5 wide (for example 8 of 10 gives about 0.49 to 0.94). Use the set for **confusion patterns**, not for a recall figure with a tight interval.
- **Qualifies: 3 positives.** No recall figure is usable; the pilot reports qualifies as counts only.
- **Prevalence is not natural.** The set is stratified, and pool 2 is restricted to close pairs. Precision cannot be read from it; precision for `disputes` and `supports` comes from the pilot's own sample of predicted links (P3).
- **Natural rate of disputes (observed on pool 1, the unenriched pool):** 4 of 239 labelled pairs (about 1.7%). With only that many disputes among candidate links, the stance pass will have few `disputes` to find; this bears on the "99% supports" concern in the design, and it means P3's dispute precision sample (60 predicted disputes) may not be fillable from the pilot's 12 documents. If fewer than 60 are predicted, the pilot reports precision on all of them with its interval and says so.

## Files
`build_pool.py`, `build_pool2.py`, `label_pool.ps1`, `select_gold.py`; `pool.json`, `pool2.json` (candidates); `blind.json` (the 100 items without any label); `my_labels.json` (reader labels, written before the key was read); `gold.json` (reader, judge and final labels with adjudication notes). The judge's raw replies for all 380 pairs are in `C:/tmp/r5-q/gold-labels*.jsonl` on the working machine and are not committed.

## Spend
Judge labelling: 380 calls; 0.75687 USD measured (0.00598 + 0.47014 + 0.28075), registry price, under the 0.80 cap set on t/1050#86. Reader labelling: no model call.
