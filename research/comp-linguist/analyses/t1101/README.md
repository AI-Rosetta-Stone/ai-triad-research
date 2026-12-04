# t/1101 reference-set sampling (CL)

Files:
- `LABEL-GUIDE.md`: the rule for agrees / opposes / unrelated (for labellers).
- `sheet-120.md`: blind sheet, 120 items (Historian, t/1115).
- `sheet-40-pi.md`: the 40-item subset for the PI (items are the same ids and wording as in `sheet-120.md`).
- `key.json`: **NOT for labellers.** Strata, source doc, key_point index, stance, hold-out flag, 40-subset flag.
- `sample.py`: reproduces the sample (seed 1101). Run `python -I sample.py <outdir>`.

Provenance of the design: stipulated (t/1101#2). Two deviations from t/1101#2 that follow from the data, not from a choice made afterwards:

1. **Stratification uses stored proxies, not gate verdicts.** The gate's real inputs are almost all `aligned`-family, so a random draw has no `opposes` to speak of. Strata: O = 30 pairs the extractor stored as `opposed`/`strongly_opposed` (350 available; likely opposes candidates, labels decide); U = 30 pairs with `retrieval_low_confidence` (67 available; likely unrelated candidates); G = 60 gate-eligible `aligned`/`strongly_aligned` pairs, 20 per camp (10,401 available). O items are NOT in the gate's input pool; they test the judge's recall. Counts of true opposes and unrelated are unknown until labelled, so the t/1101#2 minimum of 30 each is checked after labelling, not assumed.
2. **The 40 doubly-labelled items are a stratified draw (20 O, 10 U, 10 G), not a simple random one**, so the reliability gate (>=15 opposes by adjudicated label) can be met. Hold-out: 30 items (8 O, 8 U, 14 G), flagged in `key.json`, to be scored once.

Exclusions: the t/2742 fixture's nodes (acc-intentions-047, acc-intentions-127, saf-beliefs-017) and its two source claims (TL p/140#233); key_points carrying `stance_pre_gate` (already touched by a gate pass); empty verbatim; nodes outside acc/saf/skp. One pair per key_point; 96 distinct documents. A multi-span verbatim is shown joined with spaces. Only `verbatim` is labelled; the judge's other representations (canonical proposition, attribution text) are model text and get no human label. Labellers see only camp, node text (label, dash, description with Encompasses/Excludes removed, as the gate builds it) and claim.

Also: the sheet shows opaque ids shuffled across strata; do not hand `key.json` to a labeller.

## Closing note (2026-12-04, t/1101)
Outcome: `PolarityGatePass` stays frozen; the corpus holds too few natural oppositions to build the labelled set (register, finding t/1101). Not committed here because they are large and reproducible: `pool.jsonl` (9,938 rows, from `sample.py` plus the filter in the exclusion counts), `stage1-margins.jsonl` (sha256 780d28661d6d73c98423fe7c3909fc8801226433a3b7724fffd8ba8bdab20b25, rerun with `stage1.py`), and the superseded first PI sheet. `key*.json` hold the labels' join keys and are not for labellers. Scripts read these files from this folder.
