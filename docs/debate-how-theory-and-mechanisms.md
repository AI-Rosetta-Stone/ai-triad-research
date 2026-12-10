# Theory and Mechanisms

This page explains how a debate in this tool works and why it is built that way, then walks through every item in the Debate Diagnostics list: what it shows, which question it answers, and how to read it. Part 1 is the story. Part 2 is the reference, one short section per item.

Links on this page are repo-relative paths (from the repository root).

## Part 1: how and why our debates work

### The problem a debate has to solve

AI policy is not one argument with two sides. It is a landscape of worldviews, here grouped into three camps (accelerationist, safetyist, skeptic), and each camp carries its own picture of how AI develops, what matters, and what to do about it. The useful question is not "what does each camp claim?" It is "what specific question, if answered, would move a camp's position?" A literature review gives citations without structure. A chat summary flattens the disagreement into "there are many views." Neither names the question. ([docs/rosetta-stone-theory-of-success.md](docs/rosetta-stone-theory-of-success.md), section 1)

### Why not one model playing three parts

The obvious shortcut is to ask one model to argue all three sides. It produces something that looks like a debate, and it has three weaknesses that a better prompt does not remove. The three characters quietly settle contested terms the same way, so the real conceptual conflict never surfaces. Models trained to be agreeable drift toward "balanced governance is important" within a few rounds. And nothing builds up, because a second run gives a different debate with no record of what was conceded. ([docs/why-not-just-prompt-a-debate.md](docs/why-not-just-prompt-a-debate.md))

The project's answer is architectural. Each of the three agents is grounded in its own slice of the taxonomy, a library of argument nodes written as Beliefs, Desires and Intentions (BDI). The disagreement between agents comes from different context, not from different costumes. ([docs/rosetta-stone-theory-of-success.md](docs/rosetta-stone-theory-of-success.md), section 2.1)

### The rule that organises everything: models write, deterministic code checks

Every model output goes through deterministic checks before it enters the debate record, and every outcome can be explained by walking a graph without asking a model again. ([docs/theory-of-success.md](docs/theory-of-success.md), section 3.1) That rule shows up in each stage of a debate:

1. **Setup.** The topic can be clarified with a few multiple-choice questions, and for a document debate the source is analysed into claims first. The engine also extracts a *topic scope*: what the topic is about, what is out of bounds, and what phrases signal drift. The theory is that if drift is checked continuously, it is caught early instead of diagnosed after the debate. ([docs/topic-scope-theory-of-success.md](docs/topic-scope-theory-of-success.md))
2. **Each turn is a four-stage pipeline.** Brief, plan, draft, cite, run at different temperatures (precise, moderate, creative, precise) because each stage needs a different quality. A draft then passes validation, and a failing draft is regenerated with repair hints. ([docs/debate-turn-validation.md](docs/debate-turn-validation.md), [docs/debate-engine-design.md](docs/debate-engine-design.md))
3. **Claims become a typed argument network.** Each claim is a node classified as Belief, Desire or Intention. Each relation is an edge, either support or an attack that rebuts, undercuts or undermines. Strength is then computed from the graph with quantitative bipolar argumentation (QBAF), so a claim attacked by a strong, unanswered argument gets weaker because the arithmetic says so, not because a model felt it should. ([docs/reading-the-argument-network.md](docs/reading-the-argument-network.md))
4. **Commitments are kept outside the prose.** A ledger records what each agent asserted, conceded or challenged, so a concession from round two is still there in round eight and cannot be quietly walked back. Per-claim drift detection and doctrinal boundaries sit in the validation layer, which is how the system resists false consensus without relying on a prompt that asks for disagreement. ([docs/why-not-just-prompt-a-debate.md](docs/why-not-just-prompt-a-debate.md))
5. **A moderator keeps the debate honest.** It picks the next speaker and can propose interventions such as pinning an unanswered claim or challenging a repetition loop. It only advises. A deterministic engine validates every intervention against budget, cooldown and fairness rules. Convergence signals computed from the graph tell it, and you, whether positions are moving or merely being restated. ([docs/theory-of-success.md](docs/theory-of-success.md), sections 3.3 and 3.4)
6. **Adaptive staging decides when to change phase.** Instead of a fixed number of rounds, the engine watches saturation, convergence, confidence and topic-coherence signals and chooses to stay, advance, regress or force a transition. ([docs/adaptive-staging-signals.md](docs/adaptive-staging-signals.md))
7. **Guardrails keep claims on topic.** Each taxonomy node has a description of what it covers and one of what it excludes, and both are embedded. A candidate that sits closer to the exclusion than to the core is rejected or demoted. ([research/comp-linguist/docs/exclusion-embeddings-theory-of-success.md](research/comp-linguist/docs/exclusion-embeddings-theory-of-success.md), [docs/scope-enforcement.md](docs/scope-enforcement.md))
8. **A neutral evaluator reads the debate with the speaker labels removed.** Where its reading differs from the persona-grounded synthesis, the difference is shown, not smoothed over. ([docs/theory-of-success.md](docs/theory-of-success.md), phases 3 and 5)

