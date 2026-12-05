# Claim extraction: process specification (proposed, revision 2), for independent review

**Status:** target design: how extraction will work. **Author:** Computational Linguist, 2026-12-05 (ticket t/1241). **Revision 2** applies the first outside review (section 9 lists what changed and what was declined). **Audience:** reviewers who do not know this project. Implementation names (scripts, files) are left out on purpose; this document describes the algorithms, techniques and prompt text. Every numeric parameter is **stipulated** (a starting value chosen by the author, not derived from data) unless it says otherwise.

## 0. How to review this

Please read sections 1 to 6, then answer the questions in section 10. Disagree specifically: name the step, say what is wrong, and say what you would do instead and why. I am most interested in (a) steps that will fail on real documents, (b) steps that can be removed without loss, (c) places where a stronger technique exists, and (d) anything in the prompts that will make a model do the wrong thing.

## 1. Context

**The system.** A research platform for AI policy and safety literature. It ingests documents (about 900 today, mostly PDFs: reports, papers, bills, op-eds) and keeps a **taxonomy** of positions held by three perspectives: *Accelerationist* (favours fast development), *Safetyist* (prioritises safety, alignment and catastrophic risk), *Skeptic* (focuses on present-day harms, bias, labour and accountability). Each perspective's positions are nodes of three kinds, following a Belief/Desire/Intention scheme: **Belief** (an empirical claim: what is the case), **Desire** (a normative commitment: what ought to be), **Intention** (a strategy or policy approach: how to act). A fourth set, **Situations**, are concepts all three perspectives discuss but interpret differently.

**What extraction is for.** From each document we want the *claims the document makes*, each tied to the exact text that supports it, and then tied to the taxonomy nodes it bears on. Downstream, AI debaters representing each perspective receive a few of these claims as evidence ("the document says X, here is the quote"), the taxonomy grows from concepts nothing maps to, and readers can follow a debate statement back to documents. So an extracted claim must be: **faithful** (not stronger, broader or more certain than the source), **self-contained** (understandable without the document), **traceable** (points to the exact source text), and **non-partisan in phrasing** (what the document says, not what a camp would say about it).

**Constraints.** Cost matters (hundreds of documents, repeated runs): the extraction stages use a small model tier; a stronger model, from a different model family than the extractor, is available for judging and adjudication. Outputs are JSON. Documents are 1 page to 300 pages, converted to text of uneven quality (hyphen breaks, flattened tables, occasional encoding damage, multi-column reading-order errors). The taxonomy has about 900 nodes; a document sees a retrieved slice, not all of them.

## 2. Design principles

1. **Separate finding from interpreting.** The extraction stages produce only what the document says. Anything that views it through a perspective is a different object, produced later, labelled as commentary.
2. **Camp-neutral extraction, camp-aware mapping.** The document is read once for its claims. Which perspectives a claim bears on is decided afterwards, per claim, by retrieval and checks.
3. **Cite by id, never by copy.** The model is shown numbered segments and returns ids. The quote is whatever those segments say, exact by construction. Because a segment can be wrong (section 4, step 0), the model also sees each segment's neighbours and heading, and a claim from a poorly segmented region is held back from high-stakes use (step 0.6).
4. **Model proposes, code checks.** Each claim is verified by deterministic checks first, then local-model and strong-model checks on the survivors. A failed claim gets one repair attempt, then is dropped and logged; nothing is silently kept or silently lost.
5. **Refuse rather than guess.** A sentence whose referents cannot be recovered from local context and the outline is not extracted; it is listed as unresolved with the reason.
6. **No count targets in the prompt.** Count is an output, not an instruction. Salience is a later, separate step.
7. **Reproducible.** Model id and version, prompt hash, parameters and window layout are recorded with every result.

## 3. Definitions

