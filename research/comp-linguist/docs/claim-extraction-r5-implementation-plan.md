# Claim extraction r5: implementation plan

**Author:** Computational Linguist, 2026-12-05. **Spec:** `claim-extraction-spec-r5.md` (final for implementation). **Parent ticket:** see section 7. Nothing here changes the spec; where the spec has a gap, the gap is listed in section 2 and fixed in the spec by me, not by the implementer.

## 1. Shape of the work

Eight work packages, built in the order of spec section 8. Two **gates** decide whether later packages happen at all: the **judge gate** (spec 7.2: nothing judged reaches a debater until it passes) and the **pilot decision** (spec 7.3: re-extract, or keep the existing extractions and convert them). Everything after the pilot depends on that decision, so the plan is built to reach the pilot as cheaply as possible and to make no corpus-wide commitment before it.

```
W0 decisions and spec fixes ──┐
W1 segment store (step 1) ────┼─> W2 context, windows, extract, checks (steps 2-5) ─┐
W3 fixtures ──────────────────┘                                                    ├─> W5 pilot ─> W6 decision ─┬─> W7a full extraction ─┐
W4 faithfulness judge + gate (step 6) ─────────────────────────────────────────────┘                             └─> W7b convert existing ─┴─> W8 mapping (7) ─> W9 concepts (8)
```

## 2. Gaps found in the spec (CL fixes these first, in W0)

1. **Converter dependency.** Step 1.2 (geometric header removal), 3.1 (table header and caption attachment) and the page and bounding-box fields need a layout-aware converter. The current chain (markitdown, then pdftotext, then mutool) gives no coordinates. The spec's fallbacks cover headers only. Until t/1251 reports, W1 is built against the **baseline converter with the fallbacks**, and every table-dependent fixture is marked `requires layout converter` and is expected to fail on the baseline. The pilot runs on the baseline parse. If t/1251 selects a converter, that is a new `parse_version` and the pilot's parsing is re-run for the pilot documents only.
2. **Pilot cost line.** The spec says "estimated cost $5". My arithmetic from the spec's own table (constructed): the pilot has to judge about 1,200 claims in each of four arms (about 5,000 claims; judging at the spec's per-claim rate is about $3.50), run arm C on a strong tier (about $1.30), arms A and B (about $0.20), and run the judge gate (about 400 items, about $0.30): roughly **$5.30**, inside the $7.40 left but with about $2 of margin, and the 1,200-per-arm figure rests on the 100-claims-per-document assumption the pilot exists to measure. W0 sets a **hard cap of $6.50 for the pilot** and a stop rule: if arm C or the judge calls reach 60% of the cap before the baseline has been judged, stop and report.
3. **Embedding model and the 0.45 cut.** Step 8's "below 0.45" is a MiniLM-scale cosine. If t/1243 moves the embedding model, W9's cut and the 0.88 near-duplicate cut are re-derived (register section 24 lists them). W9 states which model it ran on.
4. **Baseline arm needs a record converter.** To judge the existing extractions "against the same source text", their quotes must be tied to segments (spec 7.3). That tie-up is code (string match with the quote guard's modes) and is part of W5, not W7b.
5. **Where strong-model calls run.** The spec says "strong tier, from a different family than the extractor" and leaves bindings to configuration. W0 records the bound models in a config note before any spend: judge pinned to `gemini-3.1-pro-preview` (the existing pin) and the extractor family named, so the different-family rule can be checked.

## 3. Work packages

Owners follow `resolve-owner`: the extraction pipeline and ingestion are PowerShell's, shared TypeScript libraries are Shared Lib's, debate retrieval is Debate Engine's, prompts and gates are mine. I write specs, fixtures, gates and analysis; I do not edit their code.

| WP | Content (spec steps) | Owner | Depends on | Done when |
|---|---|---|---|---|
| **W0** Decisions and spec fixes | Section 2 items 1 to 5; pilot cap and stop rule; config note for model bindings; pilot document list (12, two per type, drawn by a frozen script, hash recorded); fixture file format | CL | none | spec patched (r5.1), pilot sample frozen, TL go for the pilot spend recorded on the ticket |
| **W1** Segment store | Step 1: repair, hyphen join, geometric header removal with fallback, blocks, segmenter, non-claim filter, quality flags, metadata; segment store keyed by `parse_version`; structural evidence attached by code (3.1) | PowerShell | W0 | the structural fixtures (Appendix C) pass, except those marked `requires layout converter` |
| **W2** Context, windows, extraction, checks | Steps 2 to 5: metadata line, definitions pass, window builder (owned segments, three context each side, whole lists, split tables with repeated headers), extractor call with the Appendix A prompt and wire schema, unresolved retry, overlap de-dup, hard checks and flags, repair call, hybrid index of `unjudged` assertions | PowerShell (extraction) with Shared Lib (index and schema types) | W1, W3 | all non-structural fixtures pass on the small tier; run report prints the pilot's measures |
| **W3** Fixtures | Appendix C as files: passage, expected claims or statuses or flags, `observed` or `constructed` label, and which step each exercises | CL (writes), PowerShell (harness) | W0 | each fixture runs through the pipeline with an asserted output; the set is committed |
| **W4** Judge and gate | Step 6: judge call, batching by source window, cache keyed by (claim hash, judge model, prompt hash), repair loop; the 7.2 perturbation harness (mutators, paraphrase set, thresholds 95% and 90%); agreement check against existing labels where they fit | Shared Lib (judge and cache), CL (mutators, gate, report) | W0 (not W2: the gate can run on pilot claims) | gate report: failure rate on mutations, acceptance rate on paraphrases, counts, per mutation type |
| **W5** Pilot | Spec 7.3: four arms on the 12 documents, the baseline's quote-to-segment tie-up, one judge over all arms, report of the measures; cost measured against the cap | CL (design, scoring, report), PowerShell (runs extraction), Shared Lib (judge) | W2, W3, W4 gate passed | pilot report; measured claim density and tokens per claim replace section 6's estimates |
| **W6** Decision | Apply the 10-point rule and the untraceable rule; choose extractor and window; write the corpus spend request (estimate, cap) to the TL | CL | W5 | decision recorded on the parent ticket; TL go requested only if re-extracting |
| **W7a / W7b** Corpus build | **W7a:** full-corpus extraction on the chosen tier, then step 5 over every claim. **W7b:** convert existing extractions to the section 3 record, tie quotes to segments, run step 5 | PowerShell | W6 (and spend go for W7a) | `unjudged` claims indexed; counts per status and per document type; cost per document |
| **W8** Mapping | Step 7: node-first retrieval (dense plus BM25, RRF, near-duplicate collapse, top 20), relation judge, judge on direct claims, cache keyed by (claim hash, node id, node hash, judge, prompt), serving of `accepted` direct claims to debaters, stance rule for reported claims | Debate Engine (serving and retrieval), Shared Lib (index), CL (relation prompt and the review of the first 20 nodes) | W4, W7 | one node mapped end to end with cached result; debate receives quotes and the reported-claim wording |
| **W9** Concept proposals | Step 8: below-0.45 candidates, corpus-wide clustering, three-document rule, up to five judged representatives, proposal call | PowerShell (batch), CL (review) | W7, W4; re-derive cuts if t/1243 changed the embedding model | a list of proposals with claim citations delivered to the taxonomy owner on request |

## 4. Critical path and parallel work

- **Critical path:** W0, then W1 and W3 in parallel, then W2, then W5 (W4 runs in parallel and must pass before W5 is judged), then W6.
- **In parallel from day one:** W3 (I write fixtures while W1 is built); W4's mutators and paraphrase set (they need real claims, so the first harness run uses pilot arm A's output; before that the mutators are tested on hand-made claims); t/1251 (converter) and t/1243 (embedding bake-off), both of which can change a parse or an index but not the design.
- **Early signal:** after W2 and before the judge exists, run arm A on two pilot documents and read the code-check failure rates and the unresolved rate. If the unresolved rate is above 25% or the hard-check failure rate above 30% (stipulated), stop and fix the prompt before spending on judging.

