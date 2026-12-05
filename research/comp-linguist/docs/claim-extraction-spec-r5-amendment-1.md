# Claim extraction spec r5: amendment 1 (r5.1), 2026-12-05

Ticket t/1264 (W0 of t/1263). Read together with `claim-extraction-spec-r5.md`; where they differ, this amendment wins. Each item says what it replaces.

## A1. Pilot strata replace "document type" (spec 1.1.6, 7.3)
The corpus metadata holds no document type: `source_type` is `pdf` (854), `web_article` (29) or `plaintext` (3). Document type therefore cannot be a stored key, and spec 7.3's "two per document type" is replaced by **pilot strata computed by rule** (`analyses/r5-pilot/draw.py`): statutory (title names an act, at least 4 section references and 3 definitions), table-heavy (at least 25 markdown table rows), paper (arXiv-style title or an "abstract" in the first 3,000 characters), report (other PDFs), web article, transcript. Every evaluation stratifies by these strata until a document-type field exists.
**Finding (observed):** only **2** documents in the corpus qualify as statutory (the CLEAR Act and the Algorithmic Accountability Act of 2022). The definitions-and-scope pass (spec step 2) therefore serves about 0.2% of the corpus; it is kept (it is cheap and deterministic) but is not a priority and is not a pilot success criterion beyond its two documents.

## A2. Pilot sample frozen (spec 7.3)
Twelve documents, two per stratum, seed 12641, drawn from documents that have a stored summary (the baseline arm), are not extraction-failed stubs, and have 2,000 to 30,000 estimated tokens (statutory floor 1,000). Estimated total 149,477 tokens (words times 1.33). Population per stratum: statutory 2, table-heavy 30, paper 137, report 311, web article 21, transcript 2. Files: `analyses/r5-pilot/draw.py` sha256 `76cca8ff0477951ce8d7ce059e10e0251e7c6e800b12ccc1fa9862abf5c38b6e`, `sample.json` sha256 `640a7a4b675cb24361443228df5d7ed1426dd7ea7108d1b26afe74762d67923c`. The two transcript-stratum documents are the entire stratum, so its result is a case study, not a rate.

## A3. Converter dependency (spec 3.1, 4 step 1)
Geometric header removal, table header and caption attachment, page and bounding-box fields need a layout-aware converter. The current chain gives no coordinates. Until t/1251 reports, step 1 is built and the pilot is run on the **baseline parse** with the spec's repeated-line fallback (logged). Fixtures that need layout information are marked `requires_layout_converter` and are expected to fail on the baseline parse; they are reported, not counted as failures of the pipeline. If t/1251 selects a converter, the pilot documents are re-parsed under a new `parse_version` and the affected arms re-run.

## A4. Pilot cost and cap (spec 7.3, 6)
Spec 7.3's "estimated cost $5" is read as: arms A and B on the small tier (about $0.20), arm C on a strong tier (about $1.30), judging about 5,000 claims across four arms (about $3.50), the judge gate (about 400 items, about $0.30), total about **$5.30** (constructed from spec section 6; the 1,200 claims per arm rests on the 100-per-document assumption the pilot measures). **Hard cap $6.50.** Stop rule: if arm C plus judge spend reaches 60% of the cap ($3.90) before the baseline arm has been judged, stop and report. $7.40 remains in the t/1050 envelope.

## A5. Embedding-scale cuts (spec 4 steps 4, 7, 8)
The near-duplicate cut 0.88 and the no-similar-node cut 0.45 are cosine values on the current embedding model. They are re-derived if t/1243 changes the model (register section 24 lists them). Step 8's report states the model it ran on.

## A6. Baseline arm tie-up (spec 7.3)
Tying an existing claim's quote to segments is part of the pilot, not W7b. It uses the quote guard's modes: EXACT and SNAPPED tie; INTERLEAVED ties to the segments the pieces fall in; DROPPED is untraceable. The untraceable rate is reported separately and is not read as the baseline's quality (about 311 stored quotes carry cp437 damage, t/1249).

