# Claim enrichment spec v2 (passes over stored claims), 2026-12-06

Ticket t/1408 (phase 0 of the reprocessing, t/1407). Companion to `claim-extraction-spec-r5-amendment-2.md`, which defines the claim record these passes read. **r5 stays frozen**: nothing here changes the extraction call. Each pass below is a separate call over stored claims, writes its own file under `claims/v2/<doc_id>/runs/<run_id>/enrich/`, carries its own config hash, and can be redone without touching `claims.jsonl`. Every threshold is **stipulated** (no human validation behind it) unless a line says otherwise, and every threshold is fixed here **before** any pilot data is seen.

Decisions this spec implements: D-33 (every explicit claim), D-38 (claims are the base layer), D-39 (all fields, except what the pilot shows unreliable), D-40 (judge rate, section J), D-41 (budget cap), D-46 (real statements as phrases, section R).

## E0. Common rules
- A pass reads `claims.jsonl` and writes one JSONL file keyed by `claim_id`. It never edits `claims.jsonl`, and **it never edits an existing file** (TL ruling, t/1408): an enrichment rerun writes `enrich/<pass>.<config_sha256[0:12]>.jsonl` and the run's `manifest.enrich_current` gains or updates `{ <pass>: <file> }`. Runs stay immutable for claims while stance, vocabulary and the other passes can be redone; the old file stays for comparison. Readers resolve `enrich_current`. Throughout this spec, `enrich/<pass>.jsonl` means that file.
- Each file's rows carry the `call_id` of the call that produced them (the raw reply is in `calls.jsonl`), and the file's config hash is recorded in the manifest.
- A pass that cannot run for a claim writes no row for it and a WARN count per call; it never invents a default (fallbacks are logged).
- Temperature 0 where the model accepts it; the model id is pinned (never an alias), and recorded as `model_requested` and `model_resolved`.
- Model calls spend only under a ledger entry with a hard cap; a pass halts on its own cap.

## E1. Node stance (`enrich/stance.jsonl`)
**Purpose.** Link each claim to the taxonomy nodes it bears on, with a stance, so Debate, Conflicts and the QBAF precompute can find opposing evidence. The current summary pipeline yields about 99% "supports"; this pass is tested for precision on disputes before it is trusted.

**Candidates.** The claim's embedding (all-MiniLM-L6-v2, E7) against each node's description vector (the live composition). Take the top 3 nodes by cosine across **all three perspectives and the cross-cutting nodes**, not only the document's own camp. A candidate below cosine **0.45** (the no-similar-node cut, amendment 1 A5) gets `stance = none` with no model call. The 0.45 is re-derived if the embedding model changes.

**Labels** (defined once here; the gold set README must use the same text):
- `supports`: the claim asserts or entails the node's position, or a part of it.
- `disputes`: the claim asserts something incompatible with the node's position.
- `qualifies`: the claim accepts the node's position but limits it by scope, condition or exception.
- `mentions`: the claim concerns the node's topic without taking a position on the node's claim.
- `none`: unrelated.
A reported claim (`attribution` reported_*) is judged as what it says, with the holder named in the proposition; the stance field does not say whose view it is, the claim's `attribution` does.

**Call.** One pairwise call per (claim, node) with the node's label and description as the premise and the claim with its evidence text. Output `{ stance, reason }`, `reason` at most 25 words. Strong-tier or small-tier model: set by the pilot (P4); not both.

**Row.** `{ claim_id, node_id, rank, cosine, stance, reason, node_description_hash, call_id, stance_config_sha256 }`. `node_description_hash` is the hash of the node's description at the time (TL ruling, t/1408), so a node edit marks its stance rows stale without deleting them.

## E2. Claim relations (`enrich/relations.jsonl`)
Within one document only. For each claim, the 5 nearest other claims by cosine at or above **0.60** (stipulated) are paired; one call per document batch asks for `supports | contradicts | refines | none`. Row `{ claim_id, other_claim_id, relation, call_id }`; relations are stored once per unordered pair with the lower claim id first, and the relation is read from the lower id (A) to the higher id (B); `contradicts` is symmetric, `supports` and `refines` are not.

## E3. Evidence profile (`enrich/evidence_profile.jsonl`)
`{ claim_id, evidence_type: empirical_study|survey|case|expert_opinion|assertion, numbers: [string], refers_to_date, named_sources: [string], call_id }`. `numbers` and `named_sources` must appear in the claim's evidence text; a value that does not is dropped by a code check and logged, never kept.

## E4. Entities (`enrich/entities.jsonl`)
`{ claim_id, mention, start, end, entity_id, candidate, org_stance, method: alias|embedding|model, call_id }`. Offsets are into `canonical.txt`. Resolution order: case-sensitive alias match for aliases that are common words (stop-list), then embedding match against the register, then the model for leftovers. A mention that matches no `ent-*` entity is stored with `entity_id = null`, `candidate = true`, and queued for review; the register grows by review, not automatically. `org_stance` is set only for organisations, from claims attributed to them.