### What the debate is for

The debate is not the product; the taxonomy is. After synthesis, each camp reviews the debate and proposes edits to its own nodes (revise, qualify, deprecate, or add), each tied to the turns that justify it. ([docs/debate-reflections.md](docs/debate-reflections.md)) Concessions are weighted and accumulated across debates, and a concession that crosses a threshold becomes a candidate for a taxonomy change. Gap analysis shows which taxonomy nodes the debate never touched. The cycle runs debate, reflect, update the taxonomy, debate again. ([docs/theory-of-success.md](docs/theory-of-success.md), section 6)

The vocabulary the debate draws on (cruxes, conflicts, situations, entities, organizations and the controlled term list) is described in the Computational Linguist's theory-of-success pages: [cruxes](research/comp-linguist/docs/theory-of-success/theory-of-success-cruxes.md), [conflicts](research/comp-linguist/docs/theory-of-success/theory-of-success-conflicts.md), [situations](research/comp-linguist/docs/theory-of-success/theory-of-success-situations.md), [entities](research/comp-linguist/docs/theory-of-success/theory-of-success-entities.md), [organizations](research/comp-linguist/docs/theory-of-success/theory-of-success-organizations.md) and [vocabulary](research/comp-linguist/docs/theory-of-success/theory-of-success-vocabulary.md). Situation nodes carry the project's namesake idea. A contested concept holds three readings at once, one per camp, and the debate shows where they conflict instead of choosing a winner. Policy items (concrete proposals such as "require annual third-party safety audits for hiring AI") are covered in [docs/policy-theory-of-success.md](docs/policy-theory-of-success.md).

### What success looks like

A debate succeeds if it surfaces the few questions the camps really diverge on (crux discovery), traces its claims to taxonomy nodes or flags them as new (grounding), shows at least one real concession, narrowing or conditional (position movement), engages most of the relevant taxonomy (coverage), and can be reconstructed from its own trace without another model call (explainability). A debate that reaches only some of these is still useful as a diagnostic of where the system or the taxonomy is weak. The measurable targets are in [docs/theory-of-success.md](docs/theory-of-success.md), section 5.

### Known limits

The theory docs are plain about where this is not yet solid. Signal weights and the temperature gradient were chosen by judgment, not tuned on labelled debates. Language models score Desires and Intentions reliably but have not scored Beliefs reliably, which is why precise empirical Beliefs are routed to fact-checking. The neutral evaluator reduces style bias but does not remove it. See [docs/theory-of-success.md](docs/theory-of-success.md), section 4, for the full list and which items have since been resolved.

For the complete architecture, phase by phase, see [docs/debate-system-overview.md](docs/debate-system-overview.md) and [docs/subsystem-debate-engine.md](docs/subsystem-debate-engine.md).

## Part 2: reading each Diagnostics item

The Diagnostics window groups its views into DEBATE, EVIDENCE and ENGINE. Each item below says what it shows, the question it answers, and how to read it. Some items appear only when the debate has the data for them (for example Steelmans, Lineage and Adaptive). The longer walkthrough is [docs/debate-diagnostics-field-guide.md](docs/debate-diagnostics-field-guide.md).

### The DEBATE group

<a id="topic-scope"></a>
#### Topic Scope

**Shows:** the scope the engine extracted for this topic before anyone spoke: the core proposition, the disciplines it draws on, the key tensions, what is off scope, and the phrases that signal drift.
**Answers:** "What did the engine think this debate was about, and what did it treat as out of bounds?"
**Read it:** first, whenever a claim is flagged off scope or a debate seems to wander. A scope that is thin (few off-scope topics or drift phrases) means enforcement is weak. A scope that lists the debate's own subject as off scope is worse than none. See [docs/topic-scope-theory-of-success.md](docs/topic-scope-theory-of-success.md).

