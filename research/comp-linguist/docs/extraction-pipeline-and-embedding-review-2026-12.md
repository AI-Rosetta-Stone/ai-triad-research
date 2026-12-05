# Review: how we extract claims from documents (prompts and algorithms), the claims-per-document policy, converters, and EmbeddingGemma 2

**Ticket:** t/1241 (asked by the human in chat, 2026-12-05). **Author:** Computational Linguist. **Revision 2** (same day): every step now runs without a human labeller or decision (agents run, label, score and apply pre-registered rules), and a new section 2 answers the core question, whether the extraction prompts and algorithms can be improved. Nothing has been changed, written or spent.

**Summary (150 words).** Yes, the prompts and algorithms can be improved, and the weaknesses are structural, not wording. One call asks a cheap model for about fifteen fields per point (quote, category, taxonomy node, stance, mechanism, a paraphrase fused with POV interpretation, a rewritten proposition, a node-flavoured retrieval text, confidence). Four post-hoc passes then patch the node and stance it chose, and about one generated key point in ten is discarded afterwards for breaking a rule the prompt states. Quotes are copied as text and repaired by a 2,200-line fuzzy guard. The model is a lite tier, four ids including a moving alias. I recommend: number the sentences and cite by id; extract camp-neutral atomic claims first and map them afterwards; split faithful claim from interpretation; replace self-reported confidence with an entailment check; pin the model. Embeddings: do not switch yet. Converters: test layout-aware parsers.

Evidence labels: **observed** (read in code, prompts or data), **sourced** (web, not verified), **constructed** (my reasoning or estimate).

## 1. The pipeline in one table (observed)

| Stage | What happens |
|---|---|
| Ingest | URL or file converted to Markdown (markitdown, then pandoc, pdftotext or mutool); `snapshot.md`, `metadata.json`; 854 of 886 sources are PDFs |
| Route | estimated tokens (chars / 4) above 12,000 take the chunked path (stipulated, lowered from 20,000 in t/1076) |
| Chunk | headings then paragraphs, at most 6,000 tokens, no overlap; each chunk sees the document header and "section N of M" and its own retrieved taxonomy slice (150 nodes; 300 in single-call) |
| Extract | one call (per chunk): per camp key points, factual claims, unmapped concepts; FIRE verification on by default |
| Guard | quote must exist in the source (fuzzy snap and interleave repair); numeric-ungrounded claims dropped; "camp bridging" key points dropped; retrieval-confidence, excludes-veto and polarity passes; node ids repaired |
| Merge | key points folded at cosine 0.90, claims 0.90/0.95 with a numeric guard (chunked); a separate 0.85 remover (pipeline path) |
| Use | the debate engine shows at most 3 facts and 2 key points a turn |

## 2. Can the extraction prompts and algorithms be improved? Yes. Findings and fixes

### 2.1 What the prompt asks one call to do (observed)
Per key point the model must: find a point; copy a verbatim quote exactly (1-5 contiguous sentences, or 2-4 spans); choose a BDI category by a precedence rule; choose a taxonomy node id from a 150-300 node list; judge the document's stance toward that node (five values, directional); name a mechanism type from an 11-value vocabulary; write a 3-6 sentence `point` whose first sentence is a faithful paraphrase and whose other sentences are POV interpretation; write a `canonical_proposition` in a modal register; write a 40-80 word `attribution_text` "using domain vocabulary from the taxonomy nodes provided above"; list vocabulary terms; give a confidence. Factual claims add temporal scope and bound, evidence criteria and claim relations; unmapped concepts add a three-line genus-differentia description and, for situations, three interpretations. This is a heavy, multi-task call on a lite-tier model (below).

### 2.2 Problems, each with evidence