## E5. Vocabulary (`enrich/vocabulary.jsonl`)
`{ claim_id, term, sense, method: phrase|embedding|model|camp_default, confidence, dictionary_version, resolver_version }`. Resolution runs as its own pass after extraction through the `lib/translation` stages (phrases, then embeddings, then the model for leftovers), never inside the extraction call. `dictionary_version` is the hash of the term, sense, characteristic-phrase and sense-embedding files; `resolver_version` is the resolver code plus the embedding model id. The rerun policy (t/1381#8) applies: a change marks only the claims containing an affected term as stale. `camp_default` is the logged fallback when the resolver yields no sense.

## E6. Document analysis (`doc_analysis.json`)
One model call per document over the stored claims (not the raw document), in the shape of `analyses/reprocessing/prompts/doc-analysis-v2a.schema.json` plus `{ run_id, call_id }`: thesis (one sentence), argument structure (premises and conclusion as claim labels, mapped to `claim_id`s by the runner), counterarguments addressed, concessions made, stance toward each perspective with its basis claims, schools of thought. **Filled by code, not the model:** cited works (from E3 `named_sources`), so E6 depends on E3. **`pol-*` actions with stance are left EMPTY in v2** with a logged note: `policy_actions.json` entries carry no node link, so the E1 stance rows cannot give them (correction, t/1453; the earlier text was wrong). A later pass E1b may add them: top 3 `pol-*` by E7 cosine to the claim at or above 0.45 (the E1 cut, stipulated), stance by the E1 prompt with the action text as the position; it is unvalidated and not in the pilot. The existing debate pre-analysis prompt (`lib/debate/documentAnalysis.ts`) is not used: it re-extracts claims and has a different shape (correction, t/1453). Every claim id it cites must exist in `claims.jsonl`; a citation to a missing id is dropped and logged.

## E7. Embeddings (`enrich/embeddings.npy`, `embeddings.index.json`)
all-MiniLM-L6-v2, 384 dimensions, local, no model spend, L2-normalised, one row per claim; the index maps `claim_id` to row. Model id and sha are recorded in the manifest.

## E8. Derived key-point view (D-38)
Key points and the per-perspective summaries become **views over claims and their stance rows, computed without a model call**: a structured list of the document's claims grouped by node, ordered by node category and then by position in the document, with each claim's stance label and a link to its evidence span. It is a list, not prose. Eligibility: `status` is `accepted`, or `unjudged` when D-40's rate is 10% (flagged as unjudged); `speech_act = assertion`; `attribution` shown as "the document says" or "the document reports". A worked example for one real document is in `analyses/reprocessing/derived-keypoint-example.md`.

## J. Judge sampling (D-40)
See amendment 2, B8. `judge_rate` is `0.10` or `1.0`; the stratified draw is seeded from the run id; a document whose sampled acceptance has a Wilson lower bound below 0.80 is judged in full. The same sampling is used for the stance pass's precision audit (section P, rule P3) with its own seed.

## R. Real statements as node phrases (D-46): the pre-registered test
Applies only after the pilot, and only to claims that pass the eight rules in the design (section 10.1). Fixed here before any data:
1. **Pool.** Real statements = eligible claims (own voice or reported-endorsed; stance `supports` or `qualifies`; judge-accepted; stance link inside the P3 precision rule; capped per document and per author per node). Synthetic statements = the current `corpus_<pov>.json` non-pruned entries. Poaching gate applied to real statements as to synthetic ones.
2. **Test set.** PRIMARY: the human-labelled attribution claims (n=25 today) **plus** an expansion: 150 claims drawn with a fixed seed (4434) from the 664 pipeline-attributed claims, labelled by the cross-family judge and read by me, disagreements adjudicated and logged, so that n is at least 150. SECONDARY (direction only, never sufficient): the 664 pipeline-attributed claims. **Documents the test claims derive from are excluded from the real-statement pool** (TL ruling: the direction is test document to pool, not the reverse): every document linked to a test claim's source debate, where the link is known, contributes no real statements. If any real statement has cosine at least 0.98 to a test claim, it is removed and the run repeated (the t/4434 leakage rule).
3. **Arms.** S: synthetic only (the live corpus). R: real only. B: both pooled. Same-POV candidate pool, as in t/4434; all-node pool as sensitivity.
4. **Metric and margin.** MRR. **Pass: MRR(B) minus MRR(S) at least +0.03 on PRIMARY same-POV, with the paired-bootstrap 95% interval (10,000 resamples of claims, seed 4434) excluding 0.** The +0.03 is the margin t/4434 used for the synthetic corpus; it is kept for consistency, not derived. Coverage (the share of nodes with at least one real statement) is reported per pool; nodes with none fall back to arm S.
5. **Non-degenerate guard.** The result is also reported per perspective; a pass that holds in one perspective only is reported as such, and the real statements enter only for the perspectives where the margin holds.
6. **Preference protocol (grounding line).** 40 (claim, node) pairs drawn with seed 4434 from PRIMARY. For each, the best-matching real statement and the best-matching synthetic statement (by cosine to the claim, as `bestMatchingSyntheticStatement` does) are shown blind and in random order with the claim and the node; two raters (the cross-family judge and me, separately) pick which better grounds the node's position for that claim, or "tie". **Pass: real preferred in at least 60% of non-tie pairs with the Wilson 95% lower bound above 0.50, with at least 30 non-tie pairs.** Fewer than 30 non-tie pairs is "inconclusive", not a pass. Inter-rater agreement is reported with n and kappa and the prevalence (statistic provenance).
7. **What follows.** Real statements are shown to users only if rule 4 passes **and** the licence check the PI is confirming is done. If rule 4 fails, only the grounding-line use is evaluated, by rule 6.

## P. Pilot go/no-go rules (phase 1, t/1413)
**Sample.** The 12 documents frozen in amendment 1 A2 (seed 12641), which include the 4 judged pilot documents. **Cap** USD 5 (inside D-41's 6). Spend is logged on t/1050 after each step; the run halts on its own cap.

| # | Rule | Pass | If it fails |
|---|---|---|---|
| P1 | Extraction faithfulness | First-pass judge acceptance at least **0.876** with a document-clustered 95% interval, **on the 4 judged documents**; claims per 1,000 source tokens at least **50%** of arm A on the same documents; nonzero on **every** one of the 12 documents. | No full run: r5 extraction is revised or the sample is investigated. |
| P2 | Drop share and traceability | Dropped share of generated claims at most **35%** (arm A: 21.9%), reported with the reason split; at least **95%** of kept claims traceable (amendment 2 B2). | Under 95% traceable is a runner fault: fix before any other result is read. |
| P3 | Node stance | **Precision** on a random sample of 60 predicted-`disputes` links and 60 predicted-`supports` links (seeded, labelled by the cross-family judge and read by me, disagreements adjudicated): `disputes` Wilson lower bound at least **0.70** **and** `supports` lower bound at least **0.80**. Both classes are required (a pass cannot be had by saying everything is supports, or everything disputes). **Recall and confusion** are read from the 100-pair gold set (t/1409). The dispute **share** of all links is reported with n and is **not** a pass criterion (a minimum count rewards over-labelling). | The stance field is removed from the full run, and node links ship as `mentions` only. |
| P4 | Stance model choice | The pilot runs the stance pass with the small tier and, on the 100 gold pairs only, the strong tier; the cheaper model is chosen if its macro-F1 on the gold set is within **0.05** of the stronger. | Strong tier, cost re-projected. |
| P5 | Relations | Precision Wilson lower bound at least **0.70** on 60 sampled links. | Field removed. |
| P6 | Evidence profile | `evidence_type` agrees with the labelled sample on at least **80%** of 60 sampled claims; every stored number and named source appears in the evidence text (code check, 100%). | Field removed (code-check failure is a bug, not a model result). |
| P7 | Entities | Precision Wilson lower bound at least **0.90** on 200 sampled mentions (today's register: about 80%). | Matching fixed before the full run; if it persists, entities are shipped as `candidate` only. |
| P8 | Vocabulary | **Margin over the camp-default baseline** on `validation_set.json` (100 occurrences, 10 documents): accuracy of the resolver minus accuracy of the camp default at least **+0.10** absolute, **and** the paired bootstrap interval of the difference, resampled by document (10 documents, 2,000 resamples, seed 1257), has a lower bound above 0, **and** macro-averaged recall over senses also beats the baseline. The baseline is measured on the same 100 first. The +0.10 is about two standard errors at n = 100 (stipulated); the interval is wide, and a result inside it is reported as "inside the noise". | Resolver not shipped; camp default stays; the field is stored as `camp_default` only. |
| P9 | Run-to-run overlap | 3 documents extracted 3 times each. Per document, pair the three runs' claim sets by the amendment 2 B7 rule; overlap = matched / (|A| + |B| − matched). **Pass: median pair overlap at least 0.70 and no pair below 0.60**, and `type`, `speech_act` and `attribution` agree on at least 85% of matched pairs. | Reruns are not additive: every run is a new version and no incremental update is promised; the match table is still produced. |
| P10 | Document analysis | The thesis rated faithful by the cross-family judge and by me on at least **10 of 12** documents; every cited claim id exists. | Field removed; runtime analysis stays. |
| P11 | Cost | Measured cost per document projected to the corpus (720 documents after the duplicates are skipped, all passes, D-40's judge rate) is at most **USD 210** (the top of the design's range). **A pass does not authorise the full run**: it means the TL files the full-run budget item for the PI with the measured figure (D-41). | No full-run budget item is filed until a projection at or under USD 210 exists; the PI decides on any figure above it. |
| P12 | Partial go | Each failed field removes only that field from the full run; the extraction (P1, P2) must pass for any full run. | |

**Reporting.** Every figure with its n, its interval (document-clustered where documents are the unit) and its adjustment basis. Observed numbers are labelled observed, extrapolations constructed. A rule not reached is reported as not reached, not as passed.
