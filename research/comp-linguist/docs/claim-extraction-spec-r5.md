# Claim extraction: specification for implementation (revision 5)

**Status:** final for implementation, 2026-12-05. Supersedes revision 4 (ticket t/1241).

**Conventions.** Implementation and model names are left out; tiers ("small", "strong") are bound in configuration. Every numeric parameter is **stipulated** (a starting value, not derived from data) unless marked otherwise. Cost figures in section 6 are **estimates** built on revision 4's own assumptions; the pilot (7.3) replaces them with measurements.

## 1. Purpose and constraints

**The system.** A research platform for AI policy and safety literature: about 900 documents (reports, papers, bills, executive orders, op-eds, transcripts), mostly PDFs, 1 to 300 pages, converted to text of uneven quality. A taxonomy of about 900 nodes holds the positions of three perspectives (Accelerationist, Safetyist, Skeptic) as Belief, Desire and Intention nodes, plus shared Situation nodes.

**What extraction is for.** Three consumers, and nothing in this design exists that does not serve one of them:

1. **Debaters.** AI debaters for each perspective receive a few claims as evidence for a node: "the document says X, here is the quote."
2. **Taxonomy growth.** Concepts that many documents assert and no node covers become node proposals.
3. **Readers.** A reader follows a debate statement back to the exact source text.

A claim must be **faithful** (not stronger, broader, weaker or more certain than the source), **self-contained**, **traceable** to exact source text, and **non-partisan in phrasing**.

**The constraint that shapes the design.** There are about 900 nodes and, on revision 4's assumption of 100 claims per document, about 90,000 claims. Any strong-model step that runs once per claim costs a hundred times more than the same step run once per node. So the cheap work runs over the whole corpus once, and the strong-model work runs per node, on demand, and is cached (section 6 has the numbers).

**Fixed decisions.** No human annotation and no human review queue (D-18). Mapping is lazy: it runs per node when a debate needs it, never ahead of time. A corpus-wide claim-by-node matrix is not needed and is not built. Whether the corpus is re-extracted at all is decided by the pilot's comparison with the existing extractions (7.3). Outputs are JSON. The corpus spend envelope is $15 (t/1050), about $7.40 unspent.

## 2. Principles

1. **Find, do not interpret.** Extraction records what the document says, in camp-neutral wording. Perspectives enter only at mapping.
2. **Cite by id, never by copy.** The model returns segment ids; the quote is whatever those segments say.
3. **Model proposes, code checks, a judge confirms.** Nothing reaches a debater without all three. A failed claim gets one repair, then is `rejected` with its reason. Failure to verify is not evidence that the document lacks the claim.
4. **Context identifies, it never asserts.** Metadata, heading path, definitions and neighbouring segments may settle who or what a word refers to. They never supply a predicate, relation or conclusion.
5. **Explicit assertions only.** Implications, presuppositions and rhetorical questions are not extracted.
6. **Minimal decontextualisation.** Replace a reference only as far as the claim needs to be understood. Longer claims are harder to verify and cost more.
7. **The bloat gate.** A field, check or stage exists only if a named consumer in section 1 needs it and its cost is counted. Everything else is in the deferred register (section 9) with the condition that brings it back.
8. **Pay per use for strong models.** A strong-model call is made when a consumer needs its result, and the result is cached.

## 3. Data model

### 3.1 Segments and blocks

A **segment** has a stable id `sN` in reading order, a `kind` (`sentence`, `list_item`, `table_row`, `footnote`, `caption`, `quotation`, `heading`), page number, bounding box where available, original and repaired text, and its section heading path (for example "4 > 4.2 > Obligations").

A **block** is a paragraph, a list, a footnote group or a table. A table keeps its header rows, units and caption together; each row keeps its own id.

**Structural evidence is attached by code, not requested from the model.** When a claim cites a table row, code adds the table's header rows and caption to its evidence. A cited list item gets its lead-in. A cited segment containing a footnote marker gets the matched footnote. Figures are not read; a caption is treated as text.

### 3.2 Claim: what the extractor returns