<a id="argument-network"></a>
#### Arg Net

**Shows:** the argument network: every claim as a node (with its Belief, Desire or Intention type and its speaker) and every support or attack as an edge, with the moderator's speaker choices between groups of claims.
**Answers:** "What was argued, by whom, and what attacked or supported what?" This differs from the transcript, which records what was said.
**Read it:** follow red attack edges to see where a camp is under pressure and green support edges to see what holds a claim up. Use the filters to isolate claims with no taxonomy anchor or genuinely new arguments. See [docs/reading-the-argument-network.md](docs/reading-the-argument-network.md).

<a id="arg-strength"></a>
#### Arg Strength

**Shows:** the same network reorganised by camp and sorted by computed strength, with a filter for how many attacks each claim has absorbed and a tier for how tested it is (untested, cited, contested).
**Answers:** "Which claims survived scrutiny, and which are strong only because nobody challenged them?"
**Read it:** compare a claim's base strength with its computed strength. A large drop means attacks landed. A high score with no incoming attacks is untested, not proven.

<a id="commitments"></a>
#### Commitments

**Shows:** the ledger of what each agent asserted, conceded or challenged.
**Answers:** "What has each side actually committed to, and has anyone walked something back?"
**Read it:** treat a concession here as binding for the rest of the debate. If a later turn contradicts it, the moderator and the drift checks are supposed to catch it, so a miss is worth investigating.

<a id="steelmans"></a>
#### Steelmans

**Shows:** each debater's strongest restatement of an opponent's position, with a verdict from a language-inference check on whether it matches what that camp actually said (matches, misrepresents, or not checked).
**Answers:** "Did a debater represent the other side fairly before criticising it?"
**Read it:** a "misrepresents" verdict means the critique that followed was aimed at a weaker version than the opponent holds. This item appears only when the debate produced steelman claims.

<a id="transcript"></a>
#### Transcript

**Shows:** every turn in order, with speaker, text and metadata. Statement ids (S1, S2, and so on) used elsewhere map to positions in this list.
**Answers:** "What was actually said, and in what order?"
**Read it:** as the plain record. Click a turn to open its per-turn tabs (brief, plan, draft, claims, and the rest) and see how the engine produced it.

<a id="convergence"></a>
#### Convergence

**Shows:** per-turn signals computed from the graph: the balance of collaborative and confrontational moves, how many strong attacks drew a concession, how much a speaker repeats their own earlier turns, how many new claims engage earlier ones, drift from the opening position, and use of the "identify the crux" move.
**Answers:** "Are the debaters engaging each other and moving, or just restating?"
**Read it:** high agreement without resolved cruxes suggests restating, not engaging. High recycling (above about half) means a speaker is repeating, not developing. Convergence is a measured property of the graph, not a model's opinion. See [docs/theory-of-success.md](docs/theory-of-success.md), section 3.4.

<a id="gaps"></a>
#### Gaps

**Shows:** a post-debate coverage analysis: which taxonomy nodes were in scope but never used, claims that map to no node, gaps across camps, and the results of any gap injections.
**Answers:** "What did the debate leave untouched?"
**Read it:** a long unused list means the debate was narrower than its configured scope. Unmapped arguments are candidates for new taxonomy nodes.

<a id="pov-progression"></a>
#### Perspective Progression

**Shows:** a timeline of how each camp's taxonomy context and citations changed as the debate advanced, with the claims being answered shown alongside.
**Answers:** "What was each camp drawing on at each point, and how did that shift?"
**Read it:** use the scrubber to step through turns and watch the change ribbon for the turns where a camp's context moved.

<a id="reflections"></a>
#### Post-Debate Reflections

**Shows:** the taxonomy edits each camp proposed after synthesis (revise, qualify, deprecate, add), each with a confidence level and the turns it cites.
**Answers:** "What should change in the taxonomy because of this debate?"
**Read it:** check that each proposal cites real turns. Camps run in order and see earlier camps' proposals, so duplicates are avoided on purpose. See [docs/debate-reflections.md](docs/debate-reflections.md).

### The EVIDENCE group

