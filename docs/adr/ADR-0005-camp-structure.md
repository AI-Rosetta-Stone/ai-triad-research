# ADR-0005: Camp structure per topic, and how camps are identified

**Status:** Accepted (TL review t/1940#3, 2026-12-11); section 5 amended 2026-12-11 (D-156) · **Date:** 2026-12-11
**Deciders:** PI (D-126, t/1931#8; also D-133 and D-137)
**Context ticket:** t/1931 · **Design:** `docs/design/HLD-platform-topic-separation.md`

## Context

The code and the data assume exactly three camps, named for the AI topic.

- The camp list is a fixed set in about 28 files (`lib/debate/types/synthesis.ts:243`,
  `lib/debate/nodeIdUtils.ts:13`, `lib/electron-shared/povMeta.ts:13` and others). The debater
  type is a literal union (`lib/debate/types/phase.ts:6`).
- The schemas name the camps. Node ids must match `^(acc|saf|skp)-(desires|beliefs|intentions)-\d{3}$`
  (`taxonomy/schemas/pov-taxonomy.schema.json:70`), and every situation must carry an
  `accelerationist`, a `safetyist` and a `skeptic` interpretation
  (`taxonomy/schemas/situations-taxonomy.schema.json:112`).
- About 38 code files hold objects keyed by all three camps, and debates seat three debaters.
- Policy actions (`pol-*`, 1,631 of them) are assumed to exist.

The PI's decision, in the PI's words:

> Two to five camps declared by the topic; Beliefs/Desires/Intentions and situations stay fixed;
> policy actions optional. One of the tasks the tool needs to do is to help distinguish and
> identify the camps. I expect that after some number of documents we ingest, we should be able
> to do some semantic cluster analysis to look for camps. A good generalization is that there is
> generally an overall issue and then there is the camp that is for it, the camp that is against
> it and the skeptical camp which sees both sides but also is able to reframe the discussion to
> see the issues /conversations that are missed by just a pro/con discussion.

Sections 1 to 3 below restate that decision as a contract. Sections 4 to 6 are my design for
carrying it out, and they are what the TL is asked to review.

## Decision

### 1. A topic declares two to five camps in its manifest

Each camp has an id, a label, a description, a colour, a persona (soul document) and a role (see
section 4). The camp id is the prefix of that camp's node ids. It is unique within the topic and
does not change once a node uses it. The platform holds no camp names. It validates ids,
interpretations and debate seats against the manifest.

### 2. Beliefs, Desires, Intentions and the situations layer are fixed

Every topic uses the same three node categories and the same situations layer. A situation
carries one interpretation for each camp the topic declares. These are the platform's theory, and
the diagnostics and calibration depend on them, so a topic cannot change them.

### 3. Policy actions are optional

A topic says in its manifest whether it has a policy-action registry. Where it has none, the
commands, prompts and screens that use policy actions are hidden or skipped. They do not fail.

### 4. Each topic states its overall issue, and each camp has a role toward it

The PI's generalisation becomes the default shape of a topic. A topic names one overall issue.
Each camp then takes one of these roles.

| Role | Meaning |
|---|---|
| `for` | Supports the overall issue |
| `against` | Opposes it |
| `skeptic` | Sees both sides, and reframes the discussion to raise what a for-and-against exchange misses |
| `other` | A camp that fits none of the three |

A new topic starts from the three-role template. The role is a default and a guide. It is not a
constraint, because the PI called it a generalisation, so a topic may have two camps, or two
camps with the same role. The role does carry meaning for the engine. The skeptic's duty to
reframe is something prompts can ask for by role, where today they ask for it by the AI camp's
name.

For the AI topic, accelerationist is `for`, safetyist is `against` and skeptic is `skeptic`,
toward the overall issue "The rapid development and deployment of advanced AI". The wording
frames the research, so I put it to the PI, who confirmed it (D-137).

### 5. Identifying camps is a job the platform does, at two moments

**Amended 2026-12-11 (PI decision D-156, t/1950).** The second moment below is not built. The
platform proposes camps when a topic is created, and the person edits and accepts them. After
documents have been ingested, the person reviews the camps with what the tool already measures
(documents and nodes per camp and sub-topic, and the concepts that fit no node); the tool
suggests no change. The research track (HLD phase 9) is parked, and only a new decision of the
PI reopens it. The text below is kept as the reasoning at the time; the record of the study that
was run is on t/1980.

**When a topic is created, before any documents.** From the overall issue and the key sub-topics,
the tool proposes camps on the three-role template, with a label, a description and a draft
persona for each. The person creating the topic edits and accepts them.

**After documents have been ingested.** The tool analyses what the documents say and reports
whether the declared camps fit. It can suggest that a camp be split, that two be merged, that a
new one be added, or that the camps stand. Each suggestion comes with its evidence. A person
decides. The tool never changes the camps by itself.

One technical caution shapes the design of that analysis. Sentence embeddings place texts close
together when they share a subject. A claim for a carbon tax and a claim against it sit close to
each other, so clustering by embedding similarity alone tends to find sub-topics, and camps cut
across sub-topics. The clustering helper we have (`scripts/AITriad/Private/Get-EmbeddingClusters.ps1`)
is used for that purpose, thematic grouping and coverage gaps. Finding camps needs signals
about who agrees with whom. We already produce several.

- Extracted claims and the contradictions detected between them (`claims/`, `conflicts/`).
- Support and attack edges between nodes (`edges.json`).
- Per-organisation alignment with camps (`Invoke-OrgDerivedCampScores`).
- Concepts that fit no existing node (the unmapped-concept records), which may point to a camp
  that is missing.

The approach I propose is to group documents or authors by their pattern of agreement and
disagreement across claims, and to treat stable groups as candidate camps. The method is worked
out in the research track of the HLD (phase 9), with Comp Linguist. That track starts with a
check that costs little, which is to run the method blind on the AI corpus, where
the camps are known, and see whether it recovers them and after how many documents. That gives
the PI's "some number of documents" a measurement for this corpus. Any conclusion drawn from it
is a research claim, so it goes to the PI through the TL.

Comp Linguist's study design (t/1976) corrects two things in this section, and I accept both.

- **The AI corpus is a weak test of the caution above.** The three AI camps are partly defined by
  subject (labour, bias and power for the skeptic; growth and deployment for the
  accelerationist; catastrophic risk and oversight for the safetyist). Embedding clustering may
  therefore recover them because they talk about different things. A good score on the AI corpus
  would not show that a method works on a topic whose camps argue over the same subjects. The
  study controls for this by scoring within one sub-topic at a time and on a held-out sub-topic.
- **Most of the signals listed above already encode the camps.** Node ids carry the camp prefix,
  and the edges and the organisation alignment were produced by a model that knew the camps. A
  method that reads them is not blind. The study gives the method text and freshly computed
  claim-level signals only, and uses the camp-bearing fields to build the labels.

A result on one topic, with camps the platform itself defined, cannot support a claim about
other topics. That needs a second topic whose camps are known independently.

### 6. Camps can change after a topic has nodes

Because the analysis in section 5 can suggest a change, the camp set carries a version in the
manifest.

- **Adding a camp** is additive. Existing ids stand. Every situation needs an interpretation for
  the new camp, so the platform must tolerate a missing interpretation while that is filled in.
- **Splitting or merging camps** moves nodes between id prefixes. That is a data migration, done
  with the existing supersession and lineage records and the data-mutation playbook. It is not an
  edit to the manifest alone.

## Consequences

- **This is the largest engineering item in the separation.** It touches the schemas, the 28 camp
  definitions, the objects keyed by three camps, debate seating and turn order, scoring and
  convergence measures, and every screen laid out in three columns.
- **I recommend two steps, for the TL to sequence.** Step one makes the camps come from the
  manifest while the count is still three. Step two lifts the count to the range two to five. A
  pilot topic on the three-role template needs only step one.
- **The AI topic is protected by a parity test.** After step one, every prompt rendered for the
  AI topic from its manifest must equal the prompt the code produces today, character for
  character. If the test passes, debate behaviour for the AI topic has not changed, and no debate
  quality re-check is needed until step two changes seating.
- **Debates grow with the number of camps.** Five debaters mean more turns and more model calls
  per debate. The cost per camp count is measured before step two is ticketed.
- **Calibration is per topic.** Thresholds tuned on the AI topic, such as the 0.55 clustering
  similarity, are not assumed to hold for another topic.

## Related decisions

The pilot topic is energy policy, run by the PI, with religion used as a paper check of the
design (D-133, t/1931#14). I expect energy policy to fit the three-role template, so the pilot
needs step one only. That expectation is tested when the tool proposes camps for the pilot. The
paper check against religion is done in the HLD before step two is ticketed.

Two more decisions were made the same day. The AI topic's ids and data file names are frozen
(D-127), so its camp ids stay `acc`, `saf` and `skp`, and section 6 does not apply to them
without a new decision by the PI. Topics are separate (D-130), so a camp id needs to be unique
only within its topic.

## Alternatives rejected

- **Always three camps.** The smallest change, and it keeps the debate engine as validated. It
  forces every topic into three camps, which is a poor fit for some topics.
- **Fully configurable structure, including the node categories.** It gives up the BDI theory the
  diagnostics and calibration rest on, and its scope has no clear edge.
