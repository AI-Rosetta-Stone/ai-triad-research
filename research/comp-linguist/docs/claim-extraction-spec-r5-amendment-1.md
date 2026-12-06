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

## A14. Cross-family judge check for the pilot (spec 5, 7.3; amendment A7; added 2026-12-05, TL-agreed p/140#317, before any stage 2 verdict exists)
The pilot judge is `gemini-3.1-pro-preview`, the same family as arms A and B and as the stored baseline (written by Gemini flash-lite models), but not as arm C (`claude-sonnet-5-5`). Same-family preference would favour baseline, A and B. A7 stated this as a caveat only; this amendment adds a check, so that every arm gets one cross-family judge: the Gemini judge for C, a Claude judge for baseline, A and B.
**Sample.** 80 claims each from the baseline (key points only, A13), A and B. Eligible: the claims the Gemini judge will be given, that is, traceable claims with evidence that are not hard-check rejected (known after stage 1, before any verdict). Allocation over the 12 documents: proportional to each document's eligible claims, largest remainder, at least 1 per document where it has any. Within a document, claims are taken in ascending order of sha256 of the string `r5-a14-20261205:<claim id>`. No random-number library, so anyone can redraw it. The sample id list is written to `<pilot-dir>/a14-sample.json` after stage 1 and BEFORE the stage 2 judge run, and its sha256 is posted on t/1269 before the run. C is not re-judged (same family as the Claude judge).
**Judge.** `claude-sonnet-5-5`, the same judge prompt, first verdict only, cap 0.50 USD inside the 6.50 total.
**Reporting.** Per arm, on the same claims, with n: acceptance under each judge, the paired difference with an exact interval (McNemar exact), and agreement.
**Reading rule (headline first).** (1) HEADLINE, cross-family only: decision rule 1 (A12: first-pass acceptance, and pooled recall as in A12) is evaluated with each arm's cross-family verdicts: Claude for baseline, A and B (on their 80-claim samples, with Wilson intervals), Gemini for C (all its judged claims). (2) The Gemini pass over all arms (as registered in 7.3). (3) The Claude pass for baseline, A and B alone. If the three evaluations agree on whether the best new arm beats the baseline by at least 10 points, that is the answer. If they do not, the report says the result depends on the judge family and draws no conclusion; re-extraction spend then goes to the PI as a question, not a recommendation. If the Claude judge's acceptance of baseline, A and B is lower than the Gemini judge's by 10 points or more on the sample, same-family preference is reported as present. Provenance: stipulated (sample size, 10-point threshold, seed).

## A15. A14 on the 6-document subset; eligibility; recall under the cross-family check (added 2026-12-05, t/1333)
(1) A14 allocates over the 12 documents. After the budget finding (t/1269, TL p/140#319) the judged comparison runs on the 6 subset documents (the lexicographically first document id of each stratum), so every A14 allocation, sample size and report line is over those 6; the sample reaches fewer than 80 claims in an arm only if it has fewer eligible claims, and the report states n per arm. (2) Eligible means traceable, with at least one evidence id, and not rejected by a hard check (status `rejected` with a non-empty first-check failure list); unresolved claims are judged and stay eligible, but a judge-accepted unresolved claim is not counted as accepted (A13). (3) The Claude verdicts are written in claimJudgeCli's own format to `arms/<arm>/cross/verdicts-detail.json` (the CLI's out-dir for that call), with the first verdict only. (4) Pooled recall cannot be re-pooled from 80-claim samples, so under the cross-family reading rule decision rule 1 is evaluated on first-pass acceptance only; the Gemini-pooled A12 recall is the only recall figure and the report says so. Provenance: stipulated.
