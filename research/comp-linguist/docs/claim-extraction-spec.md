# Claim extraction: process specification (proposed, revision 4: lean), for independent review

**Status:** target design: how extraction will work. **Author:** Computational Linguist, 2026-12-05 (ticket t/1241). **Revision 4** answers a third outside review whose central finding is that revisions 2 and 3 grew by absorbing every edge case two reviewers raised, until a small model was asked to fill a 25-field schema over large windows and several strong-model passes were added to police the result. Revision 4 **cuts** instead of adding: a minimal core, a named consumer for every field and stage, and a register of what was deferred and what would bring it back (section 9). **Audience:** reviewers who do not know this project. Implementation names are left out on purpose. Every numeric parameter is **stipulated** (a starting value chosen by the author, not derived from data) unless it says otherwise.

## 0. How to review this

Read sections 1 to 6 and answer section 10. Disagree specifically: name the step, say what is wrong, say what you would do instead and why. I am most interested in (a) steps that will fail on real documents, (b) steps that can still be removed, (c) anything in the prompts that will make a model do the wrong thing, and (d) whether the cost model in section 8 is wrong.

## 1. Context

**The system.** A research platform for AI policy and safety literature: about 900 documents (reports, papers, bills, executive orders, op-eds), mostly PDFs, and a **taxonomy** of positions held by three perspectives (*Accelerationist*, *Safetyist*, *Skeptic*), each perspective's positions being nodes of three kinds after a Belief/Desire/Intention scheme, plus shared **Situations**.

**What extraction is for.** The *claims each document makes*, each tied to the exact text that supports it, then tied to the taxonomy nodes it bears on. AI debaters representing each perspective receive a few claims as evidence ("the document says X, here is the quote"); the taxonomy grows from concepts nothing maps to; readers follow a debate statement back to documents. A claim must be **faithful** (not stronger, broader, weaker or more certain than the source), **self-contained**, **traceable** (to the exact source text) and **non-partisan in phrasing**.

**Constraints.** Cost matters, and section 8 prices it. Outputs are JSON. Documents run from 1 to 300 pages, converted to text of uneven quality. The taxonomy has about 900 nodes.

## 2. Design principles

1. **Separate finding from interpreting.** Extraction produces only what the document says; anything viewed through a perspective is later, labelled commentary.
2. **Camp-neutral extraction, camp-aware mapping.**
3. **Cite by id, never by copy.** The model returns segment ids; the quote is whatever those segments say.
4. **Model proposes, code checks, a judge confirms.** A failed claim gets one repair, then is `rejected` with its reason. Failure to verify is not evidence that the document lacks the claim.
5. **The source is the only evidence.** Outline, glossary, heading path and neighbours can identify a referent; they never supply a predicate, relation or conclusion.
6. **Recall-preserving.** Nothing is deleted for being hard: a claim that cannot be fully resolved is kept as `unresolved` after one automatic retry.
7. **Explicit assertions only** in the primary corpus. Implications, presuppositions and rhetorical questions are kept apart (`implicit`), never promoted automatically, never shown to debaters as documentary fact.
8. **No count targets in the prompt.**
9. **The bloat gate (new).** A field, check or stage enters the design only if (a) a named consumer needs it, (b) an ablation can show whether it helps, and (c) its cost in tokens and failure surface has been counted. Anything that fails goes to the deferred register (section 9), not into the schema. The extractor's task is kept to the core fields; secondary metadata is computed after verification, on accepted claims only.
10. **Minimal decontextualisation.** Replace a reference only as far as needed for the claim to be understood; do not enlarge a claim with background it does not need (longer claims are harder to verify and cost more tokens).

## 3. Data model

### 3.1 Segments and blocks
A **segment** has a stable id `sN` (reading order), a `kind` (`sentence`, `list_item`, `table_row`, `footnote`, `caption`, `quotation`, `heading`), page number, bounding box where available, original and reconstructed text, and the section **heading path** (for example "4 > 4.2 > Obligations"). A **block** is a paragraph, list, footnote group, or a **table serialised whole** (header rows, units, caption and row text kept together as one block; rows keep ids so a claim can cite one row, and the whole table block travels with it as mandatory context). Figures are not read in this version: **figure-only claims are out of scope** and a figure caption is treated as text.

