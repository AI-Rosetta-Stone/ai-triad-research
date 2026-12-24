# Functional spec: the New Topic flow, Topic Home and the pack switcher

**Status:** Draft 7 (adds the PI's decision D-149: Design's spec and mockups accepted as drawn; stage 7 is the person's review, not an automatic check, D-156). Reviewed by the Tech Lead (t/1974#3), PowerShell (t/1974#5) and Design (t/1990#2); the PI approved the direction (D-142) and the mockups (D-149) on 2026-12-11. The UX spec is `docs/ux/new-topic-flow.md`. Nothing here is built until phases 1 to 4 of the separation have landed · **Author:** Platform Architect · **Date:** 2026-12-11 · **Last updated:** 2026-12-17 (the table "Conditions carried since draft 7" added; the flow is unchanged) · **Ticket:** t/1974 (phase 5, t/1947)

This document says what the getting-started experience does. It does not say how it looks:
the screens are Design's, and the direction is the PI's. It expands the section "Getting-started
experience" of `docs/design/HLD-platform-topic-separation.md` and rests on the same decisions
(D-124 to D-133).

## Who it is for

The PI first, then partner teams the PI invites (D-125). The person is a subject researcher. They
know their topic and do not know this tool's method. They work on their own machine, in the
desktop app or in PowerShell, with their own AI key unless they are the PI running the pilot
(D-132).

## Words on screen

This document, the manifest and the commands use the platform's own terms. The person using
the flow sees plainer ones. Design proposed them (t/1990#2) and the PI accepted them with the
mockups (D-149).

| In this spec and in code | On screen |
|---|---|
| Camp | Perspective, which the app's screens already say |
| Sub-topic | Sub-topic |
| Seed node | Starting point ("a starting point drafted by the tool") |
| Beliefs, desires, intentions | The same words, each with a one-line explanation the first time |
| Persona, soul document | Voice |
| Pack | Topic. The person opens and switches topics. |

## Rules that hold at every stage

1. **A person approves what each stage produces.** The tool proposes and the person edits,
   accepts or rejects. Nothing the tool drafts enters the taxonomy without a decision per item.
2. **Every result is written into the pack**, so the work can stop and resume on another day or
   another machine. The pack is a git repository, so each approval can be a commit.
3. **The tool's guesses stay visibly apart from sourced material** (see "Seed and sourced").
4. **Cost is shown before it is spent.** Each step that calls a model shows the number of calls
   and an estimated cost as a range first ("about $0.40 to $0.80, 12 calls"), and the actual
   cost after. The person sets one budget for the topic at stage 1, in dollars. When the next
   step would pass it, the flow stops and asks.
5. **Approving never spends.** No model is called when a person approves an item. What the
   review shows is what is written. Any enrichment that needs a model is a separate step with
   its own cost shown.
6. **The app and PowerShell do the same steps.** Each stage is one or more module commands. The
   app runs those commands; it holds no second implementation.
7. **A stage can be reopened.** Later stages show what an earlier change invalidates. Two things
   cannot be reopened freely. One is a camp's key and id prefix once a node uses them
   (ADR-0005, section 1). The other is the topic id once written.

## What a pack holds while it is being set up

The manifest `topic.json` (schema: `lib/topic/schema.ts` on `feat/t1943-topic-manifest`) needs at
least two camps to be valid, so it cannot exist before stage 3. The flow therefore keeps its own
record beside it.

| File in the pack | Written at | Holds |
|---|---|---|
| `setup/flow.json` | Stage 1 onward | Per stage: state (not started, in progress, approved, reopened), who approved and when, calls made and cost, and the stage's working draft. The topic id and name. |
| `setup/scope.json` | Stage 1 | What is in and out of scope, the core proposition, the tensions. The manifest has no field for scope today. |
| `setup/subtopics.json` | Stage 2 | Each sub-topic's label, one-paragraph description and tensions. The manifest's `topic.subtopics` holds the labels only (up to 80 characters each). |
| `camps/<key>.profile.json` | Stage 3 | Typical proponents (kinds of people), and any key texts a person adds. The manifest's camp entry holds the label, role, description, colour and glyph. |
| `topic.json` | End of stage 3 | The manifest. Written once it can be valid; updated by later stages only through the flow. |
| `taxonomy/…`, `personas/…`, `summaries/…`, `debates/…` | Stages 4 to 8 | The same files the AI pack has |

Whether `scope`, the sub-topic descriptions and the camp profiles become optional manifest fields
or stay separate files is an interface question for Shared Lib (see "Asks of other owners").

## The nine stages

The stages are of three kinds (Design, t/1990#2).

- **Setup, stages 1 to 5.** A sequence done once, shown as steps ("Step 3 of 5"). Each
  finished step can be reopened.
- **Growth, stages 6 to 8.** A loop with no end: documents lead to the camp review and to
  debates, and both send the person back to documents. These never appear as steps. They
  appear on Topic Home as measures and as the next best action.
- **Sharing, stage 9.** Done when the person chooses.

Phase 5 builds stages 1 to 6. Stage 7 follows them and needs no research track (D-156), stage 8
after it, and the hosting half of stage 9 with the Azure stamps (phase 6). Until phase 8 lifts
the limit, a topic has three camps, no more and no fewer.

### Starting a topic

"New topic" asks for a name and offers a folder under the person's Documents, which they can
change. The app creates the pack there, restarts onto it, and opens at stage 1. The restart
comes first so that the topic named in the window is always the one being edited. The app's
check of a data folder must accept a pack that is still in setup.

The pack is a git repository, and the person does not need to know it. Each approval is saved
as a commit by the tool. The screens say "Saved" and show the history in plain words. Git is
named only in stage 9.

The tool never deletes a pack. "Remove from the list" takes a topic off the switcher and leaves
its folder alone. A topic abandoned in setup stays where it is until the person deletes the
folder themselves.

### Stage 1. Frame the topic

| | |
|---|---|
| **The person** | States the overall issue in one sentence (up to 300 characters). Says what is in scope and what is out. Sets the budget for the topic ("stop and ask me at $5"). |
| **The tool** | Critiques the sentence and offers up to three sharper wordings. It checks four things: that it is one issue and not a domain ("religion" is a domain; "the place of religion in public schooling" is an issue); that a reasonable person could be for it and another against it; that the wording does not presuppose one side; and that the scope is clear. It proposes a topic id (a slug) and a short domain phrase used in prompts ("energy policy"). |
| **Written** | `setup/flow.json`, `setup/scope.json` |
| **Approved** | The issue sentence, the topic id, the domain phrase, the scope, the budget |
| **Reuses** | The debate topic critique and Topic Scope (`lib/debate/topicCritique.ts:364`, `lib/debate/prompts/topic-crux.ts:6`) take a plain sentence and return a rating, issues, a rewritten sentence, a core proposition, tensions and off-scope topics. They were written to judge a debate resolution, and the critique also needs taxonomy embeddings and an audience, which a new topic does not have. Debate Engine decides whether to adapt them or write an issue critique beside them. |
| **Model calls** | A handful per attempt |

The topic id is frozen at approval. The flow says so before the person confirms.

### Stage 2. Pick the key sub-topics

| | |
|---|---|
| **The person** | Picks five to eight sub-topics from a suggested list, renames them, adds their own. |
| **The tool** | Proposes ten to fifteen sub-topics, each with a one-paragraph description and the main tensions within it. |
| **Written** | `setup/subtopics.json`; the labels go into the manifest at stage 3 |
| **Approved** | The list |
| **Reuses** | Nothing today. `Get-TopicFrequency` labels topics from citations that already exist, so it serves later, as a check on this list. |
| **Model calls** | One or two |

Sub-topics are subjects. They are the columns of the coverage grid in stage 6, so each needs a
description good enough to sort nodes and document passages by subject.

### Stage 3. Set the camps

| | |
|---|---|
| **The person** | Edits and accepts the proposed camps. |
| **The tool** | Proposes three camps on the template of D-126: one for the issue, one against it, and a skeptic that sees both sides and reframes. For each: a label, a role, a description (up to 600 characters), typical proponents, a key, an id prefix, a colour and a glyph. It suggests no key texts, because a model invents them; real sources come in stage 6. It then shows two of the chosen sub-topics as each camp sees them, one paragraph per camp. |
| **Written** | `topic.json` (first write, `campsVersion` 1), `camps/<key>.profile.json` |
| **Approved** | The camps. The flow states that each camp's key and prefix are fixed once stage 4 writes nodes. |
| **Reuses** | The manifest schema's checks: two to five camps, unique keys, prefixes and labels, and the reserved prefixes (`sit`, `pol`, `ent`, `org`, `cc`, `term`). |
| **Model calls** | A few |

The side-by-side paragraphs teach that a camp is a worldview and a sub-topic is a subject.
People new to the method confuse the two. If a proposed "camp" reads the
same as a sub-topic, the tool says so.

Colours come from a palette Design supplies, so that any three to five camps stay
distinguishable in every theme. The person picks from it and does not type a colour.

A small step of its own follows the camps. It asks, in plain words, whether the topic will
recommend policy actions (D-126) and whether its claims can be checked against evidence (the
fact-check switch from the religion paper check). Both are module switches in the manifest.

### Stage 4. Seed the BDI

| | |
|---|---|
| **The person** | Reviews a first set of beliefs, desires and intentions for each camp and a first set of situations. Accepts, edits or rejects each one. |
| **The tool** | Drafts them from the issue, the scope, the sub-topics and the camp profiles. Starting size: five of each category per camp (45 nodes) and ten situations, each with one interpretation per camp. Every one is marked as a seed. |
| **Written** | A proposal file under `taxonomy/proposals/`; on approval, the camp files and the situations file. The embeddings are rebuilt in a step that follows, on the machine, at no cost. |
| **Approved** | Each node, one at a time |
| **Reuses** | The proposal file format and its review: `Approve-TaxonomyProposal` and the app's `ProposalReviewDialog` (`taxonomy-editor/src/renderer/components/shared/ProposalReviewDialog.tsx:61`), which already refuses to apply anything without a decision. Seeding is a new generator that writes the same format, so there is one review path for seeds, for proposals from documents and for concepts harvested from debates. |
| **Model calls** | One per camp and one for situations, roughly |

Two things in today's code must change first, and both are already planned.
`Invoke-TaxonomyProposal` writes its proposal file under the code repository and not the data
root (t/1978). `Approve-TaxonomyProposal` picks the target file from a fixed map of the four AI
files (`scripts/AITriad/Private/Invoke-ProposalApply.ps1:32-37`), which phase 2 replaces with the
topic context.

The PowerShell owner's review (t/1974#5) found that the proposal format is not yet enough for
seeding. Five changes follow from it.

| Today | Needed |
|---|---|
| Apply builds a node from a fixed list of fields, so an `origin` in the proposal is dropped. | Apply copies `origin`, and the node schema has the field. |
| A proposed situation carries a label and a description. Its interpretations are written by a model call when it is approved. | The proposal may carry the interpretations, one per camp, and apply uses them. The review then shows what will be written, and rule 5 holds. |
| Apply calls a model once per created node for an aphorism, so 45 seeds are 45 calls nobody was shown. | Apply makes no model call for a seed. Aphorisms are produced later as a batch (`Invoke-AphorismBatch`) with its cost shown. |
| Apply checks ids against a pattern that names the AI prefixes (`Test-PovNodeId`), and refuses an id that exists. | Phase 2 makes the check read the manifest. A second seeding run writes a new proposal with fresh ids and leaves approved nodes alone. |
| Apply does not rebuild embeddings; it tells the person to run `Update-TaxEmbeddings`. | The flow runs that step after approval. |

### Stage 5. Draft the personas

| | |
|---|---|
| **The person** | Reads each camp's persona, adjusts it, then reads one short debate to hear the voices, and adjusts again if needed. |
| **The tool** | Drafts a persona (soul document) per camp from the camp's description, profile and approved seed nodes, in the format of the AI personas. Runs one short debate on a question taken from the sub-topics. |
| **Written** | `personas/<key>.soul.json`, at the paths the manifest names; one debate under `debates/` |
| **Approved** | Each persona |
| **Reuses** | The persona resolver (`lib/debate/debateEngine/soulResolution.ts:23`) and the debate engine, once phase 3 reads personas from the pack. |
| **Model calls** | A few for the drafts; about 46 for a short debate, which cost $0.09 on the AI topic (t/1050#87) |

A persona edit changes how every later debate of the topic behaves. Debate Engine's condition
for phase 3 applies here. The behaviour revision recorded with each debate must cover the
active topic's persona files (t/1943#3).

### Stage 6. Find and pick documents

| | |
|---|---|
| **The person** | Chooses documents and gives them to the tool as links or files, guided by the coverage grid. Reviews the taxonomy changes each batch proposes. |
| **The tool** | Shows a grid of camps against sub-topics. For thin cells it suggests search queries, which need no key texts and never name a title, author, organisation or study. It also lists any key texts a person added to the camp profiles. It ingests each document, summarises it from each camp's view, links passages to nodes, and proposes new and changed nodes. |
| **Written** | The document, its snapshot and metadata in the topic's sources repository; `summaries/<id>.json`; conflict records; proposal files; on approval, the taxonomy and `source_index.json` |
| **Approved** | Which documents to ingest, and each proposed taxonomy change |
| **Reuses** | `Get-IngestionPriority` (gaps with a suggested search query and a reason), `Import-AITriadDocument`, `Invoke-POVSummary` and `Invoke-BatchSummary`, `Invoke-TaxonomyProposal`, `Approve-TaxonomyProposal`, `Build-NodeSourceIndex` |
| **Model calls** | Summarising cost $0.038 per document on the AI topic (t/1050#19) |

The flow advises starting with ten to fifteen documents per camp and preferring texts in which
a camp states its own position. Those numbers are starting values the pilot measures.

The tool does not search the web or fetch documents by itself in this version. It suggests where
to look and the person chooses. Choosing sources is a research judgement, and automatic search
would add spend and questions about the right to copy. Whether to add it later is a product
question for the PI.

`Import-AITriadDocument` has no dry run and writes on the first call
(`scripts/AITriad/Public/Import-AITriadDocument.ps1:404-473`). The flow shows the batch and its
estimated cost and asks for confirmation before it calls it. `Invoke-TaxonomyProposal -WhatIf`
calls the model today and skips only the file write (`Invoke-TaxonomyProposal.ps1:157`); the TL
has asked PowerShell to fix that as a bug, and the flow depends on the fix.

**How much there is to review.** A proposal run reads the whole topic's health data, not one
document, so the number of items does not grow with the batch of documents. Of the eighteen
proposal files under `taxonomy/proposals/` in this repository I read fourteen (four did not
parse in a quick read). They held between 0 and 33 items each, and eleven held four or fewer. The prompt asks for conservative proposals and sets no limit. Each item carries
a reason, the documents it rests on and their count (`rationale`, `evidence_doc_ids`,
`evidence_count`). There is no confidence score. The review can therefore group items by camp
and category and sort them by how many documents back them.

### Stage 7. Review the camps

| | |
|---|---|
| **The person** | Looks at how the documents and nodes spread over the camps, and decides whether the camps still fit: keep them, add one, or edit a camp's description. |
| **The tool** | Shows what stage 6 already measures: documents and nodes per camp and sub-topic, the coverage grid, and the concepts that fit no existing node. It makes no suggestion to split, merge or add a camp. |
| **Written** | A change to the camps, made by the person on the camp screen of stage 3, raises `campsVersion`. |
| **Approved** | Each change |
| **Reuses** | The stage 6 grid, and the unmapped-concept records. The summary viewer lists those per document today and `Get-TaxonomyHealth` counts them across the pack; the pack-wide list (concept, suggested label, document, open or resolved) is a new view over the same records. It costs no model call. |

**Decided (D-156, 2026-12-11).** The flow does not discover camps automatically. The person names
the camps at stage 3, where the tool drafts candidates for them to edit, and this stage is a
review the person does. There is no camp-check report, no "not yet available" state and no
research track in front of it.

Adding a camp is an addition. Splitting or merging camps moves nodes between id prefixes, which
is a data migration and not a button (ADR-0005, section 6).

### Stage 8. Debate to improve the BDI (after phase 5)

| | |
|---|---|
| **The person** | Picks debate topics from a ranked list, and reviews what each debate adds. |
| **The tool** | Holds the stage back until the topic is ready (see below). Ranks candidate debate topics, runs the debate, and offers what it produced for review. Tracks how much each debate adds and says when the yield falls off. |
| **Written** | The debate files; on approval, conflicts, verdicts, debate references on nodes, and concepts queued as proposals |
| **Approved** | Each debate topic, and each harvested item |
| **Reuses** | `Invoke-AITDebate`; the app's `HarvestDialog` (`taxonomy-editor/src/renderer/components/shared/HarvestDialog.tsx:715`) and its harvest queue, which feeds `Invoke-TaxonomyProposal -IncludeHarvestQueue`; `Export-AggregatedCruxes`; `Find-SituationCandidates` |

Three parts are new.

- **Readiness.** `Get-TaxonomyHealth` reports many measures and has no overall pass or fail. The
  flow needs one. As a starting rule, every camp has at least three sourced nodes in each of the
  three categories, and no camp is below 0.6 times the mean node count (the health data's
  existing imbalance signal, `Get-TaxonomyPovImbalanceSignals.ps1:35`).
- **Ranking.** No command ranks debate topics today. The ranked list draws on four signals:
  conflicts and cruxes between camps; situations whose interpretations are thin or far apart;
  nodes that much depends on and few documents support; and cells of the coverage grid that
  documents have not filled.
- **Yield.** Each debate's harvest record gives the count of items accepted. As a starting rule, when
  the mean of the last three debates is under a quarter of the mean of the first three, the flow
  says that more debates are adding little and points back to stage 6.

The harvest dialog today ticks every item by default (`HarvestDialog.tsx:128,153,167`), so
pressing Apply accepts everything. That conflicts with rule 1. So the items start unticked for
every topic, with "select all" per group, a count of items chosen, and an Apply button that is
disabled at zero and states the count (Design, t/1990#2). It changes how the AI topic behaves
today, and the PI accepted it with the mockups (D-149).

### Stage 9. Share or host

| | |
|---|---|
| **The person** | Pushes the pack to a GitHub repository they own; asks for hosting if they want it. |
| **The tool** | Checks the pack: the manifest is valid, every file it names exists, ids are well formed, a licence is stated, the sourced share is reported, and no key or secret is in the files. |
| **Written** | Nothing new in the pack |
| **Approved** | The push is the person's. Hosting is approved by the PI for each topic (D-125). |

In phase 5 this stage is the check and written instructions. Creating a repository in the PI's
organisation is the PI's action. Hosting waits for phase 6.

## States every step has

The stage tables describe a step that works. Each step that calls a model or a command also
has these states, and the screens must show each one.

| State | What the person sees and can do |
|---|---|
| Running | What is being done and how far it is ("call 12 of 46"). A debate takes minutes. The person can leave the screen and come back. Cancelling stops before the next call and keeps what is done. |
| Failed | What failed, in plain words, and "Try again". Nothing already produced is lost; the draft in `setup/flow.json` holds it. |
| Partly done | Which items were produced and which were not (for example 7 of 10 documents summarised), with "Continue". |
| Stopped at the budget | The spend so far, the estimate for the step, and a choice to raise the budget or stop. |
| No AI key | Which key is missing and where to enter it. Steps that need no model still work. |
| Offline | The same, for the network. Review and editing still work. |
| PowerShell 7 missing | What to install and where to get it. The check runs when the app starts, before the flow is offered. |

## What reopening a stage does

Reopening a stage starts from the approved text. Nothing downstream is deleted. Items that
were drafted from the text that changed are flagged for review ("drafted from an earlier
version"), and the person decides on each. Before a change is saved, the screen says in one
sentence what it will flag.

| The person changes | Flagged for review | Not affected |
|---|---|---|
| A camp's label, short label, colour or glyph | Nothing | Everything; ids do not change |
| A camp's description or profile | That camp's seed nodes that are still unsourced, its persona, its interpretation in seed situations | Sourced nodes, summaries, debates already run |
| A camp's role | That camp's persona | Nodes |
| The issue sentence or the scope | The sub-topic list, the camp descriptions, and through them the items in the row above | The topic id; anything sourced |
| The list of sub-topics | The coverage grid is recomputed. Seed situations drafted for a removed sub-topic. | Camp nodes |
| A persona | Nothing is flagged. Later debates use the new text, and earlier debates record the version they ran with. | |
| A module switch (policy actions, fact-checking) | Nothing. Turning one off hides its screens and steps and keeps its data. | |
| A camp's key or id prefix, or the topic id | Not possible once used (rule 7) | |

A node backed by a document is never flagged by a change of wording upstream. It rests on the
document, not on the draft.

## Seed and sourced

**What the data has today.** No field on a node marks it as drafted by a model or as lacking a
source. The links from nodes to documents are in the summaries
(`pov_summaries.<camp>.key_points[].taxonomy_node_id`, `factual_claims[].linked_taxonomy_nodes[]`)
and are inverted into `taxonomy/Origin/source_index.json` by `Build-NodeSourceIndex`. A node
created by approving a proposal gets a change-history entry and no source reference
(`Invoke-ProposalApply.ps1:196-197`).

**What the spec defines.** Two separate facts about a node.

| Fact | Values | Where it comes from |
|---|---|---|
| **Origin**: how the node was first drafted | `seed` (stage 4), `document` (a proposal from ingested documents), `debate` (a harvested concept), `person` (typed by hand) | A new optional field on the node, written once at creation and never changed. The values are a closed list that a later pack format can extend. A node without the field has an unknown origin; that is every node of the AI pack today, and they are not backfilled. |
| **Support**: what backs the node | One of three states (PI, D-147): **evidenced**, **cited, not yet evidenced**, **no source** | Computed, and never stored on the node as a state, so it cannot go stale. Evidenced: the source index links one or more passages of summarised documents to the node. Cited: no passage is linked, and the node cites one or more documents. No source: neither. |

- A node with **no source** carries the unsourced mark, whatever its origin. A **cited** node is
  shown in a second, lighter state, "cited, not yet evidenced" (Design, mock 08). An evidenced
  node shows neither. A seed node leaves "no source" when a passage is linked to it or a
  document is cited for it; it stays a seed by origin.
- **The sourced share is three numbers**: evidenced, cited and no source. They are reported for
  the topic, per camp and per category. For the AI topic today: 886 evidenced (83.5%), 60 cited
  (5.7%) and 115 with no source (10.8%).
- Both states are shown wherever a node is shown: in the taxonomy, in debate references and in
  exports. How they look is Design's.
- **Where a citation comes from.** In the AI pack it is `source_refs`, an older field on the
  node that nothing writes today; every document it names exists and is summarised
  (PowerShell, t/2001#2). The source index gains a third kind of link for it, beside key
  points and factual claims, with no quote and no position, so that there is one place to read
  (a schema change for Shared Lib and a builder change for PowerShell, then a rebuild of the
  index). Letting a person add a citation to a node by hand is not part of phase 5.
- **The mark is a setting of the pack** (TL, t/1974#3) with three values: off, on in the
  desktop app only, and on everywhere. The template for a new pack sets it on everywhere, and
  a person using the flow cannot turn it off from the app. A pack that does not state the
  setting shows no mark. **For the AI topic the PI decided in two steps.** First, on in the
  desktop app (D-143). Then, after seeing Design's mark and the list, on the hosted site as
  well when the feature is built, for nodes with no source, with a page that explains the mark
  (D-148). So the AI pack's setting is "on everywhere" when it is written. D-148 covers the
  mark only, and the PI confirmed that with the mockups (D-149). Hosted readers see the mark on
  nodes with no source (mock 13) and the page that explains it (mock 14). The lighter "cited"
  state, the filter, the list of unsourced nodes and the share stay in the desktop app. The
  setting is written to the AI pack when the feature is built, not before. Where it lives is
  Shared Lib's to say; a module switch in the manifest fits.
- **A new topic starts with every node unsourced**, so a loud mark on all of them would say
  nothing. Design's answer (t/1990#2): a small quiet glyph on each unsourced node, the count
  on Topic Home ("Sourced: 0 of 55"), an "Unsourced" filter in the taxonomy, and the word with
  its explanation in the node's detail. A situation shows in its detail how many of its linked
  nodes are sourced.
- The link from a passage to a node is itself made by a model during summarising. "Sourced"
  means a document was linked to the node, not that a person checked the link. The spec does not
  add a human check of each link; the existing extraction-quality checks apply.

Because support is computed, the sourced share works for the AI topic with no change to its
data (D-127).

**The AI topic today.** Computed with no model call from the committed data of `ai-triad-data`
at the remote's `main`, commit fc5b1fb1 (2026-12-11 02:57 EST):

| Camp | Nodes | Linked to one or more documents | To two or more | Not linked |
|---|---|---|---|---|
| Accelerationist | 235 | 182 (77.4%) | 143 | 53 |
| Safetyist | 416 | 356 (85.6%) | 281 | 60 |
| Skeptic | 410 | 348 (84.9%) | 248 | 62 |
| All camps | 1,061 | 886 (83.5%) | 672 | 175 (16.5%) |

An earlier version of this table said 168 of 1,054. It was computed from a working copy of the
data that held someone's uncommitted edits, and I labelled it with a commit it did not match.
The figures above are read from a commit. The list of the 175 nodes is in
`engineering/platform-architect/t1992-unsourced-ai-nodes.md`.

Three things the figures show, and each changes the design.

- **The number moves daily.** The index was last built on 2026-12-09, and nodes added since
  count as not linked until it is rebuilt. Topic Home shows the date of the index beside the
  share and offers to rebuild it (`Build-NodeSourceIndex`, no model call).
- **A node can cite its sources itself.** 60 of the 175 carry `source_refs`, a list of
  documents on the node that the index does not count. The PI decided they are a state of
  their own, "cited, not yet evidenced" (D-147), which leaves 115 nodes (10.8%) with the mark.
  For 46 of the 60, no passage of any summary was ever linked to the node. For the other 14 a
  cited summary does name the node and the index still has no entry; PowerShell is checking
  whether the builder drops them, so the 60 may fall a little.
- **Being used in a debate is not a source.** 102 of the 175 carry `debate_refs`. That field
  lists the debates that referred to the node; the harvest step appends to it
  (`taxonomy-editor/src/server/storage/harvestStore.ts:71-73`). It does not say the node came
  from a debate, and an earlier draft of this section wrongly called these nodes debate-born.
  So the list has two classes by source: 60 nodes that name documents themselves, and 115 with
  no source recorded, of which 102 have been used in debates and 13 have not.

The 469 situations have no entries in `source_index.json` at all; the index links documents to
camp nodes only. Situations reach documents through the camp nodes they link to, so the
sourced share is defined for camp nodes, and how a situation shows its support is left open.

## Topic Home

The app already has a Home page (`taxonomy-editor/src/renderer/components/RosettaStoneTab.tsx`,
sections in `components/home/`). Topic Home is that page showing where the open topic stands. It
is not a new rail item. It works for every pack, the AI pack included.

Topic Home is for the desktop app in this version. The hosted app and a signed-out reader keep
today's Home page, which greets newcomers. Setup progress, spend and review queues are an
editor's business. On the hosted AI site the one change a reader sees is the mark on nodes with
no source, with the page that explains it (D-148, D-149).

**Measures**

| Measure | Definition | Source |
|---|---|---|
| Setup progress | The state of each stage | `setup/flow.json`. Hidden for a pack that has none, such as the AI pack. |
| Coverage grid | Camps against sub-topics. Each cell: distinct documents, and sourced nodes. Nodes and passages are assigned to the nearest sub-topic by embedding similarity, with an "unassigned" column. | Manifest, `setup/subtopics.json`, embeddings, `source_index.json` |
| Sourced share | As defined above, with the count of seeds still unsourced | Taxonomy, `source_index.json` |
| Balance | Node count per camp and category; a warning when the largest is more than twice the smallest | The health data (counts in `Measure-PovCategoryCoverage.ps1`; the warning at `Get-TaxonomyHealth.ps1:124`) |
| Documents | Ingested, summarised, per camp | Sources metadata, `summaries/` |
| Waiting for review | Proposals not yet decided, harvested concepts queued, concepts seen in three or more documents that match no node | `taxonomy/proposals/`, `harvest-queue.json`, the health data |
| Debates | Count, and items accepted per debate over time | `debates/`, `harvests/` |
| Spend | Calls and cost so far, against the budget if one is set | `setup/flow.json`, the call log |

Embedding similarity groups text by subject. That is the wrong tool for finding camps
(ADR-0005, section 5) and the right one for sorting by sub-topic. A large "unassigned" column
suggests a missing sub-topic, and the page says so.

The AI pack declares no sub-topics, so its coverage grid is not shown. Choosing sub-topics for
the AI topic frames the research and would be the PI's decision; it is not needed for anything
in this plan.

**Next best action.** One recommendation with its reason, chosen by fixed rules in this order.
No model is called, so the same state always gives the same advice.

| Order | When | The page advises |
|---|---|---|
| 1 | A stage of the setup is unfinished | Continue it |
| 2 | Items are waiting for review | Review them |
| 3 | A camp has fewer than the starting number of documents | Find documents for that camp |
| 4 | A cell of the grid is empty or thin | Find documents for that camp and sub-topic, naming the thinnest cell |
| 5 | The balance warning is on | Grow the smallest camp and category |
| 6 | The topic is ready to debate and the yield has not fallen off | Debate the top-ranked topic |
| 7 | The yield has fallen off | Ingest more documents, or stop |

## The pack switcher

**What exists today.** The app reads one data folder per process. The folder comes from
`AI_TRIAD_DATA_ROOT`, then `.aitriad.json`, then a default
(`taxonomy-editor/src/main/fileIO.ts:112-114`). Its paths are fixed when the main process loads
(`fileIO.ts:215-220`), so the one place that changes it, the first-run dialog, saves the new
folder and restarts the app (`ipc/dataRepoHandlers.ts:27-33`). The data repository's address is
a literal (`dataRepoHandlers.ts:42`). There is no menu or setting to change the folder later.

**Behaviour**

- The open topic's name is always visible in the window. A person must never wonder which
  topic they are editing.
- The switcher lists the packs this machine has opened (path, topic id, name), and offers "Open
  a pack folder" and "New topic". The list is kept in the user's preferences, not in any pack.
- Opening a folder checks it before switching. The manifest must parse, its `packFormat` must
  not be newer than the app understands, and the files it names must exist. A pack still in setup is
  accepted; today's check wants a non-empty `taxonomy/` and `dictionary/`
  (`fileIO.ts:148-197`) and would refuse one.
- A folder with no manifest is treated as the AI pack through the built-in default, with a
  warning (phase 1). The switcher says that this is what happened.
- **A switch restarts the app onto the new pack.** This reuses the path that exists. It empties
  every cache in the main process and every in-memory store in one step. Switching in place
  would need each cache keyed by topic, which is the work of the shared service (D-124) and is
  not attempted here.
- Before it restarts, the app checks for unsaved work and for running jobs (a debate, a
  summarising batch). If it finds any, it says what and asks. It never stops a running job
  without the person's answer.
- The app remembers the last pack and reopens on it.
- When `AI_TRIAD_DATA_ROOT` is set it overrides everything, so the switcher is disabled and
  says why.
- The hosted app has no switcher, because one deployment serves one topic (D-124).
- A pack also needs to know where its source documents are on this machine. That path is
  local, so it is kept with the pack's entry in the user's preferences.

**Remembered state (TL amendment A4).** Nothing remembered in one topic may show in another.
Every key the app persists is put in one of three classes.

| Class | On a switch | Examples found in the code |
|---|---|---|
| **Session** | Cleared. The restart does it. | The navigation stack (`navigation/navHistory.ts:12`), the active debate (`useDebateStore/store.ts:65-82`), the last My or Community tab per tool (`navigation/lastVariant.ts:14`), and the per-tool rail memory that t/1934 is adding |
| **Topic** | Kept under the topic's id, so it returns when the person comes back and never appears elsewhere | Search history (`hooks/useSearchHistory.ts:6`), the analysis cache (`analysisSlice.ts:24`), precache versions (`usePrecache.ts:10`), collapse state in Conflicts and Situations, custom order in Debate and Op-Ed, the New Debate dialog's topic queue and presets (`NewDebateDialog.tsx:42-44`), synthesis ticks per debate, the pending question draft (`inquiryDraft.ts:10`); in the user-data folder, `inquiry-results/` and `brief-exports/` |
| **User** | Kept as is | Theme, AI backend and model, zoom, panel sizes, dismissed notices, the username, `preferences.json`, the stored API keys |

A4 says "clears". Its purpose is that nothing leaks between topics, and the TL accepted keeping
topic-class state under the topic id in place of deleting it (t/1974#3), with two conditions.

- **A cap.** Topic-class caches are kept for the five most recently used topics, and an older
  topic's cache is dropped. A draft is never dropped that way. Drafts of a topic past the cap
  are listed for the person to keep or discard.
- **Anything a person wrote is topic-class.** A key that holds text the person typed, such as
  a draft question, belongs to one topic and is never shared across topics. It is stored with
  the topic's id and the time it was saved, because the list of kept notes shows the topic,
  the date and the first words (Design, t/1990). The list of known topics keeps a topic's name
  while notes from it exist, even after the topic is removed from the list.

A test enforces the classification. It holds a list of every persisted key with its class, and
it fails when the code writes a key that is not on the list.

## Command surface

One command, or a short sequence, per stage. The PowerShell owner reviewed the names and shapes
(t/1974#5) and this section follows that review. New commands are topic-neutral, so they belong
to the platform module `RosettaStone`; if phase 7 has not landed, they start in `AITriad` under
the same names. They are written once, in files that both modules export, so the later move is
a change to a manifest.

| Stage | Command | New? | Does |
|---|---|---|---|
| any | `New-TopicPack -Path -Name` | New | Creates the pack folder from the template and starts `setup/flow.json` |
| any | `Use-TopicPack -Path` | New | Makes a pack the active one for the session. It writes nothing. |
| any | `Get-TopicStatus` | New | Returns the stage states, the Topic Home measures and the next best action as one object. The app renders this object. It reads only, calls no model, and is fast enough to run each time Home is shown. It builds on the health data and adds the sourced share and the ready-to-debate answer. |
| 1 | `Test-TopicIssue -Issue` | New | Returns the critique and the suggested wordings |
| 1 | `Set-TopicIssue` | New | Records the approved issue, id, domain phrase and scope |
| 2 | `Find-TopicSubtopic`, `Set-TopicSubtopic` | New | Proposes; records the chosen list |
| 3 | `Find-TopicCamp`, `Set-TopicCamp` | New | Proposes camps; validates and writes the manifest |
| 4 | `New-TopicSeed` | New | Writes a seed proposal file and returns its path |
| 4, 6, 8 | `Approve-TaxonomyProposal` | Exists | Applies approved items |
| 5 | `New-CampPersona`, `Test-CampPersona` | New | Drafts a persona; runs the short debate |
| 6 | `Get-TopicCoverage` | New | Returns the grid |
| 6 | `Get-IngestionPriority`, `Import-AITriadDocument`, `Invoke-BatchSummary`, `Invoke-TaxonomyProposal`, `Build-NodeSourceIndex` | Exist | As today, reading camps from the topic context |
| 8 | `Find-DebateTopic` | New | Returns the ranked list |
| 8 | `Invoke-AITDebate`, `Show-DebateHarvest` | Exist | As today |
| 7, 9 | `Test-TopicPack` | New | The pack check. It reads the pack and costs nothing. There is no camp check (D-156). |

Rules for the new commands:

- A command that calls a model supports `-WhatIf`, which reports the calls it would make and
  their estimated cost and makes none. One private helper counts the prompts and prices them
  from `ai-models.json`, so the rule is tested once. Existing commands the flow uses must meet
  the same rule first: `Invoke-TaxonomyProposal -WhatIf` spends today, and
  `Invoke-BatchSummary -WhatIf` is to be checked.
- A `Find-` or `Test-` command writes only its draft into `setup/flow.json`, through one
  writer that replaces the file whole. Only a `Set-`, `New-` or `Approve-` command changes the
  manifest, the taxonomy or the personas.
- A `Set-` command accepts the matching `Find-` command's output on the pipeline. Every
  command takes `-Path` for the pack and defaults to the active one.
- Thresholds (the ready-to-debate rule, the yield rule, the starting document counts) are data
  in the pack with defaults from the template, so the pilot can tune them without a release.
- No command names a camp in a parameter's fixed list. Camp arguments complete from the
  manifest. Seven existing commands hard-code the AI camps today (for example
  `Get-IngestionPriority.ps1:50`, `Import-AITriadDocument.ps1:96`, `Invoke-AITDebate.ps1:78`);
  phase 2 replaces those lists.
- Errors use `New-ActionableError`, and each fallback logs a `WARN`.

**How the app runs them.** The app already starts PowerShell with the module for one feature
(`taxonomy-editor/src/main/ipc/opedHandlers.ts:101`, through a script under `src/main/ps/`). The
flow uses that pattern. The desktop app therefore needs PowerShell 7 on the machine for the
flow, which the first-run check must report. The prompts for the new model steps can live in
the TypeScript library behind its command-line entry, as debates do (`Invoke-AITDebate` calls
`lib/debate/cli.ts`), or in the module's prompt files; that choice is the owners'.

## Cost by stage

Estimates for a pilot of 100 documents and 30 debates, from the HLD's table. All but the first
row were measured on the AI topic.

| Stage | Estimate | Basis |
|---|---|---|
| 1 to 5, setting up | Under $2 | Assumed. The prompts do not exist yet. |
| 6, documents | About $4 to summarise, about $2 to enrich nodes | $0.038 per document, $0.0155 per node |
| 7, camp review | $0 | The person's review of what stage 6 shows; no model call (D-156) |
| 8, debates | $3 to $27 | $0.09 per short debate measured; $0.30 to $0.90 per full debate inferred |

The PI set the pilot's ceiling on 2026-12-11 (D-136): $100 in two parts. The first $30 covers
the setup, the first 30 documents and 5 debates. A measured report then goes to the PI before
the rest is released. Each spend still needs its line on the ledger (t/1050) and the TL's go.
Nothing in this spec spends anything.

## What must be true before this can be built

| Needs | From |
|---|---|
| The manifest and the topic context | Phase 1 (t/1943) |
| Commands and screens that read camps from the context, not from fixed lists | Phase 2 (t/1944) |
| Personas, prompt wording, colours and glyphs read from the pack | Phase 3 (t/1945) |
| Fixture packs to test the flow against | Phase 4 (t/1946) |
| Proposal files written under the data root | t/1978 |
| The template repository for a new pack | Phase 5; creating it in the organisation is the PI's action |

**Conditions carried since draft 7** (recorded on t/1947; they bind the phase 5 build, and none
changes what the flow does):

| Condition | From |
|---|---|
| The pack switcher does not ship until the desktop's reads and saves of taxonomy and persona files go through one resolver that applies the link rules: a read resolves the real path, stays inside the pack and refuses a `.git` segment; a write refuses any link on the path and goes through a temporary file and a rename | Security, t/1947#7 (rules on t/2130#10) |
| Creating a pack refuses a topic id that the shared site would refuse (`api`, `share`, `public` and the like), with the same rule the site uses, so nobody builds a topic under a name it must later change | t/1947#8 (D-158) |

## Asks of other owners

These are questions to settle when the spec is reviewed. None is work to start now.

| Owner | Question |
|---|---|
| Shared Lib | Should the scope, the sub-topic descriptions and the camp profiles be optional manifest fields, or separate pack files as drafted here? Add the optional `origin` field to the node schema, and a home for the per-pack unsourced-mark setting. Where the thresholds live in the pack. A third kind of link in the source index for a document cited on the node (D-147). |
| PowerShell | Answered on t/1974#5 and folded in. Remaining for build time: the five changes to seeding under stage 4, the `-WhatIf` fix, and `Build-NodeSourceIndex` emitting cited documents as the third kind of link, with a rebuild of the index (D-147). |
| Debate Engine | Adapt the topic critique for an issue sentence, or write a new one. The persona draft. The debate-topic ranking. |
| Rosetta Stone (renderer) | Topic Home on the existing Home page. The storage-key classification and its test. |
| ElectronMain | The switcher, the restart, the pack check on open, the recent-packs list. |
| Design | The UX spec and mockups for the flow, Topic Home, the switcher and the unsourced mark. A camp colour palette. |

## With the PI

The direction of the flow is the PI's (product and UX).

| Item | Question | State |
|---|---|---|
| D-142 (t/1991) | The direction of the flow | **Decided 2026-12-11: approved as described.** The person chooses the documents and the tool does not search by itself in the first version. Design proceeds to mockups. |
| D-143 (t/1992) | Whether the AI topic shows the unsourced mark | **Decided 2026-12-11: on in the desktop app.** The hosted site was left for D-148. |
| D-147 (t/2033) | What the mark means | **Decided 2026-12-11: two levels.** A node with no source gets the mark; a node that cites a document with no passage linked is "cited, not yet evidenced". |
| D-148 (t/2001) | The mark on the hosted AI site | **Decided 2026-12-11: yes, when the feature is built**, for nodes with no source, with a page that explains the mark. |
| D-149 (t/1990) | Design's mockups: the look of the flow, Topic Home, the switcher and the mark | **Decided 2026-12-11: accepted as drawn** (`docs/ux/new-topic-flow.md` draft 3, mocks 01 to 14). With it: harvested items start unticked, the words on screen are those of the mockups, and hosted readers see the no-source mark only. |
| D-156 (t/1950) | Whether the flow keeps automatic camp discovery | **Decided 2026-12-11: no.** The person names the camps with the tool's drafts to edit; stage 7 is a review the person does. Phase 9 is parked. |

## Not in this spec

- How anything looks.
- The Azure hosting of stage 9 (phase 6).
- Two to five camps in the flow. It follows phase 8.
- Two packs open at once in one app.
- Sign-up, billing and moderation (D-125).