<a id="extraction"></a>
#### Extraction

**Shows:** the claim-extraction timeline: for each turn, what was extracted, what was rejected and why, how the argument network grew, and an alert when growth plateaus.
**Answers:** "Is the engine still turning turns into new claims, and if not, why?"
**Read it:** a plateau flag means turns stopped adding claims to the network. Look at the rejection reasons for the turns around it to see what the extraction step was discarding.

<a id="grounding"></a>
#### Grounding

**Shows:** which taxonomy nodes were referenced and why, with a testing level per node, plus how well the lineage boost worked and the exclusion-test results.
**Answers:** "How well are the debate's claims anchored in the taxonomy?"
**Read it:** low grounding means more speculation and less evidence. A node referenced by many claims but never attacked is cited, not tested.

<a id="lineage"></a>
#### Lineage

**Shows:** the intellectual traditions found among the taxonomy nodes the topic activates, as percentages, and how many nodes the lineage boost raised or promoted.
**Answers:** "Which schools of thought are shaping which nodes the debaters see?"
**Read it:** the traditions shown are the ones that receive relevance boosts when taxonomy nodes are chosen for injection, so a frame dominated by one tradition tilts which nodes the debaters see. This item appears only when the topic critique produced a lineage frame.

### The ENGINE group

<a id="utility"></a>
#### Agent Utility

**Shows:** per-agent utility across turns, as a composite of three parts: position strength (how strong the agent's undefeated claims are), attack effectiveness (how many opposing claims its attacks weakened), and crux engagement (how many identified cruxes it addressed).
**Answers:** "Who is gaining or losing ground, and on what dimension?" It also drives the lookahead gate, which rejects a draft that would not raise composite utility.
**Read it:** a flat or falling attack effectiveness with rising repetition means an agent is reinforcing itself without landing on opponents. A turn marked low utility means every regeneration failed the gate and the best available draft was committed anyway.

<a id="exclusion-overview"></a>
#### Exclusion Guard

**Shows:** the results of the exclusion guard across the debate: claims checked at extraction, draft scope checks, taxonomy nodes demoted at injection, and situation nodes filtered.
**Answers:** "What did the guardrails reject or demote, and were they right to?"
**Read it:** each flagged item carries two similarity scores, one to the node's core meaning and one to its exclusion. High exclusion similarity means the text sits in territory the node disclaims. If good claims are being demoted, the scope is too aggressive. See [docs/scope-enforcement.md](docs/scope-enforcement.md).

<a id="emotional-register"></a>
#### Emotional Register

**Shows:** a per-speaker profile of five rhetorical registers (urgency, fear, hope, outrage, empathy) computed from word lists, with a measure of intensity and how well it fits the current phase.
**Answers:** "Is the tone suitable for this stage, and is a speaker stuck on one register?"
**Read it:** a register that never changes across many turns suggests rhetorical repetition. This is a lexical measure, so it flags wording, not intent.

<a id="adaptive"></a>
#### Adaptive

**Shows:** how the debate moved through phases and why: the phase timeline with each exit reason, the per-round signal telemetry, argument-network size and garbage-collection events, and any vetoed or forced transitions.
**Answers:** "Why did the phase change when it did, or why did it not?"
**Read it:** find the transition row and read its exit reason, then check which signal crossed its threshold in that round. A forced transition means a rule overrode the normal flow. The signal glossary is [docs/adaptive-staging-signals.md](docs/adaptive-staging-signals.md). This item appears only for debates run with adaptive staging.

<a id="prompt-diff"></a>
#### Prompt Diff

**Shows:** side-by-side panes that compare the model prompts recorded for the turns, stages and retries of this debate, with search and word-wrap controls.
**Answers:** "What changed in what the model was told between two points in the debate?"
**Read it:** use it when two turns behave differently and you want to know whether the input changed, for example because context accumulated. It is a developer view.

<a id="fr-context"></a>
#### Flight Recorder

**Shows:** a snapshot of the application state at the moment you look: the build and operating system, the component versions, the windows, the loaded debate and taxonomy, the AI settings, and performance figures, with a button to write a dump now.
**Answers:** "What was the app doing, and in what environment, when this debate ran?"
**Read it:** when a debate event looks like a system problem (an error, a slow call, a model fallback), compare against this snapshot, and take a dump if you need to hand the state to someone. It is a developer view.