## 5. Gates, spend and stop rules

| Gate | Condition | If it fails |
|---|---|---|
| Fixture gate | all fixtures not marked `requires layout converter` pass | fix before any model spend beyond the early-signal run |
| Early-signal check | unresolved rate under 25% and hard-check failure under 30% on two documents | revise the extraction prompt (CL), re-run, up to two iterations, then report to the TL |
| Judge gate | at least 95% of mutations failed and 90% of paraphrases accepted | the judge prompt is revised once; if it still fails, the groundedness-checker option from the deferred register is tried, and no claim reaches a debater meanwhile |
| Pilot cap | $6.50, stop at 60% before the baseline is judged | stop and report to the TL |
| Corpus spend | W7a only, estimate and cap from the pilot, TL go (PI envelope t/1050) | keep the existing extractions (W7b) |

Every spend request names the estimate, the cap and the stop rule, and goes to the TL before a model call is made.

## 6. Risks

1. **Baseline converter limits W1 and the table fixtures** (section 2.1). The pilot may understate the new design on table-heavy documents. The pilot report states which fixtures were not exercised.
2. **Claim density is unmeasured.** If it is far above 100 per document, mapping and judging costs scale; the pilot's measured density replaces the estimate before W6.
3. **First debate on a node waits on W8's calls.** If that wait is unacceptable, mapping ahead of time is in the deferred register; the plan does not build it.
4. **A judge from a different family may not be available at the pinned model.** W0 settles the binding before W4.
5. **Quote-to-segment tie-up of the baseline may lose claims** (quotes with encoding repairs, t/1249). The pilot reports the untraceable rate separately so it is not mistaken for baseline quality.
6. **No human check anywhere (D-18).** Gate results are agent-labelled and limited to the errors the mutators encode; the report says so.

## 7. Tickets

One parent ticket, a child of t/1241, and one child per work package, with `blockedBy` as in the table in section 3. Spend gates are recorded on the ticket that spends. Each child carries its done criterion from section 3. A work package that needs another role's code is assigned to that role; CL parts are split into their own child so ownership is clear.