1. **Extraction and interpretation are fused in `point`.** Sentence 1 must be faithful, sentences 2-4 are POV commentary, in one string. We measured sentence 1 overreaching its quote in 74-87% of cases on a strict reading (73.6% material) and three registered prompt attempts (a "nothing added" rule, "restate the quote", "paraphrase without copying") did not move it beyond what copying explains (t/1129). Wording is not the lever; the structure is.
2. **The model is asked to choose the node and the stance, and four later passes patch the choice** (retrieval-confidence 0.45, excludes-veto, polarity gate, hallucinated-id repair), plus a "CATEGORY CONSISTENCY" rule that exists only to patch a mismatch. Asking the generator for outputs we then re-derive or override costs output tokens and adds inconsistency.
3. **Camp-first extraction invites camp translation.** The model reads the document three times through three lenses; the prompt needs a "BANNED CONSTRUCTION" and a post-hoc regex filter to stop it translating topics into camp language. On the 66 summaries that record the counter, 81 key points were dropped for camp bridging against 832 kept, so about 9% of what the model emitted was discarded for a rule it had been told. Quote drops are similar (70 dropped, 42 interleaved, 63 snapped against 832 kept).
4. **`attribution_text` is written toward the node vocabulary it will be matched against** (rule 2: "replace colloquial phrasing with domain vocabulary from the taxonomy nodes provided above"). Matching retrieval text built from the thing it is matched to makes similarity scores higher and unmapped concepts harder to detect. This is a risk (constructed); our earlier work found rhetorical scaffolding helps MiniLM and abstraction hurt, on debate claims, a different input, so it needs its own test.
5. **Contradictory quantity and salience instructions.** "Extract every distinct point" and "no quota; an honest 3 beats a padded 7" and "at most about KP_MAX"; "Extract ALL points regardless of confidence" next to a three-tier salience rubric that says skip Tier 3 unless it introduces a concept. The chunk prompt says "do not cap". Contradiction gives variance, and the path decides which sentence wins (section 3).
6. **Self-reported `extraction_confidence`** is "flagged for human review", but no review path exists, and self-rated confidence is poorly calibrated. We already ship a pinned NLI cross-encoder (`nli-deberta-v3-small`) that could check each point instead.
7. **Quotes are copied as text, then repaired.** The guard (`VerbatimGrounding.ps1`, 2,216 lines) snaps, interleaves or drops; 376 stored quotes are arrays of pieces, and the converter's reading order makes it worse (section 4). Copying long text exactly is a known weakness of small models.
8. **The extraction model is a lite tier and not stable.** The 888 summaries were produced by four model ids (gemini-3.1-flash-lite-preview 252, gemini-3.5-flash-lite 240, gemini-flash-lite-latest 215, gemini-3.1-flash-lite 156) at temperature 0.1. "latest" is an alias, so the same command can change behaviour; any count or quality comparison across documents is confounded by model.
9. **One very large JSON output.** Where output tokens are recorded (44 documents) they reach 27,986 (median 12,007), and the call budget is 32,768 to 65,536 tokens; `json_repaired` is recorded. Long single outputs degrade and truncate; schema-constrained output and smaller calls are standard.
10. **Chunks do not know the document.** No overlap, no outline, no abstract; merge by cosine afterwards (section 3).

### 2.3 Recommended design (constructed; every part testable offline by agents)

**A. Sentence-id citation instead of copied quotes.** Number the document's sentences (or paragraphs) in the input; the model returns ids (`s112`, `s113-s114`) as the evidence. The quote is then exact by construction, the fuzzy guard shrinks to a check, interleaved arrays disappear, and quote drops go to zero. This is standard practice for grounded extraction. Expected effect: quote drop and interleave counts fall to near 0 (testable on the 66 documents that record them); risk: sentence splitting errors on messy PDF text, so test with and without the converter fixes.

**B. Two stages: camp-neutral atomic claims first, then mapping.** Stage 1 (generation): extract the document's claims once, each a self-contained, check-worthy proposition with its evidence ids and a salience tier (1-3) chosen by the model, so any budget is applied later by rule, not silently by the prompt. Stage 2 (assignment, mostly no generation): for each claim, retrieve candidate nodes, rerank, take category and stance from the existing passes (retrieval, cross-encoder, NLI polarity gate), one camp-mapping step per claim. This removes camp bridging, the untagged-camp rule, three-fold re-reading, the node-id and stance fields from the big call, and the patches around them. Counts become independent of the lens. Literature framing (sourced): extraction measured separately from verification, with coverage and decontextualization reported (Claimify, VeriScore, DecMetrics).

