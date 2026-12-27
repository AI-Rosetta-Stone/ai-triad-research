# Why the reflection on saf-intentions-161 became specific to one debate, and how to fix it

Comp-Linguist, 2026-12-26. Debate `ce21d0f4` ("Auditing AI Political Ad Enforcement"), code at `origin/main` `3be9d55f6`. Nothing was changed and no AI calls were made.

## Summary

The proposed edit is not a one-off. The reflection step is built to rewrite a node toward whatever the last debate was about, and nothing stops it. The prompt tells each debater to revise its nodes to "better reflect what the debate revealed" and never says that a node is a standing position used across many topics. The only check on an edit asks whether the debate *used* the node, not whether the debate *refuted* any of it. In this debate the node's claims won, yet the edit replaces the node with a rule about political ads.

This node has already been narrowed twice the same way, in July and on December 11. The "current" text with bio and cyber is itself the result of the second narrowing. The fix is to make "the debate applied this node to a topic" produce a new, linked idea and leave the general node alone, and to check each revision for lost scope before it is offered.

## What happened in this debate

Reflections were run three times on this debate (18:49, 20:11 and 21:22 EST). The edit to saf-intentions-161 appears only in the third run.

| Fact | Value |
|---|---|
| Edit | revise, confidence medium, evidence AN-17, AN-15, AN-12 |
| Evidence check | passed: "3 cited claim(s) reference saf-intentions-161" |
| The node in the debate | offered to the Safetyist, cited in 2 turns, 7 claims reference it, 1 attacked |
| How those claims fared | AN-17 ended at strength 1.0 (5 supports, 1 attack); AN-15 at 0.91; AN-12 at 0.90 |
| The debater's stated reason | "I previously framed the burden too broadly ... the attack on AN-17 exposed that weakness." |

So the debater called it a weakness, but the argument network records the opposite: the claims built on this node held. Nothing in the debate concerned biological or cyber dangers, so nothing in it could have shown that part of the node to be wrong. The debate was about political ads, and the node was rewritten to be about political ads.

The same thing happened to the Safetyist's other nodes in that run:

| Node | Current label | Proposed label |
|---|---|---|
| saf-desires-002 | Humans Must Always Hold the Off Switch | Preserving Named Human Shutdown Authority for High-Reach Amplification |
| saf-beliefs-203 | Frontier AI Risks Can Be Irreversible, Making Post-Hoc Governance Insufficient | Irreversible Voter Harm from Unverified High-Reach Ad Amplification |
| saf-intentions-234 | Conditioning High-Stakes Deployment on Pre-Deployment Safety Cases | Using Pilots to Inform Pre-Deployment Safety Cases for High-Reach Amplification |

The reason given for saf-beliefs-203 states the mechanism outright: "I previously relied on a broad frontier-risk claim that this debate did not test ... so I narrowed the belief." Not being tested is treated as a reason to cut.

Across the three runs, 21 of the 28 proposed edits (all camps) add words from this debate's subject (ad, voter, amplification, election, pilot) that the current text does not have. That count uses a hand-picked word list, so read it as rough.

## This node has been narrowed twice before

From the node's own saved history:

| Date | Source | Description opens with |
|---|---|---|
| 2026-05-25 | initial | "...the design and implementation of technical and operational safeguards to ensure human oversight and prevent AI harm. Encompasses: maintaining human authority, pre-deployment safety verification, runtime limitations on AI actions." |
| 2026-07-01 | reflection, debate `cfbe347f` (AI agents and privacy, claude-opus-4) | "...pre-deployment halt authority anchored on a domestically-reachable party who accepts unbounded-reach input before any offshore handoff." |
| 2026-12-11 | reflection, debate `a4a792cd` | the "current" text: demonstrated biological, cyber or loss-of-shutdown dangers, pre-launch stops |
| 2026-12-26 | proposed | high-reach political ad amplification |