Six fields. Three have defaults and are omitted from the output when the default holds.

| Field | Wire key | Values | Consumer |
|---|---|---|---|
| `proposition` | `p` | the self-contained claim text | all |
| `evidence` | `e` | segment ids | all (traceability) |
| `type` | `t` | `empirical`, `normative`, `strategic` | debaters and readers filter by it; evaluation is stratified by it |
| `speech_act` | `s` | `assertion` (default), `hypothetical`, `definition`, `assumption` | eligibility: only assertions are debate evidence |
| `attribution` | `a` | `document` (default), `reported_endorsed`, `reported_disputed`, `reported_neutral` | mapping decides whose stance a claim carries |
| `unresolved` | `u` | list of expressions the model could not resolve (default empty) | eligibility, and the retry in step 4 |

Rules:

- **A reported claim names its holder inside the proposition** ("Critics argue that ..."), using the document's own description. No invented identities. `type` describes the embedded proposition.
- **Reported stays reported.** A view the document attributes to someone else is never `document`, even when the document agrees; agreement is `reported_endorsed`. When the document's attitude is unclear, use `reported_neutral`. When the document disputes or endorses the view, the evidence cites the segments that show it.
- **Conditions, hedges, scope and exceptions live in the proposition.** They are not copied into separate fields.

### 3.3 Status and record

| Status | Meaning |
|---|---|
| `unjudged` | passed the code checks; no judge verdict yet |
| `accepted` | a judge accepted it; the only status a debater ever sees |
| `unresolved` | still has unresolved expressions after one retry; stored, not indexed |
| `rejected` | failed a check or the judge twice; stored with the reason, never deleted |

Each claim stores its provenance chain (document version, page, block, segment ids), the original and any repaired wording, the outcome of every check and judge call, any code flags, and the run that produced it. Runs are immutable.

**Versioning.** A content-addressed chain: `raw_document_hash`, then `parse_version` (segment hashes), then `extract_version` (model, prompt hash, schema hash). Judge results are cached under (claim hash, judge model, prompt hash); mapping results under (claim hash, node id, node hash, judge model, prompt hash). A prompt change re-extracts from stored segments. A taxonomy change invalidates only the changed nodes' mapping entries. Consumers read a materialised `current_accepted` view.

## 4. Pipeline

Steps 1 to 5 run once over the whole corpus on deterministic code and the small tier. Steps 6 to 8 run on demand on the strong tier and cache their results.

### Step 1: text preparation (deterministic)