### 3.2 Claim: core fields (the extractor fills these and no others)
| Field | Content |
|---|---|
| `proposition` | the self-contained claim text (minimal decontextualisation) |
| `evidence` | segment ids; for a table row, its table block; for a list item, its lead-in |
| `type` | `empirical`, `normative`, `strategic` (compatible with the taxonomy kinds) |
| `attribution` | `document` or `reported` |
| `holder` | for `reported`: a name or a holder type (`unnamed_group`, `unknown_speaker`); never an invented identity |
| `document_attitude` | for `reported`: `endorses`, `disputes`, `neutral`, `unclear`, with the ids that show it |
| `condition` | the condition span, if the claim is conditional (with `if`/`unless`/`only_if`/`when`) |
| `hedge` | the document's own hedge or force wording as a span, if any |
| `resolution` | `resolved`, or `unresolved` with `unresolved_elements` |
| `speech_act` | `assertion`, `hypothetical`, `definition`, `assumption` |

Rules that govern the fields: **`reported` is always `reported`.** A document that endorses a reported view stays `attribution: reported` with `document_attitude: endorses`; endorsement lives only in `document_attitude`. `attribution: document` is for a proposition in the document's own voice. A statement that someone believes or asserts X yields a reported claim with that holder; it is never converted into the document's own claim that X is true.

### 3.3 Secondary fields (computed after verification, on accepted claims only, and only when a consumer needs them)
`scope`, `quantifier`, `temporal`, `threshold`, `exception`, `comparison`; structured `numbers` (value, unit, measure, population, time period, kind); salience `tier`; `evidence_relation`; `discourse_links`. These are **not requested from the small extractor**. They are filled by a second cheap pass over the accepted claim and its evidence **when**: a verification check needs them (numbers: always, when the claim contains a number), or a named downstream query needs them. The facet lists of revision 3 (nine epistemic modes, seven action modes) are deferred (section 9).

### 3.4 Lifecycle and record
Status: `extracted`, `accepted`, `needs_review`, `unresolved`, `rejected` (with reason; never deleted). Each claim stores its provenance chain (document version, page, block, segment, evidence span, claim), original and normalised wording, the check and judge outcomes, and the run that produced it. Runs are immutable.

**Versioning.** A content-addressed chain: `raw_document_hash` then `parse_version` (segment hashes) then `extract_version` (model, prompt hash, schema hash) then `taxonomy_version`. A prompt change re-extracts and reuses parsed segments; a taxonomy change re-runs only step 7, and only on claims whose retrieved candidates include a changed node. Consumers read a materialised `current_accepted` view.

## 4. Process