- **Segment**: a sentence, a list item, a table row, a footnote, a caption or a heading, with a stable id `sN` (N counts from 1 over the whole document, in reading order) and a `kind` (`sentence`, `list_item`, `table_row`, `footnote`, `caption`, `heading`). Segments belong to **blocks** (a paragraph, a list, a table with its header and caption, a footnote group).
- **Evidence set**: one or more segment ids that support a claim. A claim drawn from a table row must include the table's header segment and its caption; a claim from a list item includes the list's lead-in; a claim from a footnote includes the sentence the footnote hangs on, when known.
- **Claim**: one proposition the document asserts or endorses, with its qualifiers kept as fields, stated so that a reader who has not seen the document understands it, with no pronoun or deictic pointing outside it. *Atomic*: the core proposition can be true or false as a unit. A conditional ("if X then Y") is one claim, with the condition kept both in the text and in the `condition` field. "A and B" is two claims unless the document asserts them as one inseparable statement.
- **Qualifiers** (first-class fields, copied from the evidence, empty when absent): `condition` (what the claim is conditional on), `scope` (population, setting, time or system class it is restricted to), `hedge` (the document's own hedge or force expression as a short span, such as "may", "it is possible that", "we cannot rule out", "must", "suggests"), and `quantifier` (some, most, all, a majority, none).
- **Claim types** (from the content, not from any perspective): `empirical` (what is or was the case, including statistics, study findings and forecasts), `normative` (what ought to be), `strategic` (a proposed action, policy mechanism or method of reasoning). These map one to one onto Belief, Desire and Intention.
- **Attribution**: `document` (the document asserts it in its own voice) or `reported` (the document reports someone else's view; the holder is named). A reported claim also carries `document_stance`: `endorses`, `disputes`, `neutral` or `unclear`, decided from the document's own words about the view. If the document reports and then disputes or qualifies a view, the evidence set contains both the report and the dispute.
- **Salience tier**: assigned in a separate step (step 9) from claims already extracted: 1 (central thesis, explicit recommendation, core evidence-backed empirical claim, direct normative commitment), 2 (a causal argument, mechanism, repeated evidence or key assumption supporting a tier-1 claim), 3 (illustration, anecdote, hypothetical introducing a concept not otherwise covered).

## 4. Process

### Step 0: text preparation (deterministic)
1. Repair known encoding damage (a table of mis-decoded punctuation sequences, only when the damaged pattern is present).
2. Join words split by a line-end hyphen when the joined form is a dictionary word or occurs elsewhere in the document; keep the hyphen otherwise.
3. Remove running headers and footers: lines that repeat on at least 30% of pages with the same text after digit normalisation.
4. **Structure first.** Use a layout-aware converter that returns reading order, tables (with header rows), captions, footnotes and list structure, not flat text. Segment within blocks: a rule-based sentence splitter that protects abbreviations, decimal numbers, citations ("et al.", "U.S.") and section numbers; table rows, list items, captions and footnotes are their own segments with a `kind`, and each table row stores a pointer to its header segment. Assign ids.
5. **Context attached to every segment shown to a model:** the nearest preceding heading, the previous segment and the next segment (marked as context, not extractable) when they are in the same block, and for table rows the header.
6. **Quality flags** per document and per block: fraction of segments with non-letter ratio above 0.4, fraction under 4 words, encoding-repair count, and a reading-order-suspect flag (a block whose segments interleave two columns, detected from the converter's layout output). Claims whose evidence lies in a flagged block carry `low_quality_source`, and **no claim with that flag drives a taxonomy proposal or is shown to debaters as evidence** until it is reviewed. They are still stored and reported separately.

### Step 1: document context (one cheap call per document)
Input: headings in order, plus the first 600 words and the last 300 words. Output: `outline` (headings with a one-line gist each, at most 40 lines) and `thesis` (at most 80 words: what the document argues and for whom). This is passed to every window so that a claim whose subject was named earlier can be stated in full.

### Step 2: windows
Split on block boundaries into windows of at most **6,000 tokens** (stipulated), never splitting a table or a list; consecutive windows **overlap by 3 segments** so claims at a boundary are seen twice and merged in step 5. Documents of at most 6,000 tokens are one window. Every window prompt includes the outline, the thesis, the window's segments with global ids and context, and the position (window k of n).

### Step 3: extraction (three small calls per window, temperature 0.1)
The single extraction call of the first draft is split, because each part has a different failure mode. All three are constrained by a JSON schema; if an output hits the length limit the window is split in two and re-run.
- **3a. Selection.** For each segment: does it contain a claim the document asserts or endorses (`yes`), none (`no`), or is it unsafe to read alone (`needs_context`)? The output also gives `no_claim_segments` for the coverage measures.
- **3b. Disambiguation.** For each `yes` or `needs_context` segment: list any referential ambiguity (a pronoun, "such", "these findings", "as noted above", an unresolved acronym) and structural ambiguity (a modifier or scope that attaches two ways), and state the resolved reading with the segment ids or outline line that supports it. If the correct reading cannot be recovered from the segment, its neighbours and the outline, answer `cannot_disambiguate` with the reason. Those segments produce no claim and are written to an `unresolved` list.
- **3c. Decomposition and decontextualisation.** For each resolved segment: write one or more claims under the rules in Appendix A, with qualifiers, type, attribution, holder, `document_stance` for reported claims, and evidence ids.
Salience is not asked for in any of these calls.

### Step 4: verification (cheap checks first, strong checks on survivors)
For each claim, in order:
1. **Ids and structure**: every cited id exists and lies in this window; a table claim cites its header and caption; a list claim cites its lead-in.
2. **Numbers**: every numeric token in `text` (digits with optional decimal and percent sign, number words one to ten and "half", "double") appears in the evidence text after normalising thousands separators and spelled-out forms.
3. **Coverage**: at least 70% of the claim's content words (non-stop words, stemmed) appear in the evidence text (stipulated). Names and acronyms in the claim must appear in the evidence or in the outline. A claim that fails coverage is not dropped at once if it passes steps 5 and 6: it is routed to the strong judge in step 7 (a legitimate paraphrase fails lexical coverage).
4. **Modal and quantifier consistency**: the `hedge`, `quantifier` and `scope` fields must each appear in the evidence (as a span), and the claim text must not contain a modal or quantifier absent from them. A short list of **forbidden strengthenings** is applied: may/might/could/can to will/does/is; suggests/indicates/is associated with to shows/proves/causes; some/many/several to most/all/every; one example/one study to generally; "recommend" to "require"; and the reverse weakening for must/shall/will. Negation is checked: a negation word in the evidence that is missing from the claim, or the reverse, fails.
5. **Self-containedness**: every referring expression in the claim resolves to a name or description that appears in the evidence or the outline. A list of pointing expressions ("it", "they", "this", "such", "these", "the document", "the authors", "the study", "as noted above") as a subject also fails.
6. **Entailment on survivors.** A natural-language-inference model scores *evidence text entails claim text*. **The pass cut is not fixed until it is tuned** on labelled overreach data (section 7); until then the entailment score is stored and not used as a gate, and checks 4 and 7 are the gate.
7. **Strong judge** (a different model family from the extractor) for: every tier-1 claim, every claim that failed coverage but passed the other checks, and every claim whose entailment score is within a stipulated band of the cut once the cut exists. It answers "does the evidence support exactly this claim, not more, not less", naming the element that differs.
A claim that fails goes back to the model once, with the specific failure ("the claim says 40% but the cited sentences contain 14%"; "claim says 'will' but the evidence says 'may'"), asking for a corrected claim or a corrected evidence set. A second failure drops the claim; the drop and its reason are recorded. Check results, entailment score and repair count are stored with the claim.

### Step 5: consolidation across windows
Group claims from all windows. First **cluster** by sentence-embedding similarity at 0.75 (stipulated; specific to the embedding model) so that only plausible pairs are compared. Two claims are **merge candidates** if their evidence sets overlap, or their similarity is at least 0.85 (stipulated). A candidate pair is merged only if the numeric-token sets are compatible (one contains the other, or neither has numbers; two claims that differ in a figure stay apart), the `hedge`, `quantifier`, `scope` and `condition` fields agree, and attribution and `document_stance` agree. Pairs in the similarity band 0.75 to 0.85, pairs with overlapping evidence but differing numbers, and pairs that differ only in a qualifier go to one adjudication call (strong model; Appendix C): "same proposition, different proposition, or one refines the other". The merged claim keeps the more specific text, the union of evidence ids, and the list of merged claim ids. Contradictory claims stay separate.

### Step 6: recall and stability
- **Second independent extraction.** Every document is extracted twice, the second time with a different segment order within the window and, where cost allows, a different small model. Claims are matched across the two runs by evidence overlap and similarity. A claim in both runs is marked `stable`. A claim in one run only is **not dropped**; it goes to step 4 as normal and is marked `single_run`. Segments cited by one run and not the other are the recall gap: they are sent once to the strong judge with the question "does this segment state a claim the document asserts; if so write it under the same rules".
- The check-worthiness classifier of the first draft is **deferred**: it is run only on a document where the second extraction is not run.
- The share of claims that are `stable` is the per-document stability measure (section 7).

### Step 7: assignment to the taxonomy (mostly retrieval, little generation)
For each claim without the `low_quality_source` flag:
1. **Candidate retrieval**: embed the claim text; take the top 20 nodes by cosine similarity from each perspective's nodes of the matching kind (empirical to Belief, normative to Desire, strategic to Intention), plus the top 5 Situation nodes. The claim text is embedded as written; it is **not** rewritten toward node vocabulary.
2. **Rerank**: a cross-encoder reranker scores claim and node description; keep the top 5 per perspective.
3. **Relevance gate**: keep a node only if its reranker score and embedding similarity both pass thresholds (stipulated; model-specific). A node with an "Excludes" clause whose excluded concept matches the claim better than the node's own description is vetoed.
4. **Stance** toward each kept node's proposition, directionally: `supports` (the document asserts the node's proposition), `opposes` (the document asserts its negation or rebuts it), `neutral` (engages without taking a side). Decided by the NLI model on (claim, node proposition) in both directions, with a one-call strong-model tie-break when the two directional scores disagree or fall within 0.15 of each other; the margin's rate of use is monitored. For a `reported` claim the stance is that of the *holder*; it is recorded as a holder stance, and the node attachment is shown to a reader as "the document reports X holding this", never as the document's position unless `document_stance` is `endorses`.
5. A claim may attach to nodes of several perspectives, each assessed independently. A claim attached to no node is an **unmapped** candidate.
When labelled (claim, node, stance) triples exist in sufficient number (a stipulated floor of 500 across the three perspectives), a constrained-decoding classifier over the retrieved candidates is compared with this chain on the same triples; the taxonomy node id is never produced by free generation.

### Step 8: interpretation (optional, on demand, labelled)
Not generated in bulk. Produced only when a debate or a reader requests it for a tier-1 claim with at least one node, one short call per claim and perspective, a commentary of at most two sentences: why the claim matters to that perspective, given only the claim, its evidence and the node description (Appendix D). It is stored as `commentary` with its own checks: it must introduce no number, name or causal claim not present in the claim or evidence (checks 2, 3 and 6 on the commentary against claim plus evidence). Commentary is displayed as AI commentary, never as what the document says.

### Step 9: salience tiers, ranking and budget
A separate call per document, over the list of verified claims (not the source), assigns tier 1, 2 or 3 under the definitions in section 3, with a one-line reason. Claims are then ranked by tier, then `stable` over `single_run`, then entailment score, then number of independent evidence segments. Downstream consumers apply a budget by taking from the top: for example all tier 1, then tier 2 up to a per-document limit scaled by length. Extraction itself imposes no cap.

### Step 10: unmapped concepts
Cluster unmapped claims within a document by embedding similarity (0.75, stipulated). A cluster of at least 2 claims, or a single tier-1 claim, produces a concept proposal: a label of 3 to 8 words and a three-line genus-differentia definition ("A [belief|desire|intention] that ..."; "Encompasses: ..."; "Excludes: ..."), written from the claims only. Proposals are accumulated across documents, and a concept proposed by claims from at least 3 distinct documents is surfaced for taxonomy review. Claims flagged `low_quality_source` do not count.

### Step 11: record
Store for each claim: text, qualifiers, evidence ids and the exact evidence text, type, attribution, holder, `document_stance`, tier and its reason, checks and entailment score, judge verdicts, repair count, `stable` or `single_run`, merged ids, node triples, commentary; for each run: model ids and versions, prompt hashes, parameters, window layout, document and block quality flags, the `unresolved` list, and counts of claims dropped per reason.

## 5. Parameters (all stipulated)

| Parameter | Value | Why this starting value | Depends on |
|---|---|---|---|
| Window size / overlap | 6,000 tokens / 3 segments | fits comfortably in a small model's reliable range; overlap catches boundary claims | none |
| Claim content-word coverage in evidence | 0.70, a routing cut (fail goes to the strong judge, not to a drop) | blocks imported concepts, tolerates paraphrase | stemming |
| Entailment pass score | **not set**; score stored, gate off until tuned (section 7) | a neutral 0.5 has no evidence behind it | NLI model |
| Cluster / merge similarity | 0.75 / 0.85; adjudication band 0.75 to 0.85 | numeric and qualifier guards do most of the work | embedding model scale |
| Retrieval k / rerank k | 20 / 5 per perspective | recall before precision | embedding model |
| Stance tie-break margin | 0.15 | within noise of the NLI model | NLI model |
| Repair attempts | 1 | cost bound | none |
| Extractions per document | 2 (different order, optionally different model) | stability and recall estimate | cost |
| Labelled triples before a learned linker is compared | 500 | none | corpus |

## 6. Failure modes considered

- **Garbled or flattened text, tables, footnotes, columns**: handled first in step 0 (layout-aware conversion, typed segments, header and caption as mandatory evidence, block quality flags); claims from flagged blocks are held out of taxonomy proposals and debate evidence.
- **Ambiguous sentences**: step 3b refuses rather than guesses; the refusals are counted and reported.
- **Reported versus asserted claims** (a report quoting opponents, then disputing them): attribution, holder, `document_stance` and evidence that includes the dispute.
- **Negation, modality and scope**: dedicated rule check (step 4.4) plus the strong judge on tier-1 claims; the small NLI model is not trusted alone.
- **Windows that disagree**: consolidation merges; contradictory claims within one document are both kept with their evidence.
- **Cheap-model variance**: two extractions per document, stability reported.
- **Long chains of cause or condition that span sections**: the outline and thesis are a weak guard; claims that depend on an earlier section's condition carry that condition's segment ids in evidence. This is not solved by flat windows; discourse-structure segmentation is an open item (section 10, question 5).
- **Prompt leakage from examples**: examples in the prompts use invented, topic-neutral subject matter.

## 7. Evaluation (planned; agents run it, no human labelling)

**Measures.** Per document: *grounding* (share of claims passing step 4 on the first attempt), *faithfulness* (judge: does the evidence support exactly this claim, not more), *element-level coverage* (the verifiable elements of the source that the claims capture, and the unverifiable elements wrongly included), *outcome-based decontextualisation* (judge: can a fresh reader verify the claim without the document, and does the claim's truth value match the source's), *recall* (judge: given the document's sentences, what share of the claims a careful reader would list are present), *duplicate rate*, *stability* (share of claims marked `stable`), *refusal rate* of step 3b with its reasons, and cost.
**Judges.** A stronger model, two independent prompts, a third adjudicating, with **at least one judge from a different model family than the extractor** (a same-family judge over-agrees on style and under-detects the extractor's own overreach). Used only after calibration against labels we already hold from earlier blind labelling (hundreds of sentence-versus-quote support labels, 70 labelled merge pairs, a small attribution set): a judge metric is used only if agreement with the labels is at least 0.80 with the lower bound of its interval above 0.65, and inter-judge agreement is reported next to it. Every reported statistic states the count it rests on. Results are reported as agent-labelled and calibrated, never as human-validated.
**Ablations.** Remove each of: sentence-id citation, the document context, overlap, the entailment check, the second extraction, the disambiguation stage, the rule checks of step 4.4, the two-stage split. Report the effect of each on grounding, faithfulness and cost.
**Entailment threshold (tuned first).** On the existing labelled overreach data, report precision and recall at several cuts, split by overreach type (strengthened modality, dropped scope, quantifier change, negation, added concept). Adopt the entailment gate only if the area under the curve is at least 0.75 with lower bound above 0.65; the rule checks of step 4.4 are evaluated on the same data and compared. A pass rule must also exclude the degenerate case where every item is labelled the same.
**Cost** is reported per document and per accepted claim.

## 8. What this specification deliberately does not do

It does not rank or score the perspectives' positions, does not fix a number of claims per document, does not rewrite claims toward the taxonomy's vocabulary, and does not ask any model for a taxonomy node id or a confidence.

## 9. Changes from revision 1 after outside review

**Adopted.** Qualifiers stored as fields; selection, disambiguation and decomposition split into three calls with an explicit refusal; salience moved out of extraction to its own step; `document_stance` added; table, list, caption and footnote structure treated as segmentation, with mandatory header and caption evidence and a hold on low-quality blocks; neighbour and heading context shown with each segment; cheap numeric, coverage and modal rules before NLI, with a strong judge from a different family on tier-1 claims; the 0.5 entailment cut withdrawn until tuned; a clustering step at 0.75 before merge; a second independent extraction replacing the check-worthiness pass; self-containedness stated positively; certainty cue as a copied span; commentary on demand only; element-level coverage and outcome-based decontextualisation as measures; inter-judge agreement reported.
**Adopted with a change.** "Keep only claims that recur across runs": single-run claims are kept and marked, because recurrence measures stability, not truth, and dropping them would lower recall. Paragraph-level ids: segments stay sentence-level but carry neighbours and heading; a paragraph is the evidence unit only when a claim spans a block.
**Not adopted yet.** Discourse-structure (RST-style) segmentation: no evidence yet that it beats the outline plus condition-carrying evidence; left as open question 5. A learned linking model: waits for labelled triples (floor in step 7). The reviewer's named reference method for the three-stage split was not checked against its paper by the author; the design here is stated on its own terms and the ablation in section 7 measures the split.

## 10. Questions for reviewers

1. **Qualifiers.** Are `condition`, `scope`, `hedge` and `quantifier` the right fields? What qualifier types in policy documents (time limits, exemptions, thresholds, "unless") do they miss?
2. **Disambiguation.** Is a refuse-and-list rule right for policy prose, or will it refuse too many sentences? What refusal rate would you expect, and what would you do with the unresolved list?
3. **Verification.** Is the rule list of forbidden strengthenings (step 4.4) complete enough, and is a strong judge on tier-1 claims plus calibration sufficient to replace a fixed NLI gate?
4. **Stability.** Does a second extraction with a different order and model give independent errors, or correlated ones? What would you vary instead?
5. **Long-range structure.** For causal or conditional chains across sections, would you add discourse relations, a document-level claim graph pass, or leave it to evidence that carries the earlier condition?
6. **Assignment.** Is the reported-claim handling in step 7.4 enough that the debate never shows a holder's view as the document's?
7. **Evaluation.** With judges from two model families and calibration on existing labels, what remaining bias would you test for?
8. **Anything we are still missing**, especially from claim-extraction, fact-checking and information-extraction work of the last two years.

## Appendix A: extraction prompts (draft text)

**3a. Selection (system).**
> You read numbered segments `[s123] text` from a document, with the nearest heading and neighbouring segments given as context. For each segment, answer `yes` if it states a claim the document asserts or endorses (including a view it reports from someone else), `no` if it is background, a transition, a citation list or a heading, and `needs_context` if it cannot be read alone. Return JSON matching the schema. No required number of `yes`.

**3b. Disambiguation (system).**
> For each segment marked `yes` or `needs_context`, list every pronoun, "such", "these", "this", "as noted above", unresolved acronym or two-way modifier attachment in it. For each, give the resolved reading and the segment id or outline line that supports it. If the correct reading cannot be recovered from the segment, its neighbours, the heading and the outline, answer `cannot_disambiguate` and give the reason. Do not guess.

**3c. Decomposition (system).**
> You write the claims a document makes. You do not interpret them, judge them, or say what any group would think of them.
>
> You are given a document outline, a short statement of what the document argues, segments `[s123] text` with context, and for each segment its resolved readings. Return JSON matching the schema.
>
> A CLAIM is one proposition that the document asserts or endorses, written so that a reader who has not seen the document understands it. Rules:
> 1. **One proposition per claim.** If a sentence states two things, write two claims. Keep a condition with its claim ("if X, then Y" is one claim) and also copy it into `condition`.
> 2. **Stay inside the evidence.** Use only what the cited segments say. Do not add a number, a name, a cause, a purpose, a recommendation or a time that they do not give. Keep each hedge and quantifier as written: "may" stays "may", "some" stays "some", "for high-risk systems" stays "for high-risk systems". You may add a short phrase only to name a subject the outline or the segments name; never to change strength.
> 3. **Numbers are copied exactly**, with their unit, population and date.
> 4. **Self-contained.** Every referring expression in the claim must be replaced by the name or description that the evidence or the outline gives for it. This includes "it", "they", "this", "such", "these findings", "the authors", "the document", "the study", "as noted above". Give a year for every date.
> 5. **Qualifiers.** Fill `condition`, `scope`, `hedge` and `quantifier` with the exact words from the evidence, or leave them empty. `hedge` can be a phrase such as "it is possible that" or "we cannot rule out".
> 6. **Say who asserts it.** `attribution` is `document` when the document states it in its own voice or endorses it. It is `reported` when the document describes what someone else claims and does not endorse it; then set `holder`, and set `document_stance` to `endorses`, `disputes`, `neutral` or `unclear` from the document's own words about it. If the document disputes or qualifies the view, cite both the report and the dispute. Do not turn a reported view into the document's view.
> 7. **Type.** `empirical` (what is or was the case, statistics, findings, forecasts), `normative` (what ought to be), `strategic` (a proposed action, policy mechanism or method). Decide from the content of the claim.
> 8. **Evidence.** List the segment ids that together support the claim; for a table row include its header and caption, for a list item its lead-in. Prefer the fewest segments that suffice.
> 9. **Do not use the names of any perspective, camp or school of thought in a claim**, unless the document itself does.
> 10. There is no required number of claims. Do not pad.
>
> Example (invented subject): segments `[s4] In a trial of 212 clinics, appointment reminders cut missed visits by 31%, though the effect was smaller in rural sites. [s5] The authors recommend funding reminders statewide.` gives claims: (1) "In a trial of 212 clinics, appointment reminders reduced missed visits by 31%." evidence [s4], empirical, document, hedge none, scope "212 clinics"; (2) "The effect of appointment reminders on missed visits was smaller in rural clinics than elsewhere." evidence [s4], empirical, document; (3) "Appointment reminders should be funded statewide." evidence [s5], strategic, document, hedge "recommend", scope "statewide". Wrong: "Reminders work, so the state should fund them" (two claims merged, a cause added) or "It reduced missed visits by 31%" (not self-contained).

**User (3c).**
> OUTLINE: {outline}
> THESIS: {thesis}
> WINDOW {k} of {n}. Segments (context lines are marked and not extractable):
> [s{i}] {text} ... 
> Return the JSON.

**Salience (step 9, system).**
> Below are claims extracted from one document, each with its evidence. Assign tier 1 (central thesis, explicit recommendation, core evidence-backed empirical claim, direct normative commitment), 2 (a causal argument, mechanism, repeated evidence or key assumption supporting a tier-1 claim) or 3 (illustration, anecdote, or hypothetical introducing a concept not otherwise covered). Give a one-line reason. No required number in any tier.

**Strong-model recall prompt (step 6).**
> Below are sentences from a document that one extraction run cited and another did not. For each, say whether it states a claim the document asserts or endorses. If yes, write the claim under the same rules and cite its id. If a sentence is background, a transition, a citation or a heading, say `none`.

**Repair prompt.**
> Your claim: "{claim}" citing {ids}. Check failed: {specific failure}. The cited segments say: "{evidence text}". Return a corrected claim that the cited segments fully support and no more, or a corrected evidence list, or `drop` if the document does not make this claim.

## Appendix B: schema (shape)

```json
{
  "claims": [
    {"text": "...", "evidence": ["s12", "s13"], "type": "empirical|normative|strategic",
     "condition": "", "scope": "", "hedge": "", "quantifier": "",
     "attribution": "document|reported", "holder": null,
     "document_stance": "endorses|disputes|neutral|unclear|null"}
  ],
  "no_claim_segments": ["s1", "s2"],
  "unresolved": [{"segment": "s7", "reason": "..."}]
}
```

## Appendix C: adjudication prompt (consolidation)

> Two claims from the same document, with their evidence. Answer with one of: `same` (they state the same proposition; say which wording to keep), `different` (they differ in a number, scope, direction, time, condition, hedge or quantifier), `refines` (one is a more specific form of the other; say which). Give one sentence of reasoning that names the differing element.

## Appendix D: commentary prompt (step 8)

> Claim: {claim}. Evidence: {evidence text}. Position of interest: {node description}. Write at most two sentences saying why this claim matters to someone who holds that position. Use only the claim and the evidence: no new fact, number, name or cause. Do not say what the document "aligns with" or "supports"; say what follows for the position.