1. Repair known encoding damage. Join line-end hyphen splits when the joined form is a dictionary word or occurs elsewhere in the document.
2. Remove running headers and footers by geometry (lines inside the top and bottom margin bands, from the converter's layout output). If the converter gives no coordinates, fall back to the repeated-line rule (same text after digit normalisation on at least 30% of pages) and log the fallback.
3. Convert to blocks; segment sentences inside blocks with abbreviation, decimal and citation protection; join a sentence split by a page break.
4. Drop non-claim segments before any model sees them: headings, table-of-contents entries, bare citation lists, page furniture. Headings survive as the heading path.
5. Set quality flags per block: non-letter characters above 30%; more than 30% of segments under four words; suspect reading order; a sentence that could not be joined across a page break. Claims from a flagged block carry `low_quality_source` and are excluded from debate evidence and concept proposals. There is no reviewer to clear the flag; the fix is a better parse, which produces a new `parse_version`.
6. Record document metadata: title, author or issuing organisation, publication date, document type. Every evaluation is stratified by document type.

### Step 2: document context

- **Metadata line** (from step 1.6). This is what resolves "we", "the authors", "this report" and "this year".
- **Definitions**, for bills, orders and standards only: defined terms and applicability clauses copied from the text with their segment ids, found by a pattern pass over definition sections plus one small-tier call per document. When a defined term appears in a window, its definition is injected verbatim, capped at 300 tokens per window with truncation logged.

No outline, section gist or thesis is generated. A model-written summary steers how ambiguous sentences are read, and the heading path already locates the window.

### Step 3: windows

Section- and paragraph-aligned windows of at most **1,500 tokens** (the pilot also tests 4,000). **Each segment is owned by exactly one window.** A window also carries up to three preceding and three following segments marked `(context)`. Lists stay whole. A table larger than a window is split by rows, with its header rows and caption repeated in each part.

Each prompt is ordered so the fixed text comes first and can be served from a prompt cache: system prompt, then document context, then heading path, matched definitions and segments.

### Step 4: extraction (small tier, one call per window)

The model returns the fields of 3.2 for each explicit claim in the window's owned segments, or an empty list. Output is schema-constrained. If the output hits the length limit, the window is halved and re-run.

- A claim must cite at least one owned segment; code drops any that do not. If adjacent windows produce claims with overlapping evidence ids and embedding similarity of at least 0.88, the earlier window's claim is kept. This is the only de-duplication at extraction time, and it uses no model call.
- A claim with a non-empty `unresolved` list gets **one retry** with wider context: the preceding window, the section's opening paragraph and the full definitions list. If it is still unresolved it is stored as `unresolved` and goes no further.

### Step 5: code checks (deterministic)

**Hard checks.** A failure triggers one repair call (Appendix A) and one re-check; a second failure sets `rejected`.

1. Every cited id exists and at least one is owned by the claim's window.
2. Every numeral in the proposition appears in the evidence after normalising thousands separators and number formats, with "percent" and "percentage points" treated as different units.

**Flags.** Stored on the claim and handed to the judge as hints. A flag never rejects a claim by itself, because each of these lexical tests misfires on legitimate paraphrase.

3. A negation word present in the evidence and missing from the proposition, or the reverse.
4. A forbidden upgrade: may/might/could becoming will/does; suggests/indicates becoming shows/proves/causes; some/many becoming most/all; "one study" becoming a general statement.
5. The proposition begins with a pointing word ("it", "they", "this", "these", "such", "the authors").

A claim that passes is `unjudged`. Claims that are `unjudged`, assertions, and free of `low_quality_source` are indexed for retrieval: a dense embedding plus BM25 over the proposition. Hybrid retrieval matters here because exact statutory and technical terms ("compute threshold", "open weights") must not be missed.

### Step 6: faithfulness judge (strong tier, on demand)

A claim is judged the first time a consumer needs it: when step 7 finds it directly relevant to a node, when step 8 uses it as a cluster representative, or when a reader opens it. The verdict is cached.

The judge is a strong model from a **different family than the extractor**. It receives the claim, its evidence (with attached structure from 3.1), the referent context the extractor was allowed to use (metadata, heading path, matched definitions, context segments, each tagged as referent context), and any code flags. It returns `accept`, or `fail` with one label and a reason of at most 20 words:

`unsupported`, `strength_changed` (stronger, weaker, broader, narrower or more certain), `missing_qualification`, `wrong_attribution`, `wrong_referent`, `wrong_number_or_date`, `wrong_polarity`.

A qualification is "missing" only when leaving it out changes what the claim applies to, how strong it is, or whether it is true. A separate finding in the same sentence is a separate claim, not a missing qualification.

On `fail`, the extractor gets one repair call naming the label and reason. The repaired claim goes back through step 5 and one more judge call. A second failure sets `rejected`. Calls are batched by source window so claims sharing evidence share one prompt.

### Step 7: mapping claims to nodes (strong tier, per node, on demand)

Mapping starts from the node, not the claim, and it is lazy: it runs the first time a debate needs evidence for a node, and the result is cached. The first debate on a node waits for these calls.

1. **Retrieve.** Query the claim index with the node's label and definition: dense similarity plus BM25, fused by reciprocal rank. Collapse near-duplicates from the same document (similarity of at least 0.88, keep the higher-ranked). Keep the top 20. Claim `type` and node kind are not filters: an empirical claim can oppose an Intention node.
2. **Judge the relation.** One call with the node (definition, includes, excludes) and the 20 claims with their evidence. Each claim gets one relation: `direct_support`, `direct_opposition`, `indirect`, `unrelated`. Topical similarity is not a relation. The output lists only the claims that are not `unrelated`.
3. **Judge faithfulness** (step 6) for each claim with a direct relation that has no cached verdict. A claim repaired in step 6 gets its relation re-judged once.
4. **Serve.** Debaters receive `accepted` claims with a direct relation, with their quotes. `indirect` is stored and not shown.
5. **Whose stance.** A `reported_*` claim carries its holder's stance and is shown as "the document reports X holding this." It is shown as the document's own position only when it is `reported_endorsed`.

The node id always comes from the retrieval query, never from model output.

### Step 8: concept proposals (batch, on request of the taxonomy owner)

1. For every indexed claim, compute its highest dense similarity to any node. Claims below 0.45 (stipulated; depends on the embedding model and must be re-set if it changes) are candidates.
2. Cluster the candidates **across the corpus**. Keep clusters with claims from at least three distinct documents.
3. Judge faithfulness (step 6) for up to five representative claims per cluster. Drop clusters with fewer than three accepted representatives from three documents.
4. One strong-tier call per surviving cluster writes a label of 3 to 8 words and a three-line genus-differentia definition, citing the representative claims. The proposal goes to the taxonomy owner.

## 5. Parameters (all stipulated)

| Parameter | Value | Tested in pilot |
|---|---|---|
| Window size | 1,500 tokens | yes, against 4,000 |
| Context segments per side | 3 | no |
| Definitions cap per window | 300 tokens | no |
| Unresolved retries | 1 | no |
| Repair attempts (code check, judge) | 1 each | no |
| Near-duplicate similarity | 0.88 | no |
| Claims retrieved per node | 20 | no |
| No-similar-node similarity | below 0.45 | no |
| Distinct documents for a concept proposal | 3 | no |
| Extractor tier | small | yes, against strong and against the existing extractions |

## 6. Cost

**Inputs taken from revision 4.** 905 documents, 9.34 million words, about 12.4 million tokens at an assumed 1.33 tokens per word. Registry prices per million tokens, input / output: small tier 0.25 / 1.50; strong tier A 2 / 12; strong tier B 4 / 20. Claim density assumed at 100 per document, so about 90,000 claims. **Claim density is the largest unknown here and the first thing the pilot measures.**

**Why revision 4's cost model was wrong.** It assumed output is 5% of input, about 620,000 tokens. At 90,000 claims that is 7 tokens per claim; a claim record in revision 4's schema is roughly 110. It assumed 20 to 30% prompt overhead; at 1,500-token windows the fixed prompt is about as large as the window. It did not price the per-claim taxonomy judge at all, and that was the largest cost in the design.

| Stage | Assumptions | Small tier | Strong A | Strong B |
|---|---|---|---|---|
| Extraction, revision 4 schema | 24.8M in, 9.9M out | $21 | n/a | n/a |
| Faithfulness judge on every claim (revision 4) | 20.8M in, 1.8M out | n/a | $63 | $119 |
| Taxonomy judge per claim (revision 4) | 180M in, 20M out | $75 | $600 | $1,125 |
| **Extraction, this spec** | 8,300 windows; 20.7M in, 4.5M out (about 50 tokens per claim) | **$12** | $95 | $173 |
| **Mapping all 900 nodes, this spec** | 3.2M in, 0.45M out | n/a | **$12** | **$22** |
| **Faithfulness for directly mapped claims** | about 7,200 claims; 3.6M in, 0.15M out | n/a | **$9** | **$17** |

Revision 4 run eagerly would cost roughly $160 at its cheapest configuration and over $1,000 with strong judges. This spec costs about $12 for extraction plus cents per debate for mapping and judging. The two mapping rows above are the ceiling that lazy spend approaches if every node is eventually debated: $21 to $39. Prompt caching and batch pricing, where the registry offers them, lower the extraction figure.

**The one spend decision.** Full-corpus extraction on the small tier is estimated at $12 against $7.40 remaining. It is approved or declined after the pilot, on measured cost and on the comparison with the existing extractions (7.3). If the existing extractions are kept, no extraction spend is needed.

Every run reports cost per document and per accepted claim.

## 7. Evaluation and gates

Results are **agent-labelled, never human-validated** (D-18). Every judge-based number is reported with its count, per document type, never as a single aggregate.

### 7.1 Regression fixtures

The constructed cases in Appendix C run through the full pipeline with asserted outputs. Each is replaced by an observed example when one is found, and labelled as constructed until then. They must pass before the pilot.

### 7.2 Judge gate (perturbation test)

Take 300 `unjudged` claims from the pilot whose wording stays close to their evidence. Mutate each by program: swap "may" for "will", drop an "except" clause, change a denominator, strip an attribution wrapper, flip a negation. Add 100 meaning-preserving paraphrases. The faithfulness judge must fail at least 95% of mutations and accept at least 90% of paraphrases. **No judged claim reaches a debater until the judge passes this gate.** Limit: it tests the errors the mutations encode, not unknown ones. Where existing labels fit the task, the judge is also checked against them (agreement of at least 0.80, lower bound above 0.65).

### 7.3 Pilot

Twelve documents, two per document type, about 165,000 tokens in total. Four arms:

| Arm | Extractor | Window |
|---|---|---|
| Baseline | the existing extractions for these documents, as stored | n/a |
| A | small tier | 1,500 |
| B | small tier | 4,000 |
| C | strong tier | 1,500 |

If the registry holds a newer small-tier model than the one in use, it runs as a fifth arm at 1,500. All claims from all arms, including the baseline, go through the same code checks where they apply and the same faithfulness judge against the same source text. An existing claim that carries a quote in place of segment ids is tied to segments by string match; one that cannot be tied to source text counts as untraceable. Estimated cost $5.

The pilot reports, per arm and document type: claims per 1,000 source tokens; output tokens per claim; share of claims traceable to source segments; unresolved rate; failure rate per code check; judge failure rate by label; recall against the pool of accepted claims found by any arm; cost per accepted claim.

It decides three things and replaces the estimates in section 6:

1. **Whether to re-extract.** Re-extract only if the best new arm beats the baseline by at least 10 points on judge acceptance rate or on pooled recall, or if more than 10% of baseline claims are untraceable (stipulated thresholds). Otherwise keep the existing extractions, bring them into the record format of section 3, and run steps 5 to 8 over them.
2. **Extractor model**, if re-extracting: the cheapest arm within 5 points of the best arm on both acceptance rate and pooled recall.
3. **Window size.**

### 7.4 Ongoing

Each run reports the pilot's rates. A second judge prompt re-examines 5% of rejected claims to watch for false rejections. In the end-to-end debate test, a prosecutor model checks each claim a debater cited against the raw source window and reports any misrepresentation.

## 8. Build order

1. Step 1 and the segment store; structural fixtures pass.
2. Steps 2 to 5 on the pilot documents; all fixtures pass.
3. Step 6 and the judge gate.
4. Pilot report, then the decision to re-extract or keep the existing extractions.
5. Full-corpus extraction, or conversion of the existing extractions to the record format of section 3.
6. Step 7, then step 8.

## 9. Deferred register

| Item | Brought back if |
|---|---|
| `condition`, `hedge`, `holder`, `attitude_evidence` as separate fields | a consumer needs to query them apart from the proposition |
| List of `implicit` segments | a consumer for implications or rhetorical questions is named |
| Secondary fields (scope, quantifier, temporal, structured numbers), facets, salience tier, `evidence_relation`, `discourse_links` | a named query needs one; then computed on accepted claims only |
| Outline, section gists, thesis in the extraction prompt | the pilot's unresolved rate shows heading path and metadata are not enough |
| Judging every claim eagerly | a consumer needs corpus-wide accepted counts and the spend is approved |
| Mapping all nodes ahead of time | the wait on a node's first debate becomes a problem |
| Claim-first mapping, per document or corpus-wide | a reader view of "every node this document bears on" is asked for |
| Cross-encoder rerank; Excludes veto as a separate step | relation-judge results show poor candidates in the top 20 |
| Within-document duplicate, refinement and contradiction labelling | a consumer needs a document's internal contradictions |
| Second independent extraction for stability | the pilot's pooled recall is not informative enough |
| Local groundedness checker (MiniCheck family) in place of the judge | it passes the judge gate at lower cost |
| Separate selection and ambiguity-listing calls | the deterministic filter drops claim-bearing text in the fixtures |
| Commentary on why a claim matters to a perspective | specified by the debate and reader layer, not here; it must be labelled AI commentary and never stored as a claim |
| Figure-derived claims | a figure-reading step is built |
| Human-annotated gold set; human review queue | D-18 is reversed |
| Argument graph, cross-document proposition index, causal pass | a named analysis needs them |

## Appendix A: prompts

**Extraction (system).**

> You list the claims a document makes. You do not interpret them, judge them, or say what any group would think of them.
>
> You receive document metadata (title, author, date, type), a section heading path, definitions copied from the document, and numbered segments `[s123] text`. Segments marked `(context)`, and the metadata, heading path and definitions, are there only to tell you who or what a word refers to. Never take what is claimed from them.
>
> Return JSON matching the schema. Return an empty list if the window has no claim.
>
> A CLAIM is one proposition that the document explicitly asserts or reports. Do not extract what is only implied, presupposed or asked as a rhetorical question.
>
> 1. **One proposition per claim.** If a sentence states two separate things, write two claims. A condition, exception, scope limit or hedge is part of its claim and stays in it: "if X, then Y" is one claim.
> 2. **Stay inside the evidence.** Use only what the cited segments say. Do not add a number, name, cause, purpose, recommendation or time. Do not infer a claim from the document's overall position.
> 3. **Keep the strength.** "May" stays "may", "some" stays "some", "for high-risk systems" stays. Never make a claim stronger, broader, weaker or more certain than the segments do.
> 4. **Self-contained, minimally.** Replace "it", "they", "this", "we", "the authors", "as noted above" with the name the segments, metadata, heading path or definitions give. Add nothing else. If a date has no year in the text, keep it as written.
> 5. **If you cannot tell what a word refers to,** write the claim as best you can and list the expression in `u`. Do not guess.
> 6. **Who asserts it** (`a`). Omit for the document's own voice. When the document describes what someone else claims, name that holder in the claim as the document names them ("Critics argue that ...") and set `rep_endorsed`, `rep_disputed` or `rep_neutral` by the document's attitude; use `rep_neutral` when unsure. If the document endorses or disputes the view, cite the segment that shows it. Never turn a reported view into the document's own claim.
> 7. **Type** (`t`): `emp` (what is, was or will be the case), `norm` (what ought to be), `strat` (a proposed action, policy or method). For a reported claim, type the view being reported.
> 8. **Speech act** (`s`): omit for an assertion; otherwise `hyp` (a hypothetical or counterfactual), `def` (a definition), `assume` (a stated assumption).
> 9. **Evidence** (`e`): the fewest segment ids that support the claim, at least one of them not marked `(context)`.
> 10. Do not name any perspective or camp unless the document does. There is no required number of claims.
>
> Example (invented subject). Metadata: author "Clinic Access Group", 2024, report. Segments: `[s4] In a trial of 212 urban clinics, appointment reminders cut missed visits by 31%. [s5] They may also reduce staff overtime, though the trial did not measure this. [s6] We recommend that the state fund reminders in all urban clinics. [s7] Critics argue that reminders do not change attendance, a view the trial contradicts.`
>
> Claims: (1) "In a trial of 212 urban clinics, appointment reminders reduced missed visits by 31%." e [s4], t emp. (2) "Appointment reminders may also reduce staff overtime, though the trial of 212 urban clinics did not measure this." e [s5], t emp. (3) "The Clinic Access Group recommends that the state fund appointment reminders in all urban clinics." e [s6], t strat. (4) "Critics argue that appointment reminders do not change attendance." e [s7], t emp, a rep_disputed.
>
> Wrong: "Appointment reminders reduce missed visits by 31%" (scope dropped: the trial covered urban clinics). "Reminders reduce staff overtime" ("may" dropped). "They may also reduce staff overtime" (not self-contained). "Appointment reminders do not change attendance" (a reported view made the document's own). "Reminders work, so the state should fund them" (two claims merged and a cause added).

The unresolved retry uses the same prompt, with the claim's evidence segments as the only owned segments and the wider context of step 4.

**Faithfulness judge (step 6, system).**

> You receive claims, the evidence each cites, text marked `referent_context` that may be used only to identify who or what is meant, and optional flags from automatic checks. For each claim, decide whether the evidence supports exactly what it says.
>
> Check, in order: who or what it is about; the relation and how strongly it is stated; polarity and the scope of any negation; quantities with their population and unit; dates; conditions and exceptions; who is said to hold the view. A referent taken from `referent_context` counts as supported. A predicate taken from it does not. Legitimate paraphrase is fine ("a requirement to disclose" and "must disclose" say the same thing). A qualification is missing only if leaving it out changes what the claim applies to, how strong it is, or whether it is true. Treat flags as hints, not findings.
>
> For each claim return `accept`, or `fail` with exactly one label (`unsupported`, `strength_changed`, `missing_qualification`, `wrong_attribution`, `wrong_referent`, `wrong_number_or_date`, `wrong_polarity`) and a reason of at most 20 words that quotes the deciding words.

**Relation judge (step 7, system).**

> You receive one taxonomy node (definition, includes, excludes) and numbered claims with their evidence. For each claim give its relation to the node: `direct_support` (the claim, as stated, is a reason to hold the node), `direct_opposition` (as stated, a reason against it), `indirect` (relevant only through an inference the document does not make), or `unrelated`. Sharing a topic is not a relation. A claim that falls under the node's excludes is `unrelated`. Return only the claims that are not `unrelated`, each with the claim words and node words that decide it, at most 15 words.

**Repair.**

> Your claim: "{claim}" citing {ids}. It failed: {label}: {reason}. The cited segments say: "{evidence text}". Return a corrected claim that these segments support, no more and no less, or a corrected evidence list, or `drop` if the document does not make this claim.

**Concept proposal (step 8).**

> These claims come from different documents and match no existing taxonomy node. If they share one concept, give it a label of 3 to 8 words and a three-line definition: what kind of thing it is, what sets it apart, and what it does not cover. Cite the claim numbers it rests on. If they do not share one concept, say so.

## Appendix B: extractor output schema

```json
{
  "claims": [{
    "p": "self-contained claim text",
    "e": ["s12", "s13"],
    "t": "emp|norm|strat",
    "s": "hyp|def|assume",
    "a": "rep_endorsed|rep_disputed|rep_neutral",
    "u": ["expression that could not be resolved"]
  }]
}
```

`p`, `e` and `t` are required. `s`, `a` and `u` are optional and default to assertion, document and empty. Code expands wire keys to the field names of 3.2 on ingest. Everything else in the record is added by later steps.

## Appendix C: regression fixtures

Each fixture is a short source passage with the expected claims, statuses or flags.

- **Structure:** multi-column interleave; merged or hierarchical table headers; units in a table header; a qualification in a footnote; a sentence split by a page break; a table larger than one window.
- **Logic and modality:** double negation; a counterfactual that must not become a prediction; "insufficient evidence that X" that must not become "X is false"; necessary versus sufficient condition; "except where"; concession ("although X, we believe Y"); comparative without a baseline; "may" as permission versus possibility; nominalised obligation ("a requirement to disclose").
- **Attribution:** reported then disputed; quotation; endorsed reported view; unknown speaker; historical position; a cited study versus the document's own finding; a survey of beliefs versus the truth of the belief.
- **Reference:** "we" and "this report" resolved from metadata; an antecedent in the preceding window; a term defined in Section 2 governing an obligation in Section 40.
- **Speech acts:** rhetorical question (not extracted); hypothetical; definition; assumption.
- **Numbers:** percent versus percentage points; "40% of surveyed researchers" that must not become "40% of researchers".