**C. Split claim from interpretation.** Store `claim` (faithful, from stage 1, bounded by its evidence) and `interpretation` (POV lens, labelled as AI commentary) as separate fields. The debate shows the claim and, if at all, labels the interpretation. This is the structural answer to t/1129 and to the "extraction-based sentence 1" option; a prompt change cannot be.

**D. Check, don't self-rate.** For each claim compute an entailment score of the cited evidence against the claim with the pinned NLI model (free, local), plus the existing number-grounding check; keep `extraction_confidence` only as a diagnostic. Use the score to rank for any budget and to flag overreach.

**E. One objective, stated once.** Delete the contradictory quantity lines; define the unit and the salience tiers once; the model labels tier, a rule budgets. Show positive and negative examples of the unit, not topic-specific examples that can leak into outputs.

**F. Pin the model and record it.** An explicit versioned id, no `latest` alias; run a small comparison of the current lite tier against one stronger tier (the pinned judge model, gemini-3.1-pro-preview) on stage 1 only, since that is where faithfulness is decided.

**G. Chunked path: add a document outline to every chunk call, a small overlap, and a second consolidation pass over the claims (cluster, then merge or keep) instead of cosine-only folding.** The outline is a short list of section headings and a one-paragraph abstract from a cheap first pass.

### 2.4 How these are evaluated without human labelling (constructed)
The existing sets are enough to anchor automatic judges, so no new human labels are needed:
- **Calibrate agent judges against labels we already hold.** Historian's blind labels (t/1129: several hundred items on sentence-1 support and severity; t/4472: 70 labelled merge pairs; the n=25 attribution set). Run the pinned judge (gemini-3.1-pro-preview, two independent prompts) on those items and report agreement and kappa with counts. A judge is used for an experiment only if its agreement on the matching existing set is at least 0.80 with the lower bound of its interval above 0.65 (stipulated). Otherwise that metric is reported as not interpretable.
- **Label-free measures (observed available):** grounding rate (quote or evidence id found in the source), numeric grounding, NLI entailment of evidence against claim, duplicate rate, run-to-run stability (the same document extracted three times: share of claims reappearing), cross-model agreement, and the existing post-hoc drop counters as a "model followed the rules" measure.
- **Provenance class:** results are **agent-labelled, calibrated against existing human labels**, never "human-validated"; every report states the calibration n and the agreement.
- **Pass rules are pre-registered and applied by the experiment's owner**, so decisions follow the rule, not a meeting. Production changes still go through the normal review and PR process.
- **Cost (constructed, to be confirmed before any run):** extraction at lite tier is about $0.03-0.06 a document by the t/1129 runs; an experiment of 30 documents and three arms is therefore of the order of $5-15 plus judge calls. The exact estimate and cap go to the TL with the pre-registration. Spend is the one limit I cannot remove: about $7.6 of the $15 t/1050 corpus-work envelope is already used, so what can run without a new approval is bounded by what is left, and the order of experiments below is chosen to put the free, label-free measures first.

## 3. The claims-per-document policy (observed)