## A7. Model binding and record (spec 5, 3.3)
Extraction in production requests the alias `gemini-flash-lite-latest` (the human's decision, t/1258#2), **resolved once at run start** and used for the whole run. The run record stores `model_requested` and `model_resolved` (the concrete id and the response's `modelVersion` verbatim); a different resolved id starts a new `extract_version`. **Pilot arms and all judges use explicit pinned ids**: the judge is `gemini-3.1-pro-preview` (existing pin); arm A and B use the explicit id the alias resolves to on the day, recorded; arm C names its strong-tier model before the run and is from a different family than the judge only if the judge differs from it (arm C is an extractor, not a judge, so the different-family rule binds only the judge versus the extractor it judges: the judge is Gemini, so a Gemini extractor shares its family; the pilot reports judge acceptance for the Gemini small-tier arms with that caveat stated). Whether a Gemini response for the alias carries `modelVersion` is unverified (t/1258#2).

## A8. Early-signal rule (plan section 4)
After step 4 and before any judge spend, run arm A on two pilot documents. If the unresolved rate is above 25% or the hard-check failure rate above 30% (stipulated), stop and revise the extraction prompt (CL), at most two iterations, then report to the TL.

## A9. Fixture file format
One JSON file per fixture in `research/comp-linguist/analyses/r5-fixtures/`:
```json
{
  "id": "attr-reported-disputed-01",
  "label": "constructed",
  "step": 4,
  "requires_layout_converter": false,
  "metadata": {"title": "...", "author": "...", "date": "2024", "type": "report"},
  "heading_path": "2 > Findings",
  "segments": [{"id": "s4", "kind": "sentence", "text": "..."}],
  "expect": {
    "claims": [{"p_contains": ["Critics argue"], "e": ["s7"], "t": "emp", "a": "rep_disputed"}],
    "no_claims_from": ["s9"],
    "flags": [],
    "statuses": []
  }
}
```
A fixture passes when every expected claim is present (by `p_contains` substrings, ids, type, attribution) and nothing appears for `no_claims_from`. `label` is `constructed` until replaced by an `observed` passage found in the corpus. The Appendix C list of the spec is the checklist of cases; CL writes them (t/1266).

## A10. Cache keys cover everything that shapes a result (spec 3.3; added 2026-12-05 after Quality's finding on t/1282)
The spec names the judge cache key as (claim hash, judge model, prompt hash). Read literally, "prompt hash" is the system prompt only. The key must cover everything that shapes a verdict: the system prompt, the user-message template (how claims, evidence and flags are rendered), the call parameters (temperature, JSON mode, token limit), the parser's label set and word cap, and the model. The same rule applies to the mapping cache key of step 7 (claim hash, node id, node hash, judge, prompt). A change to any element must miss the cache; a test per element pins it. Provenance: stipulated rule, no data behind it, motivated by a possible silent reuse of stale verdicts in a research result.

## A11. Repair call format (spec Appendix A "Repair", step 5; added 2026-12-05 after review of #5989, t/1268)
The Appendix A repair text allows three answers: a corrected claim, a corrected evidence list, or `drop`. A call forced into the claims-array schema cannot express the last two. The repair call therefore has its own schema: `{action: "fix"|"drop", p?, e?, t?, s?, a?, u?}`, and one format line is appended to the user prompt (the Appendix A words are unchanged): `Answer as JSON: {"action":"fix"} plus the fields that change (p the claim text, e the evidence ids; t, s, a, u only if they change), or {"action":"drop"}.` A field the model omits keeps the original claim's value, for ALL of p, e, t, s, a and u: a repair must never change who asserts a claim or clear its unresolved list by omission. A `drop`, an unparsable answer or a second hard-check failure sets `rejected`.

## A12. Pilot decision rules: which acceptance rate, and how recall is pooled (spec 7.3; added 2026-12-05, t/1289)
Decision rules 1 and 2 of spec 7.3 say "judge acceptance rate". It means **first-pass acceptance**: first judge verdicts that are `accept` over claims with a first verdict (judge errors excluded and counted apart). The repair loop runs only on the new arms, never on the stored baseline, so the final accepted share is not comparable across arms; it is reported as a secondary figure and is not used by the rules. **Pooled recall** counts two accepted claims as the same claim when they cite evidence-id sets with Jaccard >= 0.5 within one document (stipulated; a judge-based match would add spend), unless a `pool.json` is supplied; the pilot report states which was used. The pilot input contract is the header of `analyses/r5-pilot/scoring/report.py` (docs.json, arms/<arm>/run.json, claims.jsonl, verdicts-detail.json holding the FIRST verdict).

## A13. Baseline comparison on key points; judge cost counted (spec 7.3; added 2026-12-05, t/1298)
Stored factual claims carry no quote, so they cannot be tied to segments and are untraceable by construction. Decision rule 1 (acceptance, recall) and rule 3 ("more than 10% of baseline claims untraceable") therefore use the baseline's KEY POINTS only, the stored items that carry a quote. Factual claims are reported on their own line and enter no rule. Cost per accepted claim includes the judge cost: each arm's judge spend is written to run.json and spread over documents by items judged; a verdict served from the shared judge cache costs nothing, so the count of cached items is reported beside it. In the pilot, an accepted claim is one whose FIRST judge verdict is accept (no judge-driven repair).
