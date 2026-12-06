# Claim extraction spec r5: amendment 2 (r5.2), 2026-12-06

Ticket t/1408 (phase 0 of the reprocessing, t/1407; design: `engineering/tech-lead/design` reprocessing design §4, §9, t/1381). Read together with `claim-extraction-spec-r5.md` and `claim-extraction-spec-r5-amendment-1.md`; where they differ, this amendment wins. Each item says what it adds to or replaces.

**What does not change.** The extraction prompt (`claim-extract-r5`), the six extractor fields, the code checks, the repair step and the model tier are exactly what the pilot (t/1269) tested. Amendment 2 changes only what is stored, how claims are identified, and what is logged. Every threshold below is **stipulated** (no human validation behind it) unless a line says otherwise. The enrichment passes (node stance, relations, entities, vocabulary, embeddings, document analysis) are in `claim-enrichment-spec-v2.md`; pilot go/no-go rules are there too.

Fields below are the contract between this spec, the PowerShell runner (t/1412) and every reader. Field names are final once the TL has reviewed them (t/1408#2).

## B1. Storage layout (replaces the flat `arms/<arm>/claims.jsonl`)
One directory per document in the parallel store, `claims/v2/<doc_id>/`. **The document root holds only `current.json`**, a pointer naming the current `run_id`; readers always resolve through it. **Every per-run file lives in `claims/v2/<doc_id>/runs/<run_id>/`**: `canonical.txt`, `claims.jsonl`, `dropped.jsonl`, `calls.jsonl`, `windows.jsonl`, `manifest.json`, `match.json` (when a prior run exists), `enrich/` (enrichment spec) and `doc_analysis.json`. All UTF-8, LF, one JSON object per line for `.jsonl`. Old summaries and the old `claims.jsonl` stay where they are until each reader has switched. A run is immutable: a rerun writes a new run directory and moves `current.json`; nothing in a finished run is edited. The one allowed addition to a finished run is a new enrichment file with its own config hash (enrichment spec E0), recorded in `manifest.enrich_current`.

## B2. Evidence spans (replaces "evidence: segment ids")
Each evidence entry is `{ segment_id, start, end, text_sha256 }`.
- `start` and `end` are character offsets (UTF-16 code units, end exclusive) into the **canonical text**, `canonical.txt`, persisted in the document's run directory and hashed as `manifest.canonical_sha256` (TL ruling, t/1408: the segmenter rewrites the text by repair, hyphen joins and header removal, so offsets into the raw snapshot would not match what the model saw). A segment that the converter cannot place in the canonical text is stored with `start = end = null` and the claim gets the flag `unplaced_span`; such a claim is kept but is not traceable and is counted in the run's untraceable rate.
- `text_sha256` is the sha256 of the segment text exactly as sent to the model. A later re-segmentation that changes the text changes the hash, so a reader can detect that a claim's evidence no longer matches.
- A claim is traceable when every evidence entry has non-null offsets and the text at those offsets hashes to `text_sha256`.
- Segments carry no offsets today. The runner (t/1412) writes `canonical.txt` (the post-repair text the segmenter works from) and adds `start` and `end` to each segment while segmenting, so no matching by text is needed. `canonical.txt` is immutable once written for a run; a different canonical text is a different `canonical_sha256` and a different run.

## B3. Claim ids (replaces the positional id `A:doc:w0:c1`)
`claim_id = <doc_id>@<span_key>#<ordinal>`. `doc_id` matches `^[A-Za-z0-9._-]+$` (TL ruling, t/1408), so it never contains `@`, `#` or `,`; a document whose stored name does not match is renamed by a recorded mapping before the run, never parsed around.
- `span_key`: the claim's evidence spans as `start-end`, merged where they touch or overlap, sorted ascending by `start`, joined with `,`. Example: `sec-12@120-260,300-410#0`.
- `ordinal`: 0-based among claims with the same `span_key`, in extraction order within the run.
- The id is **not** derived from the wording, because the model rewrites a proposition on every call (observed on identical fixtures: output differs run to run). It is stable across a rerun only when the model cites the same spans in the same order; it is **not promised** to survive a rerun (B7 maps old to new).
- `proposition_sha256` is a separate field, used for duplicate detection: sha256 of the proposition after NFKC normalisation, lowercasing and whitespace collapse.
- Duplicates within a document: two claims with the same `span_key` and the same `proposition_sha256` are one claim; the second is written to `dropped.jsonl` with reason `duplicate`.

## B4. Claim record (`claims.jsonl`)
```
claim_id, doc_id, proposition, proposition_sha256,
evidence: [{ segment_id, start, end, text_sha256 }],
type: empirical|normative|strategic,
speech_act: assertion|hypothetical|definition|assumption,
attribution: document|reported_endorsed|reported_disputed|reported_neutral,
unresolved: [string], flags: [string], hard_check_failures: [string],
repaired: bool, status: unjudged|accepted|rejected|unresolved,
judge: null | { verdict: accept|fail|error,
                reason_code: supported|unsupported|wrong_referent|strength_changed|missing_qualification|wrong_attribution|wrong_number_or_date|wrong_polarity|null,
                judge_config_sha256, call_id, sampled: bool },
provenance: { run_id, window_id, call_id, prompt_name, prompt_sha256, model_requested,
              model_resolved, runner_commit, taxonomy_version }
```
- Full words are stored; the one-letter wire keys (`t`, `s`, `a`, `e`, `p`, `u`) exist only in the model call.
- `camp`, `kind` and any node link are **not** in this file. Camp alignment and node links are downstream, each with its own provenance (t/1269#20, #22: a camp sentence appended to extraction measured the sentence, not fidelity).
- `hard_check_failures` keeps the names from the first check, before any repair (pilot report contract).
- `model_resolved` is the concrete model id; an alias is never recorded as the resolved model (amendment 1, A7).

## B5. Dropped claims, raw replies, calls, windows
- **`dropped.jsonl`** keeps every claim the runner removed: `{ doc_id, window_id, call_id, proposition, raw_evidence, normalised_evidence, reason, detail }`. `raw_evidence` is the id list exactly as the model wrote it; `normalised_evidence` is after the bracket normalisation (#6092). `reason`: `no_owned_evidence` (no cited id is owned by the window), `context_only` (every cited id is a context segment), `invalid_schema`, `hard_check_failed`, `duplicate`. This replaces the pilot's log lines that kept the proposition but not the ids (t/1270#14: the bracket-only share of 470 arm A drops could not be counted).
- **`calls.jsonl`**: every model call, one line: `{ call_id, purpose, window_id, claim_id, model_requested, model_resolved, prompt_sha256, request_sha256, response_text, usage: { input, visible_output, thoughts, cached_input }, seconds, status: ok|error|truncated, normalised_id_count }`. `purpose` is one of `extract`, `repair`, `retry`, `stance`, `relations`, `evidence_profile`, `entities`, `vocabulary`, `doc_analysis`, `judge`. A reply longer than 16 KB is written to `calls/<call_id>.txt` with `response_path` set instead of `response_text`. The raw reply is kept as the model returned it, before parsing.
- **`windows.jsonl`**: `{ window_id, owned_segment_ids, calls, retries, repairs, normalised_ids, dropped, kept, input_tokens, visible_output_tokens, thoughts_tokens, cached_input_tokens, seconds }`, written per window, not only per document (t/1381 wishlist item 8).
- Retention: calls and raw replies are kept for the life of the run directory; a run directory is deleted only by a person.

## B6. Run manifest (`manifest.json`)
`{ run_id, doc_id, snapshot_sha256, canonical_sha256, content_sha256, sample_hash, config_sha256, spec_version: "r5.2", caps: { usd, calls }, spend: { usd, calls }, ledger_ticket, started_at, finished_at, aborted, enrich_current, checks, judge_rate, audit, stance_shipped }`. `enrich_current` maps each enrichment pass to its current file name, `{ "stance": "stance.3fa9c01b22de.jsonl" }` (enrichment spec E0). `config_sha256` covers the prompt text, model ids, schema, window size, taxonomy version and spec version. `sample_hash` is the frozen sample file hash for pilot runs, else null. The spend is tallied from provider usage at the registry price, and the run halts on its own cap (observed three clean halts in the pilot).

**`checks`** (TL addition, t/1423 read-layer review): `checks = { traceable_rate, passed }`. `traceable_rate` is the share of kept claims that are traceable by B2 (n reported beside it in the run's summary). `passed` is true only when `traceable_rate >= 0.95` (B9, stipulated) **and** the run had no hard runner fault (a fault is an abort, a failed hash check on `canonical_sha256`, or a halt on the cap before the document was finished). The read layer serves a v2 run only when `checks.passed` is true; a run with `passed: false` stays on disk, is never served, and `current.json` does not move to it.

**Fields the read layer depends on** (TL ruling, t/1423#8, binding on the runner, the read layer and this spec): `judge_rate` is `0.10` or `1.0`, top level. `audit` is `{ n, accepted, wilson_lower, passed }` (B8.4), where `passed` is `wilson_lower >= 0.80` recomputed after the full-judge fallback, and `audit` is `null` when `judge_rate` is `1.0`. `stance_shipped` is a boolean, true only when the run's stance pass is enabled in a configuration that passed P3, recorded with the stance config hash (the 12-character hash in the stance file name in `enrich_current`), and false for the pilot unless P3 passes. A reader that finds a name missing falls back; it never guesses.

## B7. Rerun match table (`match.json`)
Written when a prior run exists for the document. For each old and new claim, the **span set** is the set of character positions covered by its evidence spans.
- `overlap(a, b) = |span(a) ∩ span(b)| / |span(a) ∪ span(b)|` (IoU).
- **same**: one-to-one match with `overlap ≥ 0.5` in both directions, greedy by descending overlap.
- **merged**: several old claims map to one new claim, each with `overlap ≥ 0.5` of the old span contained in the new span (intersection / old span).
- **split**: the mirror image.
- **new** / **lost**: no match at `overlap ≥ 0.3`.
- The table records `{ old_claim_id, new_claim_id, overlap, kind }`. The `0.5` and `0.3` cuts are stipulated. The table is the only continuity promise across runs; ids are not.

## B8. Judge sampling (D-40, written to work for either answer)
The judge rate is a run parameter `judge_rate` in `{ 0.10, 1.0 }`, recorded in the manifest. `1.0` judges every claim. `0.10`:
1. **Strata** are `genre × type × attribution` (genre from the cleaned metadata; before the cleanup lands, the amendment 1 strata). A stratum with fewer than 10 claims is judged in full.
2. **Draw**: within each stratum, a simple random sample of `ceil(0.10 × n)` claims with a seeded generator; the seed is `sha256(run_id)` read as a 64-bit integer, recorded in the manifest, so the draw is reproducible.
3. Judged claims carry `judge.sampled = true`; unsampled claims stay `status = unjudged`.
4. **Per-document audit**: acceptance among the sampled claims, with a Wilson 95% interval, is stored in the manifest. If the lower bound is below **0.80** (stipulated), the whole document is judged in full, once, and the audit is recomputed.
5. **Serving** (TL ruling, t/1408): with `judge_rate = 0.10`, a claim that passed the code checks and is `unjudged` **may be served** to debate, chat and the derived view, **but only from a document whose audit passed** (step 4; after the full-judge fallback that means every document). The record keeps `status = unjudged`. There is **no user-facing "unjudged" label** for now; that would be a Design and PI question if anyone raises it. The per-document audit Wilson bounds go into the full-run report. With `judge_rate = 1.0` the r5 rule holds: only `accepted` claims are served.
6. Judge results are cached under (claim text and evidence text hash, judge model, prompt hash), as in r5 section 3.3.

## B9. What the pilot must show about this amendment
The pass rules for these items are in the enrichment spec, section P (extraction faithfulness, drop share, traceability, run-to-run overlap). Traceability target: at least 95% of kept claims traceable by B2 (stipulated); a lower rate is a runner fault, not a model result, and blocks the full run.

## B10. Not changed, listed so nobody reopens them
The extraction prompt, window size, retry logic, hard checks, flags, status meanings, and the principle that r5 stays frozen: a change to the extraction call needs its own pilot.