There is no count policy. The single-call prompt says "at most about max(8, words/200) key points per tagged camp"; the chunk prompt says "extract every distinct point... do not cap"; nothing gates a retry on a count; the only count gate is "fewer than 3 factual claims and over 30 KB". Results on 888 summaries: median 9 key points a document (p90 31, max 188), median 4 factual claims (max 320); key points correlate 0.83 with size; under 30 KB the median is 2 per camp, 80-200 KB it is 6, over 200 KB it is 18 (one camp has 98). Length and path are confounded (219 of 222 documents of 80-200 KB are chunked), so the effect of the path alone cannot be separated from the effect of length. 105 camp cells are empty; 76 documents meet the under-extraction rule, all marked `current` (the check ran only on the other summary path, now being fixed in PR #5950).

**Re-evaluation.** Count is the wrong quantity to set. At most 5 items reach a debate turn; faithfulness limits quality (2.2). Recommendation: no cap in extraction, no quota in the prompt; the model labels salience (2.3 B), a rule applies a budget for the debate index (for example all Tier 1, then Tier 2 by entailment score, up to a budget per camp scaled by document length), and the budget is chosen by an experiment that measures what a debate gains from each extra item. Until that result, change nothing in the counts.

## 4. Converters (observed, sourced)

The chain is text-layer extraction with no layout model and no OCR. Of 905 snapshots, 8% contain a markdown table row, 48% have line-end hyphen breaks, 7 are extraction-failed stubs, and the guard needs an interleave mode (376 array quotes), a symptom of wrong reading order. Mojibake (434 PDF snapshots damaged by an old console decode, fixed for new documents on 2026-10-21; t/1249) is a decoding bug, not a converter limit. Newer layout-aware parsers exist (Docling, MinerU, Marker, olmOCR, PyMuPDF4LLM); the public numbers are mostly vendors' own, so t/1251 tests them on 25 of our PDFs with measures fixed beforehand (quote survival under the existing guard, numeric recall, mojibake, speed, licence).

## 5. EmbeddingGemma 2

**What it is (sourced; Google's model card and secondary pages; no independent benchmark found).** Open model, 6 Oct 2026, Apache 2.0, 740M parameters with a 270M text backbone usable alone; 768 dimensions, truncatable to 512, 256, 128; 8,192-token context; multilingual MTEB v2 61.36 against 61.15 for the first EmbeddingGemma; code MTEB 78.68 against 68.76. fp32 only (float16 can return NaN). ONNX support not confirmed.

**What we run (observed).** all-MiniLM-L6-v2 (22M, 384-d, 256-token input), fp32 ONNX with a hand-written WordPiece tokenizer, in the server image, the renderer and Python.

**Cost of switching (observed counts; estimates constructed).** About 60,000 texts to re-embed (4,346 nodes x 2, 37,514 synthetic, entities, interpretations, about 13,450 in debates): compute only, hours. Stored files double at 768 dimensions (67 MB and 444 MB). **About 45 cosine thresholds are tied to MiniLM's scale and only one (`relevance_threshold`) was derived from a cosine distribution**; the rest are stipulated or single-rater. Serving changes: a new tokenizer, a larger image, query/document prompts at every call site, re-baselined gates (ONNX equivalence CI, weekly drift, a 384-dim health check, about 45 tests mentioning 384). Recalibration, not re-embedding, is the real cost, as the migration literature says.

**Evidence of benefit: none yet.** Our earlier "larger models do worse" result (mpnet, bge-large, Matryoshka truncation) came from a 515-claim golden set that MiniLM itself produced, so it is confounded against every other model; the only human set is n=25.

**Recommendation: do not switch now; decide by a pre-registered offline bake-off.** (1) Build an **agent-labelled** attribution gold set of at least 300 claims: stratified claims from stored debates and summaries, the correct node chosen by two independent judge prompts on the pinned judge model with a third adjudicating, calibrated against the n=25 human set and reported with its agreement. (2) Compare MiniLM, EmbeddingGemma 2 text-only (768 and 256 dimensions, fp32, the card's prompts) and the planned fine-tuned MiniLM with `Compare-EmbeddingModel.ps1`. Stipulated rule: a candidate proceeds to a threshold re-derivation plan only if MRR improves by at least 0.05 with a paired 95% interval excluding 0 on the gold set, holding for both perspectives' nodes; otherwise MiniLM stays and the question is recorded as answered for now. Cost: local compute plus judge calls (estimate and cap to the TL with the pre-registration).

## 6. Recommendations and tickets

Each is a child of t/1241, in value order. All run without a human step.

| # | Recommendation | Owner |
|---|---|---|
| R11 | Sentence-id citation instead of copied quotes; measure drop and interleave rates | CL spec, PowerShell |
| R12 | Two-stage extraction: camp-neutral atomic claims with salience tier, then mapping by existing passes; claim and interpretation as separate fields | CL spec, PowerShell |
| R13 | Entailment (NLI) check per claim in place of self-reported confidence | CL spec, PowerShell |
| R14 | Remove contradictory quantity and salience lines; pin the extraction model (no `latest`); stage-1 comparison with a stronger tier | CL |
| R3 (t/1244) | Evaluation harness: agent judges calibrated on existing labels, label-free measures, claim unit definition; basis for R11-R14 and the count budget | CL |
| R4 (t/1245) | Chunk outline, overlap and consolidation pass (2.3 G) | PowerShell |
| R1 (t/1242) | Agent-labelled attribution gold set (n at least 300), rerun H1, H2, H5, H9 | CL |
| R2 (t/1243) | EmbeddingGemma 2 bake-off with the stipulated rule | CL |
| R5-R6 (t/1246, t/1247) | Duplicate-cutoff reconciliation (PR #5950, approved) and key-point selection spread (PR #5949, approved) | PowerShell, Debate Engine |
| R7 (t/1248) | Tag cosine thresholds in the register as embedding-scale-dependent | CL |
| R8, R9 (t/1249, t/1250) | Mojibake repair of verified spans; log dropped key-point pairs | PowerShell |
| R10 (t/1251) | Converter bake-off (pre-registered) | CL spec, PowerShell |

## Appendix: cosine thresholds that depend on MiniLM's scale (observed by grep, probably incomplete)

Debate and relevance: relevance 0.45 (the register says 0.48, derived once in 2026-05), attribution 0.35 and 0.40, low coverage 0.45, topic and situation activation 0.35 and 0.50, gap relevance 0.7, exclusion ratio 0.95 and scope boundary 0.65, divergence bands 0.20 and 0.40, topic dedup 0.80, crux dedup 0.80 and seed 0.50, drift 0.5, insularity 0.75, overgeneration dedup 0.82 and coherence 0.80, recycling 0.85, attack dedup 0.85, polarity resolved 0.85, cosmetic edit 0.98, citation resolution 0.6, entity resolution 0.60 with margin 0.05, crux match 0.5, frame presence 0.50 and link 0.60, cluster 0.55, duplicate 0.85.
Summarisation and corpus: retrieval confidence 0.45, merge 0.90 and 0.95, claim remover 0.85, org-stance match 0.60, situation candidates 0.70 and 0.60, clustering 0.55, edge discovery 0.20, hierarchy 0.40, unmapped concepts 0.75 and 0.80, concept link 0.55, surfacing margin 0.06, entity link and within-run 0.60, conflicts 0.85 and 0.35, backfill 0.35 with margin 0.08.
Provenance: stipulated or single-rater except `relevance_threshold`.

## Sources

- EmbeddingGemma 2: [model overview](https://ai.google.dev/gemma/docs/embeddinggemma), [model card](https://ai.google.dev/gemma/docs/embeddinggemma/model_card_2), [Kaggle](https://www.kaggle.com/models/google/embeddinggemma-2), [licence report](https://mixed-news.com/en/google-embeddinggemma-2-apache-2-0-ungated-gemma-licence-gate), [EmbeddingGemma 1 paper](https://arxiv.org/pdf/2509.20354).
- Chunking: [Evaluating Advanced Chunking Strategies for RAG](https://arxiv.org/pdf/2504.19754), [HiChunk](https://arxiv.org/pdf/2509.11552).
- Claim extraction: [VeriScore](https://arxiv.org/pdf/2406.19276), [DecMetrics](https://arxiv.org/html/2509.04483), [FaStFact](https://arxiv.org/html/2510.12839v1).
- Document parsers: [Docling](https://arxiv.org/pdf/2501.17887), [READoc](https://arxiv.org/pdf/2409.05137), [Marker v2 benchmark write-up](https://www.marktechpost.com/2026/07/24/datalab-marker-v2-vs-mineru-docling-and-liteparse-benchmark-breakdown/) (vendor-run).
- Migration cost: [Qdrant migration guide](https://qdrant.tech/documentation/tutorials-operations/embedding-model-migration/index.md), [thresholds after a model bump](https://tianpan.co/blog/2026-05-13-embedding-migration-black-hole-thresholds-business-rules).
- Internal: `docs/claim-matching-experiments-report.md`, `analyses/stage0-composition-mrr/RESULTS.md`, `docs/metric-provenance-register.md`, t/1129, t/358, t/389, t/4472, t/1249, t/1251.