### Step 0: text preparation (deterministic)
1. Repair known encoding damage; join line-end hyphen splits when the joined form is a dictionary word or occurs elsewhere.
2. **Running headers and footers** are removed by geometry: lines inside the top and bottom margin bands (Y-coordinate clustering from the converter's layout output), which handles odd/even and chapter-specific headers. If the converter gives no coordinates, the repeated-line rule (same text after digit normalisation, at least 30% of pages) is the fallback and is logged as a fallback.
3. Layout-aware conversion to blocks (3.1); sentence segmentation inside blocks with abbreviation, decimal and citation protection.
4. **Deterministic non-claim filter:** headings, table-of-contents entries, bare citation lists, page furniture. Those segments are not sent to the model. (This replaces the separate selection call of revision 3.)
5. Quality flags per document and block: non-letter ratio, very short segments, encoding repairs, reading-order-suspect blocks, truncated sentences at page breaks. Claims from flagged blocks carry `low_quality_source` and are excluded from taxonomy proposals and debate evidence until reviewed.
6. Document type (report, bill, executive order, paper, op-ed, transcript) from metadata; every evaluation is stratified by it.

### Step 1: document context (one cheap call, or deterministic where possible)
- `outline`: headings with a one-line gist (at most 40 lines).
- `definitions_and_scope`: for bills, orders and standards, a glossary of defined terms ("high-risk AI means ...") and applicability clauses, **copied from the text with segment ids**, extracted by a pattern pass over definition sections plus one cheap call. Whenever a defined term appears in a window, its definition (not a paraphrase) is injected as `referent_context_only`.
- No thesis is passed to extraction (a model-written statement of the document's position steers ambiguous sentences). A thesis is tested in the ablation and added only if it helps.

### Step 2: windows
Section- and paragraph-aligned windows of at most **1,500 tokens** (stipulated; see section 8 for why this is a first-order parameter and is tested at 1,500, 3,000 and 6,000), never splitting a table or list, **overlapping by 3 segments**. Each window prompt carries the outline, the section heading path, the matched definitions and the window's segments with neighbours as context.

### Step 3: extraction (one call per window)
The model returns, for each segment that states something the document asserts, endorses or reports, the core fields of 3.2, or `[]` for a window with none. Ambiguous referents are resolved only from the window, neighbours, heading path, glossary or outline; otherwise the claim is returned with `resolution: unresolved`. Output is schema-constrained; if it hits the length limit the window is halved and re-run. **No separate selection stage and no ambiguity-listing stage** (a small model asked to list two-way modifier attachments invents ambiguities to satisfy the prompt); a two-call variant (extract, then resolve) is an ablation arm, not the default.
- **One automated retry** for each `unresolved` claim with expanded context (the section's opening paragraph plus the glossary). Still unresolved: stored as `unresolved`, kept as cold metadata, excluded from mapping and debate evidence, **no human review queue** (human review was declined, D-18, and an unstaffed queue is a graveyard).
- `implicit` segments (rhetorical questions, presuppositions) are listed with the reason and not verified.

### Step 4: verification
No step here uses salience (the tier is not known yet).
1. **Ids and structure**: cited ids exist; a table claim carries its table block; a list claim its lead-in.
2. **Numbers**: where the claim contains a number, a cheap pass fills the structured number, and the value, unit and population (the denominator) must match the evidence span, with percent and percentage points distinguished. "40% of surveyed researchers" to "40% of researchers" fails.
3. **Hard polarity and forbidden-upgrade pairs only** (deterministic): negation words present in the evidence and missing from the claim, or the reverse (a flag, decided by the judge); may/might/could to will/does/is; suggests/indicates to shows/proves/causes; some/many to most/all; one study to generally. **Paraphrased modality is not checked by span matching** ("a requirement to disclose" to "must disclose" is legitimate): that is left to the judge.
4. **Self-containedness**: no unresolved pointing expression ("it", "they", "this", "such", "these", "the authors") as the subject.
5. **Element-level judge** (strong model, different family from the extractor), on **every claim eligible to be shown to a debater**, in one batched call per window. The judge receives the claim, the cited evidence, and the **referent context** (the heading path, matched definitions and the segments the extractor was allowed to use, each tagged `referent_context_only`), so a correctly resolved referent is not rejected as unsupported. It decomposes the claim into elements (subject, relation with modality, object or effect, scope, condition, exception, quantity with population, attribution) and rules each `supported`, `unsupported`, `overstated`, `understated` or `qualification_missing`, states polarity of claim and evidence, and says whether the evidence attaches a qualification the claim omits. Labels that drive the repair: `unsupported_assertion`, `overstated`, `missing_qualification`, `wrong_attribution`, `wrong_referent`, `wrong_causal_relation`, `wrong_time`, `wrong_number`.
6. **Local entailment model: not used in the default pipeline.** Generic natural-language-inference models are weak on numbers, exceptions and deontic modality, and no pass cut has any evidence behind it. A groundedness checker trained for claim-level support (the MiniCheck family is the named candidate; not yet checked by the author against its paper) is an **ablation arm**: it replaces the judge on a cheap tier only if it matches the judge on the adversarial and perturbation sets (section 7) at a lower cost.
One repair per failed claim, with the element and error label named; a second failure sets `rejected`. A claim that passes is `accepted`. Rejected claims are sampled (5 to 10%) by a second judge prompt to monitor false rejections.

### Step 5: consolidation
Within a document, duplicates are looked for only in (a) the window-overlap zones, and (b) pairs with embedding similarity of at least 0.88 (stipulated) that also share an entity or number, or have overlapping evidence. A pair is labelled by rule where fields decide it (identical qualifiers and numbers: `duplicate`) and by a batched judge call otherwise: `duplicate`, `refinement`, `related`. Only duplicates merge. Opposite polarity or incompatible values on the same proposition store a `contradicts` relation (no resolution; the document's own inconsistencies are preserved). No global clustering of all claims in a long report (shared domain vocabulary makes every claim similar to every other).

### Step 6: stability monitoring (sample, not universal)
A second independent extraction (different model family, independently generated outline) runs on a stratified **5 to 10% sample** of documents, stratified by document type and quality flag, to estimate stability and recall, and on any document where the first run's unresolved or rejected rate is anomalous. Stability is a monitoring number; it is never used to rank or filter claims. The saved budget goes to the verification of step 4.5.

### Step 7: assignment to the taxonomy
For each `accepted` claim without `low_quality_source`:
1. **Retrieval across all node kinds** (Belief, Desire, Intention, Situation), by hybrid retrieval: dense embedding similarity plus BM25, fused by reciprocal rank, so exact statutory and technical terms ("compute threshold", "open weights") are not missed. The claim type is a **feature for ranking, not a filter**: an empirical claim can oppose an Intention node and support a Desire node. Top 20 per perspective, then a cross-encoder rerank to the top 5, and an Excludes veto.
2. **One batched judge call per claim** over its retained candidates (usually well under 15) returns, per candidate, one of four relations: `direct_support`, `direct_opposition`, `indirect_relevance` (with a one-sentence `bridge_inference` naming the inference the document does not make), `unrelated`. Only the two direct relations yield a stance (`supports`, `opposes`) and attach to a node in debate; an indirect relation is stored with its bridge and shown, if at all, labelled as an inference.
3. A `reported` claim's stance is the holder's, shown as "the document reports X holding this", and as the document's own only when `document_attitude` is `endorses`.
4. A claim with no mapping stores a reason: `no_similar_node`, `similar_but_not_aligned`, `too_ambiguous`, `out_of_scope`. Only the first and last feed concept proposals (step 9).
The node id is never produced by free generation. The seven-way relation vocabulary of revision 3 is cut to four because three of the seven were unlikely to be separable by judges; the ablation tests four against seven if inter-judge agreement on four is high.

### Step 8: enrichment and interpretation (after acceptance, on demand)
- **Salience tier and secondary fields** (3.3): a cheap call over accepted claims; ranking policies are chosen by the consumer (importance by tier; counter-evidence by relevance to the debate; audit by verification outcome), never combined into one score.
- **Commentary** (why a claim matters to a perspective): generated only when a debate or reader requests it, for an accepted claim with at least one direct mapping. It is checked by a **fact-injection check** only: it must introduce no number, name, date or causal claim absent from the claim and evidence, and each inferential step must be marked ("if so", "this would mean"). It is not run through the entailment judge of 4.5, because commentary is inference by design. Displayed as AI commentary, never as what the document says.

### Step 9: unmapped concepts
Cluster unmapped claims (reasons `no_similar_node`, `out_of_scope`) within a document; a cluster of two or more claims, or one claim that is central by tier, yields a concept proposal (a label of 3 to 8 words and a three-line genus-differentia definition). A proposal supported by claims from at least 3 distinct documents is surfaced for taxonomy review. `low_quality_source` claims do not count.

## 5. Parameters (all stipulated; each has an ablation arm)

| Parameter | Value | Note |
|---|---|---|
| Window size | 1,500 tokens (arms: 3,000, 6,000) | first-order; sets recall of the small extractor |
| Window overlap | 3 segments | boundary claims |
| Duplicate similarity | 0.88 plus shared entity or number, or evidence overlap | embedding-model scale-dependent |
| Retrieval k / rerank k | 20 / 5 per perspective | recall before precision |
| Repair attempts | 1 | cost bound |
| Unresolved retries | 1 | cost bound |
| Stability sample | 5 to 10% of documents | monitoring |
| Rejected-claim monitoring sample | 5 to 10% | false-rejection drift |
| Local entailment cut | none (model not in default pipeline) | ablation only |

## 6. Failure modes the test suite covers (each constructed until an observed example is found, and labelled so)

- **Structure:** multi-column interleave; merged or hierarchical table headers; units in a header; a qualification in a footnote; truncated sentence at a page break.
- **Logic and modality:** double negation; counterfactual turned prediction; "insufficient evidence that X" turned "X is false"; necessary versus sufficient condition; "except where"; concession ("although X, we believe Y"); comparative without baseline; "may" as permission versus possibility; nominalised obligation ("a requirement to disclose").
- **Attribution:** reported then disputed; quotation; endorsed reported claim; unknown speaker; historical position; cited study versus own finding.
- **Statutory documents:** a term defined in Section 2 governing an obligation in Section 40.
- **Speech acts:** rhetorical question; hypothetical; definition; assumption.
- **Evidence relation:** a survey of beliefs versus the belief's truth.

## 7. Evaluation (agent-labelled; no human annotation, D-18)

**Decision.** The PI declined human annotation (D-18); this revision does not reopen it. The consequence is stated plainly: results are **agent-labelled, never human-validated**, and every judge-based number carries its count and its calibration basis.
**Measures**, reported per dimension and per document type, never as one aggregate: claim detection and coverage; atomicity; evidence precision and completeness; modality, scope and number fidelity; attribution fidelity; self-containedness; duplicate and contradiction correctness; mapping correctness; unresolved and rejection rates with reasons; cost per document and per accepted claim.
**Judges.** At least two model families; two independent prompts and an adjudicator; used only after calibration on the labels we already hold (audited first for document types, difficulty and the sentence-versus-claim mismatch), agreement at least 0.80 with lower bound above 0.65, inter-judge agreement reported, degenerate all-same-label passes excluded.
**Metamorphic perturbation testing** (replaces most of the hand-built adversarial list): take real accepted claims and mutate them programmatically (swap may for will, drop an "except" clause, change a denominator, strip an attribution wrapper, flip a negation); a judge must flag at least 95% of mutations and must remain invariant to meaning-preserving paraphrases. Limit stated: it tests the errors the mutations encode, not unknown ones.
**Adversarial prosecutor pass** on debate outputs: a hostile checker is rewarded only for showing that a debater's cited claim misrepresents the raw source window. Run inside the end-to-end test (a debate agent argues from extracted claims; the prosecutor checks it against the source).
**Ablations**, each reporting recall, faithfulness and cost: window size (1,500, 3,000, 6,000); the schema (core fields only versus the revision 3 schema); one call versus extract-then-resolve; the thesis; the glossary injection; the element judge on all eligible claims versus a sample; the local groundedness checker against the judge; hybrid retrieval versus dense only; four relations versus seven.
**Operating point.** Precision for anything shown as documentary evidence (only `accepted` claims reach debaters); `needs_review`, `unresolved` and `implicit` kept for recall and later work.

## 8. Cost model (new: the review asked whether the architecture was ever priced)

**Observed.** The 905 source snapshots hold 9.34 million words, about 12.4 million tokens (words times 1.33; the estimate of tokens per word is an assumption). One read of the corpus by any model costs at least its input price on 12.4 million tokens. From the model registry's price list (read 2026-12-05, input / output per million tokens): gemini-3.1-flash-lite 0.25 / 1.5; gemini-3.1-pro-preview 2 / 12; claude-opus-5-5 4 / 20. **Constructed, assumptions stated:** if output is about 5% of input tokens, one pass costs roughly **$4** on flash-lite, **$32** on the 3.1 pro preview and **$62** on opus-5-5, before window overlap and prompt overhead (add 20 to 30%). The standing corpus envelope (t/1050) is $15, of which about $7.6 is used, so **any strong-model pass over the whole corpus needs a spend decision**; a small-tier pass fits.
**What this means for the question "small extractor plus heavy verification, or a strong extractor once".** I have not run the spreadsheet that would settle it, and the revision 3 design was not priced when it was written; it grew from one assumption (use the cheap tier for the large read) that I had not re-checked. The experiment that settles it is an ablation on a stratified sample, costed in full: arms (a) lean schema on the small tier, (b) lean schema on a mid tier, (c) lean schema on a strong tier, each followed by the same deterministic checks, with the judge on all eligible claims and on a sample. Report cost per accepted claim and faithfulness for each arm. The result decides the extractor tier; this document does not.
**Where the money goes.** The element judge on every eligible claim is the largest recurring cost: if the judge returns per-element verdicts for about 100 claims in each of 900 documents, its output is of the same order as an extraction pass. The design contains the cost by batching (one call per window), by keeping the judge output short (a verdict per claim, elements named only on failure), and by making "judge all" versus "judge a sample" an ablation. If the budget cannot carry it, the fallback is a stratified sample plus the metamorphic gate, with `accepted` claims from the unjudged remainder labelled `unjudged` and excluded from debate evidence.
Cost is reported per document and per accepted claim in every run.

## 9. Deferred register and changes across revisions

**What revision 4 cut or deferred, and what brings it back.**
| Item | Cut/deferred | Brought back if |
|---|---|---|
| Facets (`epistemic_mode`, `action_mode`, `temporal_orientation`) | cut from the extractor | a named query needs them; then computed after verification |
| Secondary qualifiers, `evidence_relation`, `discourse_links` | moved to post-verification enrichment | a consumer needs them |
| Separate selection call (3a) | replaced by a deterministic filter | the filter misses claim-bearing text on the test set |
| Separate ambiguity-listing call (3b) | merged into extraction with one retry | the ablation shows the separate stage improves recall |
| Thesis in extraction prompts | removed | the ablation shows a gain without added steering |
| Content-word coverage check | cut (decontextualisation lowers overlap legitimately; dropping "not" does not lower it) | never, unless a use is shown |
| Span-matching of every qualifier and modal | cut to hard polarity and forbidden-upgrade pairs | judge misses paraphrased modality in the perturbation set |
| Universal second extraction | sampled 5 to 10% | the sample shows large instability |
| Local NLI | removed from default | a groundedness checker beats the judge on cost at equal accuracy |
| Seven node relations | cut to four | inter-judge agreement on four is high and seven separates a consumer need |
| Hard kind filter (empirical to Belief, etc.) | cut to a ranking feature | never |
| Run C (targeted omission pass) | dropped | the 5 to 10% sample shows a recurring missed category |
| Human review queue for unresolved claims | not built (D-18) | a reviewer exists |
| Global within-document clustering | replaced by overlap zones and a high-similarity pair rule | duplicates are missed in the sample |
| Argument graph, cross-document proposition index, document-level causal pass | deferred; only the stored fields allow them later | a named analysis needs them (the causal pass is not recommended: models invent cross-section links on long documents) |
| Figure-derived claims | out of scope | a figure-reading step is built |
| Human-annotated gold set | declined (D-18) | the PI reverses it |
| Node definitions with necessary conditions; cross-perspective concept graph | proposed to the taxonomy owner; not a dependency | taxonomy owner adopts |

**Revision 2 (first review):** qualifiers, staged extraction, a stronger judge from another family, withdrawal of the 0.5 entailment cut.
**Revision 3 (second review):** facets, extended qualifiers, structured numbers, richer attribution, discourse links, lifecycle, element-level judge, recall-preserving stages, taxonomy relations, constructed adversarial set. Much of this is now deferred; see the register.
**Revision 4 (third review), adopted:** cut the schema to ten core fields; section-aligned windows of 1,500 tokens as the default (tested); remove the selection call, coverage check, span-matching of qualifiers, thesis and local NLI from the default path; fix the tier circularity in verification; judge receives referent context; commentary checked by a fact-injection check; consolidation restricted to overlap zones and high-similarity pairs; retrieval across all node kinds with hybrid BM25 and dense fusion; four node relations; geometric header removal; tables serialised whole; figure-only claims out of scope; a statutory glossary injected by rule; reported claims always `reported`; one automatic retry and no review queue for unresolved claims; Run B sampled; metamorphic perturbation testing and a prosecutor pass; the versioning chain; a cost model.
**Declined.** Reopening D-18 (the PI decided; the constructed set and the perturbation set are what is possible without it, and the limit is stated in section 7). Treating the reviewer's literature list as established: Claimify, Molecular Facts, VeriScore and MiniCheck were cited by the reviewer and **not checked by the author against the papers**; each enters only as an ablation arm or a design lean, not as a finding.

## 10. Questions for reviewers

1. **Core schema.** Is anything in the ten core fields removable without harm, or missing from a consumer's point of view?
2. **Window size.** At 1,500 tokens, is the loss of long-range context (cross-section conditions) acceptable given the heading path and glossary, or does it need a different aid?
3. **Judge scope.** Is judging every debater-eligible claim justified against the cost in section 8, or would you judge a stratified sample plus the perturbation gate?
4. **Merged extraction.** Does folding resolution into extraction, with one retry, lose claims a separate stage would catch?
5. **Unresolved claims.** Is cold storage enough, or is there a cheap automatic use for them?
6. **Evaluation without humans.** Beyond perturbation testing and a prosecutor pass, what else reduces correlated judge error without human labels?
7. **Anything still removable.** Which step would you cut next?

## Appendix A: prompts (draft text)

**Extraction (system).**
> You write the claims a document makes. You do not interpret them, judge them, or say what any group would think of them.
>
> You are given an outline, the section heading path, definitions copied from the document (`referent_context_only`), and numbered segments `[s123] text` with neighbouring segments as context. Return JSON matching the schema, or `[]` if the window has no claim.
>
> A CLAIM is one proposition that the document asserts, endorses or reports. Rules:
> 1. **One proposition per claim.** If a sentence states two things, write two claims. Keep a condition with its claim ("if X, then Y" is one claim) and copy it into `condition`.
> 2. **Stay inside the evidence.** Use only what the cited segments say. Do not add a number, a name, a cause, a purpose, a recommendation or a time that they do not give. Do not infer a proposition from the document's overall position or surrounding argument: context may resolve who or what a word refers to, never supply what is claimed.
> 3. **Keep every hedge, quantifier, scope, exception and number as the segments give it.** "may" stays "may" (or a faithful equivalent), "some" stays "some", "for high-risk systems" stays. Do not make a claim stronger, broader, weaker or more certain. A shorter claim is not acceptable if shortening changes who or what it applies to, how sure it is, or what it says.
> 4. **Self-contained, minimally.** Replace "it", "they", "this", "such", "these findings", "the authors", "as noted above" with the name or description that the segments, heading path or definitions give. Add nothing else. If a date has no year in the text, keep it as written; do not guess a year.
> 5. **Hedge** is the document's own wording, copied.
> 6. **Say who asserts it.** `attribution` is `document` only when the document asserts it in its own voice. When it describes what someone else claims, `attribution` is `reported` **whether or not the document agrees**: set `holder` (a name, or `unnamed_group` or `unknown_speaker`; never invent one) and `document_attitude` (`endorses`, `disputes`, `neutral`, `unclear`) with the ids of the words that show it. If the document disputes or qualifies the view, cite the report and the dispute. Never turn a reported view into the document's own claim.
> 7. **If you cannot tell what a word refers to** from the window, heading path, definitions or outline, write the claim as best you can and set `resolution` to `unresolved`, naming the expression. Do not guess.
> 8. **Type:** `empirical` (what is or was the case, statistics, findings, forecasts), `normative` (what ought to be), `strategic` (a proposed action, policy mechanism or method). Decide from the claim. `speech_act` is `assertion`, `hypothetical`, `definition` or `assumption`.
> 9. **Evidence:** the fewest segment ids that suffice; a table row's table, a list item's lead-in.
> 10. Do not use the names of any perspective or camp unless the document does. There is no required number of claims; do not pad.
>
> Example (invented subject). Segments: `[s4] In a trial of 212 clinics, appointment reminders cut missed visits by 31%, though the effect was smaller in rural sites. [s5] The Clinic Access Group recommends funding reminders statewide. [s6] Critics argue that reminders cost too much, a view we reject.` Claims: (1) "In a trial of 212 clinics, appointment reminders reduced missed visits by 31%." [s4], empirical, document. (2) "In the trial of 212 clinics, the effect of appointment reminders on missed visits was smaller in rural sites." [s4], empirical, document. (3) "The Clinic Access Group recommends funding appointment reminders statewide." [s5], strategic, document, hedge "recommends". (4) "Critics argue that appointment reminders cost too much." [s6], empirical, reported, holder `unnamed_group` ("critics"), document_attitude `disputes` (evidence [s6]). Wrong: "Reminders work, so the state should fund them" (two claims merged, a cause added); "It reduced missed visits by 31%" (not self-contained); "Appointment reminders cost too much" for s6 (a reported view turned into the document's own).

**Element-level judge (4.5, system).**
> You are given a claim, the cited evidence, and `referent_context_only` text the extractor was allowed to use to resolve references. Decompose the claim into elements (subject, relation with its modality, object or effect, scope, condition, exception, quantity with its population, attribution). For each element answer `supported`, `unsupported`, `overstated`, `understated` or `qualification_missing`, quoting the words that decide it; a referent supplied by the context text counts as supported. State the polarity of claim and evidence and the scope of any negation or quantifier. Say whether the evidence attaches a qualification the claim omits. Overall: `accept`, `repair` (name the element and one label: unsupported_assertion, overstated, missing_qualification, wrong_attribution, wrong_referent, wrong_causal_relation, wrong_time, wrong_number) or `reject`. Keep the output short: a verdict per claim, elements named only on a failure.

**Taxonomy relation judge (7.2, system).**
> A claim with its evidence, and several candidate taxonomy nodes with their definitions, includes and excludes. For each candidate give one relation: `direct_support`, `direct_opposition`, `indirect_relevance` (add one sentence naming the inference the document does not make), or `unrelated`. Topical similarity is not a relation. Quote the claim words and node words that decide it.

**Duplicate adjudication (5, system).**
> Two claims from one document with their evidence. Answer `duplicate` (same proposition, equivalent qualifiers; say which wording to keep), `refinement` (one adds a qualification or specificity; say which), or `related`. If they assert opposite or incompatible things, also answer `contradicts` and name the differing element (number, scope, direction, time, condition, hedge).

**Repair.**
> Your claim: "{claim}" citing {ids}. Check failed: element {element}, error {label}: {specific failure}. The cited segments say: "{evidence text}". Return a corrected claim that the cited segments support, no more and no less, or a corrected evidence list, or `drop` if the document does not make this claim.

**Commentary (8, on demand).**
> Claim: {claim}. Evidence: {evidence text}. Position of interest: {node description}. Write at most two sentences saying why this claim matters to someone who holds that position. Use only the claim and the evidence: no new fact, number, name or cause. Mark each inference with "if so" or "this would mean". Say what follows for the position, not what the document "aligns with".

## Appendix B: schema (shape of the extractor's output)

```json
{
  "claims": [{
    "proposition": "...",
    "evidence": ["s12", "s13"],
    "type": "empirical|normative|strategic",
    "speech_act": "assertion|hypothetical|definition|assumption",
    "attribution": "document|reported",
    "holder": null,
    "document_attitude": null,
    "attitude_evidence": [],
    "condition": null,
    "hedge": null,
    "resolution": "resolved|unresolved",
    "unresolved_elements": []
  }],
  "implicit": [{"segment": "s9", "kind": "presupposition|rhetorical_question|implication", "reason": "..."}]
}
```
Everything else in the record is added by later stages (3.3, 3.4).