Each step replaced the previous debate's subject with the next one's. Two reasons recorded for the earlier steps use the same words as today's: "narrows the pre-launch-check node to what actually survived" and "My original release-duty position was too broad."

Two more facts make this node a bad one to narrow:

- **It is a parent.** It has 8 children, including "Humans Must Always Hold the Off Switch", "No Deployment Without Demonstrated Equity", "Every Soldier's Right to Refuse to Kill" and "Hard Limits on What AI Can Do". The May text covered them. Neither the current nor the proposed text does.
- **Its cross-debate record is strong.** The node's saved record shows 25 engagements and 16 challenges, of which it held 15 and was weakened in none.

The first narrowing came from a debate run on claude-opus-4, so this is not only a small-model problem. Today's debate ran on a local `mistral-5-nano`; I did not confirm which model made the reflection call.

How widespread: in the three AI camps' files (1,080 nodes), reflections have rewritten a description 354 times, on 209 nodes, and created another 155 nodes. 71 nodes have been rewritten two or more times, and 20 of the rewritten nodes are parents. (An earlier version of this document said 332 changes on 202 nodes; that count came from a less complete history field.) How many lost scope is in "Results of the free check" below.

## Why it happens

All five causes were read from the code at `3be9d55f6` (`lib/debate/prompts/reflection.ts`, `lib/debate/reflectionScope.ts`, and the app's `debateReflectionSlice.ts`).

1. **The prompt asks for it.** The task is "propose SPECIFIC EDITS to your own taxonomy nodes". REVISE means "update an existing node's label or description to better reflect what the debate revealed". The debater is asked which nodes were "too vague, too broad, or simply wrong". The prompt never says that a node is a general position that must still serve other debates, and never separates "the debate showed this is wrong" from "the debate used this on one topic".

2. **The debater cannot see what the node is for.** Each node is shown with its id, category, label, description and this debate's record. Its children, its record across earlier debates and its earlier wording are not shown. The debater could not know it was rewriting the parent of eight other ideas.

3. **The evidence check tests use, not outcome.** An edit passes if any cited claim references the node. Claims take their node references from the whole turn (AN-11 to AN-14 carry identical lists, as do AN-15 to AN-17), so one citation in a turn makes every claim in it count. Whether those claims were defeated is not checked. Here they won.

4. **The most useful nodes are the most exposed.** Nodes are ranked by engagement and the prompt says to "review them first". A general node that gets cited in many debates is put at the front of the queue in every one of them.

5. **Nothing compares the new text with the old.** The format check looks only at the three-line shape. No check notices that every item under "Encompasses" was replaced, or that the new text names the debate's subject. The format rule "ONE distinguishing concept" also pushes toward replacing a concept instead of adding a limit to it.

The result is a ratchet: each debate can narrow, nothing widens, and a person reviewing the edit sees only the current and proposed text, without the node's children or history.

## Proposal

Two parts, both needed. The prompt change reduces how often this is proposed. The checks catch what still gets through, which matters most with small local models.

### Part 1: change what the reflection is asked to do (prompt)

- **Say what a node is.** "Each node is a standing position used in many debates on different subjects. This debate tested it on one subject."
- **Make the debater sort what the debate showed, per node, before proposing anything:**
  - *Refuted or limited in general* (a claim built on the node was attacked and lost, or the debater conceded it): REVISE or QUALIFY. The new text must stay free of this debate's subject.
  - *Applied to this subject* (the debate worked out what the node means for political ads): leave the node alone. Use `propose_new` for the specific position, linked to the node it applies.
  - *Not tested*: no edit. "The debate did not test this part" is never a reason to remove it.
- **Scope rule.** A revision keeps every "Encompasses" item unless a cited claim defeated that item. Each removed item is listed with the claim that defeated it, in a new field.
- **Show the node's role.** For each node add its children's labels and its record across debates ("held in 15 of 16 challenges"), so the debater sees what depends on it.

### Part 2: check each proposed revision before it is offered (code)

Each check flags the edit the way the evidence check does today. A flagged edit is shown with the reason and is not applied in bulk.

| Check | Flags when | On saf-intentions-161 |
|---|---|---|
| Subject words | the new label or description uses words from the debate's topic that the current text lacks | flagged: "political ad", "amplification" |
| Lost scope | most current "Encompasses" items have no counterpart in the new text | flagged: at most 1 of 4 kept ("rollback drills" for "intervention drills") |
| Outcome (drop: see the results below) | the edit narrows the node but no cited claim was attacked and weakened | flagged: all three cited claims ended at 0.90 or higher |
| Parent | the node has children and the new text no longer covers them | flagged: 8 children |

For a flagged edit the review panel offers one extra action: **add this as a new idea under the node instead**, which keeps the debate's finding without losing the general node.

The thresholds for "most" and "covers" are not yet known. The free check below tried them on the 354 saved reflection changes. It changes this part: three checks are worth building, and the outcome check is not.

### Part 3: look at past damage (separate decision)

The saved history keeps every earlier wording, so past narrowing can be listed and, where wanted, undone. The list of nodes that may have lost scope, parents first, is in `lost-scope.md` (120 candidates, 16 of them parents). Restoring any node is a change to the research data and a decision for the PI.

### What I recommend for this node now

Reject the proposed edit. If the political-ad position is worth keeping, add it as a new Intention under this node. Separately, consider whether this parent should go back toward its May wording, since its current text no longer covers most of its children.

## How to tell the fix worked

- **Free, first:** replay the Part 2 checks on this debate's 28 proposed edits and on the 354 saved changes. Read a sample of flagged and unflagged edits by hand to see how often each check is right. Done: see the next section.
- **Needs a spend approval:** re-run reflections with the new prompt on about 10 saved debates and compare with the old prompt: how many revisions add subject words, how many drop "Encompasses" items, and how many real corrections are still proposed. A fix that stops all edits has failed too.

## Results of the free check (added 2026-12-26, t/3542#2)

Nothing was changed and no AI calls were made. Scripts and data are in `research/comp-linguist/analyses/t3542/`.

**What was run.** The four checks ran over the 354 saved reflection rewrites and this debate's 28 proposed edits. I then read 72 past rewrites by hand (a mix of flagged and unflagged, with the flags hidden) and judged each one before seeing its flags. For each rewrite I recorded four separate judgements: it names the debate's subject (27 of 72), it lost scope (25; the check could run on 24), it covers its children worse (13 of the 30 with children), and, overall, it is harmful (25). Each check is scored against the judgement that matches it, named in the table; the "harmful" figures are given beside it where they differ.

| Check | Flagged, past rewrites | Flagged, this debate | Scored against the judgement | When it flags, how often right | Of the real cases in the sample, how many it flagged | The same two against "harmful" |
|---|---|---|---|---|---|---|
| Lost scope | 135 of 352 | 22 of 28 | scope lost | 24 of 39 | 24 of 24 | 23 of 39, 23 of 23 |
| Subject words (from the topic text) | 39 of 339 | 12 of 28 | names the subject | 7 of 7 | 7 of 27 | 5 of 7, 5 of 25 |
| Parent | 10 of 31 | 1 of 3 | children covered worse | 7 of 10 | 7 of 13 | the same |
| Outcome | 236 of 305 | 24 of 28 | harmful | 17 of 54 | 17 of 25 | |
| Any of the first three | | 23 of 28 | harmful | 24 of 43 | 24 of 25 | |

The sample deliberately over-represents flagged rewrites, so the "how many it flagged" figures are higher than it would be across all rewrites.

**What it shows.**

- **Lost scope is the useful check.** It flagged every rewrite I judged to have lost scope that it could run on (24 of 24), and every harmful rewrite it could run on (23 of 23). It cannot run where the old text has no "Encompasses" line; that left out one rewrite that lost scope and two of the 25 harmful ones (the grouping nodes described below). About 6 in 10 of its flags were real on either judgement. Its false alarms were mostly rewordings that kept the meaning. A stricter setting (fewer than half the items kept *and* the whole text clearly different) gave 21 of 31 right and found 21 of 25, but I tried that on the same sample, so it will look better here than on new data.
- **Subject words taken from the topic text are reliable but miss most cases.** For 72 of the 339 rewrites the saved topic is only a link, so there are no words to take. In others the debate's real subject shows up in the discussion, not in the topic line. The words should come from the whole debate (words common in this debate and rare in the taxonomy), not from the topic line alone.
- **The parent check is weak as built.** It compares the text with the children's labels and misses about half the real cases. Use the lost-scope check on parents and show the children to the reviewer instead.
- **The outcome check should be dropped as a flag.** It flags three in four rewrites and is right about one time in three, no better than chance in this sample. The cause is the shared reference lists: 537 of 557 cited claims (96%) carry the same node list as another claim in the same turn, so "this claim is about this node" cannot be told from "this turn mentioned this node". It would only become useful if claims recorded their own references.
- **One kind of loss no check saw.** Two grouping nodes ("thematic pillars", with 8 and 11 children) were rewritten as a single position. They have no "Encompasses" line, so there was nothing to compare. A plain rule covers it: flag any rewrite of a node that has children and no such line.

**Subject words taken from the whole debate (added later the same day, t/3542#4).** A word counts as a subject word when it occurs 5 or more times in the debate's statements and in at most 1% of the other taxonomy nodes; a rewrite is flagged when it gains 2 or more. I fixed that setting before scoring it.

All three rows are scored against "names the subject" (27 cases).

| Version | Flagged, past rewrites | Flagged, this debate | Right when it flags | Found of real cases | The same two against "harmful" |
|---|---|---|---|---|---|
| Topic text only | 39 of 339 | 12 of 28 | 7 of 7 | 7 of 27 | 5 of 7, 5 of 25 |
| Whole debate | 226 of 339 | 21 of 28 | 25 of 50 | 25 of 27 | 23 of 50, 23 of 25 |
| Whole debate, 20 most typical words only (tried after scoring) | | | 14 of 21 | 14 of 27 | 14 of 21, 14 of 25 |

The whole-debate version finds nearly every real case but flags two rewrites in three and is right half the time. Most rewrites borrow some of the debate's vocabulary without becoming about its subject, and word counts cannot tell the two apart. On saf-intentions-161 it flagged "high-reach", "takedown" and "rollback", not "political ad". So neither version works as a warning on its own. Two uses hold up in this sample: requiring both lost scope and whole-debate words gives 22 of 33 right and finds 22 of 23 against "harmful" (lost scope alone: 23 of 39, 23 of 23), a small gain; and the gained words can be shown to the reviewer as "words this rewrite took from the debate" beside a lost-scope warning. I recommend the second: lost scope decides the warning, the words explain it.

**Past damage.** `lost-scope.md` lists 120 of the 209 rewritten nodes as candidates, 16 of the 20 rewritten parents first. Going by the sample, about 6 in 10 are real. Nothing has been restored.

**Limits.** All the thresholds are my own starting values, not measured ones. One reader, who designed the checks, did the judging. The 28 proposed edits were counted, not judged by hand.

## Not checked

- Which model made the reflection call in this debate.
- The hand reading was done by one reader, who also designed the checks. A second reader has not repeated it.
- The debate `a4a792cd` behind the December 11 change is not in the debates folder, so I read only the reason saved on the node.
- A side finding, not pursued: this node's id says "intentions" but its category is Desires, and the proposed text switches it back to "An Intention".

## Who would build it

The prompt is Debate Engine's file. The checks and the review panel are in the app's debate store (Rosetta Stone, DebateWorkspace). I review the wording and set the thresholds. Nothing is ticketed for building yet.
