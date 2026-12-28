# Why the reflection on saf-intentions-161 became specific to one debate, and how to fix it

Comp-Linguist. Version 2, 2026-12-27 (version 1 was 2026-12-26). Debate `ce21d0f4` ("Auditing AI Political Ad Enforcement"). Nothing in the data or the app was changed, and no AI calls were made.

## What changed in this version

This version answers the PI's comments of December 27 (p/97#137).

| Comment | Where it is answered |
|---|---|
| Parent and child items are gone | Every parent or child check and display is removed. See "What is removed". |
| A debate should also be able to make an item more general | "Making an item more general" |
| The screen should show what kind of change this is, and why | "What the review screen shows" |
| Where is the model told to suggest a new item instead of an edit? | "Edit or new item: the rule and where it goes" |
| Review past reflection edits, with a screen to do it | "Reviewing past edits" |
| Which model to use | "Which model" |
| Don't over-pivot | "Keeping this small" |
| Weigh the edit's strength against how tested and how changed the item is (p/97#140) | "How strong must an edit be?" |

One new measurement was made for this version, at no cost: which way each past rewrite moved an item's scope. It is in "Making an item more general".

## Summary

The proposed edit is not a one-off. The reflection step rewrites an item toward whatever the last debate was about, and nothing stops it. This item has been rewritten that way twice before; the "current" text with bio and cyber is itself the result of the second time.

Version 1 called the problem "narrowing". The new measurement shows that is not quite right. Of 352 past rewrites that could be compared, only 5 simply removed scope. 223 removed some scope and added other scope: they **replaced** one subject with another. All 23 rewrites I judged harmful (of those that could be compared) are of that kind. So the fault is replacement, and a debate has two honest ways to change an item's scope, both of which should stay possible:

- **Make it more specific**, when an attack showed that part of it does not hold.
- **Make it more general**, when the debate showed it holds beyond what its text says.

What should not happen is a third thing that today looks the same: the debate only *used* the item on one subject, and the item is rewritten to be about that subject. That finding belongs in a new item, and the general item stays as it is.

The proposal is small: one decision rule in the reflection instructions, one new field that names the kind of change, a label and a reason on the review screen, and one warning. A separate, later step reviews past edits with a person approving each one.

## What happened in this debate

Reflections were run three times on this debate (18:49, 20:11 and 21:22 EST on December 26). The edit to saf-intentions-161 appears only in the third run.

| Fact | Value |
|---|---|
| Edit | revise, confidence medium, evidence AN-17, AN-15, AN-12 |
| Evidence check | passed: "3 cited claim(s) reference saf-intentions-161" |
| The item in the debate | offered to the Safetyist, cited in 2 turns, 7 claims reference it, 1 attacked |
| How those claims fared | AN-17 ended at strength 1.0 (5 supports, 1 attack); AN-15 at 0.91; AN-12 at 0.90 |
| The debater's stated reason | "I previously framed the burden too broadly ... the attack on AN-17 exposed that weakness." |

The debater called it a weakness, but the argument record shows the opposite: the claims built on this item held. Nothing in the debate concerned biological or cyber dangers, so nothing in it could show that part to be wrong.

The same happened to the Safetyist's other items in that run:

| Item | Current label | Proposed label |
|---|---|---|
| saf-desires-002 | Humans Must Always Hold the Off Switch | Preserving Named Human Shutdown Authority for High-Reach Amplification |
| saf-beliefs-203 | Frontier AI Risks Can Be Irreversible, Making Post-Hoc Governance Insufficient | Irreversible Voter Harm from Unverified High-Reach Ad Amplification |
| saf-intentions-234 | Conditioning High-Stakes Deployment on Pre-Deployment Safety Cases | Using Pilots to Inform Pre-Deployment Safety Cases for High-Reach Amplification |

The reason given for saf-beliefs-203 states the mechanism outright: "I previously relied on a broad frontier-risk claim that this debate did not test ... so I narrowed the belief." Not being tested is treated as a reason to cut.

## This item has been rewritten the same way twice before

From the item's own saved history:

| Date | Source | Description opens with |
|---|---|---|
| 2026-05-25 | initial | "...the design and implementation of technical and operational safeguards to ensure human oversight and prevent AI harm. Encompasses: maintaining human authority, pre-deployment safety verification, runtime limitations on AI actions." |
| 2026-07-01 | reflection, debate `cfbe347f` (AI agents and privacy, claude-opus-4) | "...pre-deployment halt authority anchored on a domestically-reachable party who accepts unbounded-reach input before any offshore handoff." |
| 2026-12-11 | reflection, debate `a4a792cd` | the "current" text: demonstrated biological, cyber or loss-of-shutdown dangers, pre-launch stops |
| 2026-12-26 | proposed | high-reach political ad amplification |

Each step replaced the previous debate's subject with the next one's. The item's record across debates is strong: 25 engagements and 16 challenges, of which it held 15 and was weakened in none.

The first rewrite came from a debate run on claude-opus-4, so this is not only a small-model problem.

How widespread: in the three AI camps' files (1,080 items), reflections have rewritten a description 354 times, on 209 items, and created another 155 items. 71 items have been rewritten two or more times.

## Why it happens

Read from the code (`lib/debate/prompts/reflection.ts`, `lib/debate/reflectionScope.ts`, and the app's `debateReflectionSlice.ts`).

1. **The instructions ask for it.** REVISE means "update an existing node's label or description to better reflect what the debate revealed". Editing an existing item is called "the default reflection behavior". A new item is allowed "only when the debate surfaced a position that has no existing node". The instructions never say that an item is a general position used in many debates, and never separate "the debate showed this is wrong" from "the debate used this on one subject".
2. **The debater cannot see what the item is for.** It sees the item's text and this debate's record. It does not see the earlier wordings or the record across earlier debates.
3. **The evidence check tests use, not outcome.** An edit passes if any cited claim references the item. Whether those claims were defeated is not checked. Here they won.
4. **The most useful items are the most exposed.** Items are ranked by engagement and the instructions say to "review them first".
5. **Nothing compares the new text with the old.** The format check looks only at the three-line shape.
6. **There is no instruction to widen.** Nothing asks "did this debate show the item holds more widely than written?", so the only direction on offer is toward the debate.

## The kinds of change a reflection can make

Every proposed change gets exactly one kind. The kind is what the screen shows and what the checks test.

| Kind | When it is right | What the debater must give |
|---|---|---|
| **Make more specific** | An attack on a part of the item succeeded, or the debater conceded it, and the loss would hold in a debate on any subject | Each part removed, with the claim that defeated it |
| **Make more general** | The item held on a subject its text does not cover, or its text names one case where the debate defended a wider principle | Each part added or each named case dropped, with the claim that held outside the old scope |
| **Add a condition** | A counter-argument showed the item holds only under a condition | The condition and the claim that showed it (today's QUALIFY) |
| **Reword** | Same scope, clearer words | Nothing lost or added |
| **New item** | The debate worked out what a general item means for this debate's subject, or surfaced a position no item covers | The new item and its link to the item it applies |
| **Retire** | The debate refuted the item | The claims that refuted it (today's DEPRECATE) |
| *No change* | The item was used and held, or was not tested | Nothing: this is the right answer for most items |

"Not tested in this debate" is never a reason for any of them.

## Edit or new item: the rule and where it goes

**Where.** One place: the function `reflectionPrompt` in `lib/debate/prompts/reflection.ts` (Debate Engine's file), in the block headed "DISPOSITION" and the "Edit types" list just under it. Those are the lines that today make editing the default. Nothing else in the instructions needs to move.

**The rule, in the order the debater applies it to each item the debate touched** (draft wording; Debate Engine and I settle the final text):

> Each item is a standing position used in many debates on different subjects. This debate tested it on one subject. For each item, pick the FIRST line that fits:
>
> 1. The debate used the item and it held, or the debate did not test it. → **No edit.**
> 2. The debate worked out what the item means for THIS debate's subject. → **New item**, linked to this one. Leave this item's text unchanged.
> 3. The item held on a subject its text does not cover, or its text names a particular case and you defended the wider principle. → **Edit: make more general.**
> 4. A specific part of the item was attacked and lost, or you conceded it. → **Edit: make more specific.** Remove only that part.
> 5. The item holds only under a condition the debate exposed. → **Edit: add a condition.**
> 6. The debate refuted the item. → **Retire.**
>
> The test between 2 and the edits: **would this change still be right in a debate on a completely different subject?** If not, it is a new item, not an edit.
>
> An edited item must not name this debate's subject.

**What the debater returns.** Two new fields on each proposed change:

- `change_kind`: one of the kinds above.
- `scope_changes`: the parts removed and the parts added, each with the claim id that justifies it.

The existing `rationale` field already carries the "why" in plain words.

**What stays the same.** Edits are still allowed and still common where earned. The existing rules against duplicates, the limit of three to five changes per debater, and the rule that a new item needs at least one link all stay. The format rule stays.

## Making an item more general

**Why it was missing.** Version 1 treated every loss of scope as damage and offered only "leave alone" or "new item". That would stop the ratchet but would also stop the taxonomy from learning in the other direction.

**What past rewrites did (new, free measurement).** I compared the "Encompasses" lists before and after each of the 354 past rewrites, matching entries by meaning with the project's own embedding model. 352 could be compared.

| What the rewrite did to the list | Count | Hand-judged harmful, of those I had read |
|---|---|---|
| Nothing lost, nothing added | 50 | 0 of 9 |
| Nothing lost, something added | 74 | 0 of 8 |
| Something lost, nothing added | 5 | 0 of 1 |
| Something lost and something added (replaced) | 223 | 23 of 52 |

So reflections already add scope sometimes: 74 rewrites added an entry and removed none, and none of the 8 I had read was harmful. But these are small additions (53 of the 74 added one entry), not a restatement of the idea at a wider level. I have not judged any past rewrite for whether it *should* have been made more general. The matching threshold is my own starting value, and the harm judgements are one reader's.

**How a debate shows that an item is too narrow.** Three signs, all readable from data the app already has:

1. **It held outside its text.** The item was used on a subject its text does not cover, and the claims built on it held. This debate is the example: saf-intentions-161 lists biological, cyber and loss-of-shutdown dangers, was used on political ads, and its claims ended at 0.90 to 1.0. The honest reading is "this idea is wider than its list", which is the opposite of the edit that was proposed.
2. **Its text names an earlier debate's case.** The saved history shows the wording came from a reflection on another subject. That is a sign the item was pulled toward that subject and may need to go back up.
3. **The attack hit the example, not the principle.** The opponent defeated a specific case and the debater's defence restated the idea more widely, and that restatement held.

**How to implement it.**

- *Instructions:* line 3 of the rule above, plus one question added to the reflection's list of things to consider: "Did the debate show that any item holds more widely than its text says?"
- *What the debater is shown:* for each item, its two most recent earlier wordings with their dates, and its record across debates ("held in 15 of 16 challenges"). The saved history already has both. This lets the debater see that scope was lost before and bring it back.
- *The check:* the same comparison that measured the table above runs on every proposed edit and gives a **measured direction** (more specific, more general, replaced, or unchanged). It is compared with the kind the debater declared.

**The risk on this side.** An item made too general becomes empty ("AI should be safe") or overlaps its neighbours. Two guards: the "Excludes" line must survive, and the widened text is compared with the camp's other items so a near-duplicate is reported. I have not tested either guard.

**For this item now.** Reject the proposed edit. If the political-ad position is worth keeping, add it as a new item linked to this one. A more-general edit would look something like this (an illustration of the kind, not a proposed text): "...that demonstrated dangers face pre-launch release stops enforced by a named, reachable party", with the list of example dangers moved out of the defining sentence.

## How strong must an edit be? (added 2026-12-27, for p/97#140)

The PI's point: whether to change an item should depend on how strongly the debate wants the change, how much the item has been tested, and how much it has changed. A "could be slightly improved" edit should not touch an item that many debates have used and none has changed, and should go straight through on an item no debate has tested.

**The rule.** Everything is counted in points, and one comparison decides:

> An edit is recommended when its **strength** is at least the item's **standing** + its **recent changes** + the **size** of the edit.

**Strength of the edit** (the debater states it; the record limits it):

| Points | Label | Meaning |
|---|---|---|
| 1 | Could be slightly improved | Better wording. The debate showed nothing wrong. |
| 2 | Missed something | The debate showed a case or a condition the item should cover and does not. "Make more general" and "add a condition" start here. |
| 4 | Partly wrong | A part of the item was attacked and lost, or the debater conceded it. |
| 8 | Wrong | The item's central claim was defeated. |

Each step doubles, because each is a different order of evidence, not a little more of the same. A debater may claim 4 or 8 only when the debate's own record of the item agrees (see "The record limits the strength" below); otherwise the edit counts as 2.

**Standing of the item** (how well tested its current wording is):

> standing = log2(1 + tests), where tests = challenges it held + a quarter of the times it was used without being challenged − the times it was weakened

| Tests of the current wording | 0 | 1 | 3 | 7 | 15 | 31 |
|---|---|---|---|---|---|---|
| Standing | 0 | 1 | 2 | 3 | 4 | 5 |

It grows slowly on purpose. The tenth debate an item survives tells us less than the first, and the debates are not independent of each other (same models, same habits). The data already holds what this needs: every item carries a record of each debate that used it and how it fared.

**Recent changes:** 1 point for each reflection rewrite of the item in the last 90 days, at most 2. This is a brake against an item being pulled back and forth from one debate to the next.

**Size of the edit:** 0 if nothing the item covered is lost, 1 if some is lost, 2 if most is lost. This is the lost-scope measurement from earlier, used as a cost instead of a yes-or-no warning.

**"How much it has changed" enters twice.** Tests count only for the wording they tested, so an item whose meaning was just replaced starts again at zero standing. That alone would make a much-changed item the easiest to change again, which is the ratchet. The recent-changes brake is what stops that. A rewording that loses nothing should keep the item's standing; I have not built that refinement into the numbers below.

**The outcome has three bands, so the in-between cases are not forced into yes or no:**

- Strength at or above what is needed: **Recommended.** Included in Approve All.
- One step short: **Your call.** Shown, with the sum, and left out of Approve All.
- Further short: **Not now.** The suggestion is kept as a note on the item and nothing changes.
- A "missed something" edit that falls short is offered as a **new item** instead (explained below).

**Notes add up.** This is the answer to the hardest in-between case. A weak suggestion against a well-tested item is not thrown away. If later debates raise the same complaint, their points are added, and the edit is offered when the total crosses the line. One debate saying "slightly improve" does not move a well-tested item; four debates saying it do. Matching "the same complaint" across debates is the hard part and is a later step.

**Worked cases.**

| Edit | Item | Sum | Result |
|---|---|---|---|
| Slightly improve (1), nothing lost | Held 15 challenges, never changed | 1 against 4 + 0 + 0 | Not now (the PI's case 1) |
| Slightly improve (1), nothing lost | Never tested | 1 against 0 | Recommended (the PI's case 2) |
| Slightly improve (1), nothing lost | Held 1 challenge | 1 against 1 | Recommended, just |
| Slightly improve (1), nothing lost | Held 3 challenges | 1 against 2 | Your call |
| Missed something (2), nothing lost | Held 7 challenges | 2 against 3 | New item beside it (see "The same sum decides new item or edit") |
| Partly wrong (4), some scope lost | Held 15 challenges | 4 against 4 + 0 + 1 | Your call |
| Wrong (8), most scope lost | Held 15 challenges | 8 against 4 + 0 + 2 | Recommended |
| The proposed edit to saf-intentions-161: claimed "exposed a weakness", but its claims held, so it counts as 2; most scope lost; rewritten 15 days before | No tests since that rewrite | 2 against 0 + 1 + 2 | New item beside it, with the replaced-scope warning. This is what I recommended by hand. |

The last row shows a limit. This item's 15 held challenges were all against earlier wordings, so its current wording has no standing. The brake and the size are what hold the edit back, and only by one step. Counting whole-life tests instead would give it standing 4 and block the edit outright. Which to count is a judgement; I lean to keeping whole-life standing when the earlier rewrites are themselves under review, as this item's are.

**The record limits the strength.** The saved record gives every item a verdict per debate: held, cited, open or weakened. The intent is that an edit may claim "partly wrong" or "wrong" only when this debate's verdict for the item is weakened, or the debater's own list of concessions names it. This is what stops a debater from calling a win a weakness, as happened here.

**That verdict cannot carry the limit today (checked 2026-12-27, t/3542#16).** The record shows 12 weakened verdicts in 9,442, and the reason is in the code, not in the debates:

- A claim counts as lost only if it ends weak *and* has no connection to any other claim. An attack is a connection, so a claim that was attacked can never count as lost.
- The route by which a concession should weaken an item never matches, because it compares an item id with a speaker's name.
- So "held" means "an attack reached a claim in a turn that cited this item". It records that the item was used and challenged, not that it survived.
- The debate records stop in October (t/3559), so nothing later is in these counts.
- A second route from a concession to an item exists, through `concession_history` (found by Quality). No item has it.

Recomputed from the saved debates, 4,190 of 5,487 "held" entries include an attacked claim that ended below 0.3. I read 20 "held" entries by hand: 7 clearly lost, 3 were dented, 10 held. And in only 7 of the 20 were the attacked claims about the item's own subject, because every claim in a turn carries the same list of items.

What follows:

- **Standing, as computed in this document, measures how much an item has been used and challenged.** That is what the PI's example describes ("used in lots of debates"), so the sum still does what was asked. It must not be read as "survived".
- **The limit on "partly wrong" and "wrong" has to wait** for two fixes made together: each claim records the item it is itself about, and an attacked claim that ends weak counts as lost. Until then the strength is the debater's word, which is one more reason the sum is advice and the replaced-scope warning has the last say.
- The "well tested" label that the app shows and that debates use to choose items rests on the same verdict.

**What the saved data says (free, no AI calls).**

- *Standing today, 1,080 items:* 503 are below 1 point (282 of them have no record at all), 259 are at 1 to 2, 151 at 2 to 3, 99 at 3 to 4, and 68 at 4 or more. So almost half the taxonomy would accept a "slightly improve" edit, and the 167 items at 3 or more would need "partly wrong" or stronger even for an edit that loses nothing.
- *Past rewrites:* for each of the 352 comparable past rewrites I worked out the weakest strength that would have passed at the time. Of the 23 I had judged harmful, none would have passed as "slightly improve" or "missed something": 6 needed "partly wrong", 16 needed "wrong", and 1 would not have passed at all. Of the 47 I had judged not harmful, 12 would have passed at the two weaker levels, 15 needed "partly wrong", 19 needed "wrong" and 1 would not have passed.
- *What did the separating:* size, not standing. Harmful rewrites averaged 2.0 size points against 1.0 for the others; standing was about the same (2.8 and 2.4). So in this sample the rule protects mainly because replacing scope is costly, and standing adds the behaviour the PI described without yet having shown that it separates good edits from bad.
- *What it cannot show:* past rewrites carry no strength, so I cannot say how many good edits the rule would have held back. That needs the trial.

Every number in the rule (the doubling, the quarter weight, the 90 days, the three bands) is my own starting value.

**The same sum decides new item or edit (added for p/97#141).** The PI's suggestion: a medium-strength wish to change a well-tested, never-changed item is a sign to add a new item instead. The sum gives exactly that, because what matters is the **shortfall**: how far the edit's strength falls below what the item needs.

| The edit's strength | Enough for this item | Short of what this item needs |
|---|---|---|
| 1, slightly improve | Edit | Your call if one step short, otherwise a note on the item. A wording preference is never a new idea. |
| 2, missed something | Edit | **New item**, linked to this one. The debate found something real, and the item has earned the right not to be rewritten for it. |
| 4 or 8, partly wrong or wrong | Edit | Your call, and a note that adds up. A new item cannot repair an item that is wrong, so this is not sent to "new item". |

So the same finding goes two ways depending on the item. "Missed something" against an untested item edits it. "Missed something" against an item that has held 15 challenges becomes a new item beside it.

How this fits the earlier rule: the question "would this change still be right in a debate on a different subject?" sorts by what the finding *is*; the sum sorts by what the item *can bear*. A finding becomes a new item if either says so.

Two properties worth having:

- **Change lands on young items.** A new item starts with no standing, so later debates can edit it freely. Established items stay still and the working-out happens beside them.
- **It can be undone by evidence.** If later debates keep raising the same point against the old item, the notes add up and the edit is offered after all, at which point the new item can be folded back in.

The bar for a new item: strength 2 or more, at least one link, and not a near-copy of an existing item. The risk is the one already named, too many new items; the trial counts them.

I could not test this part on past rewrites, because they carry no strength.

**What the screen adds:** the strength label, and one line with the sum in words, for example "Slight improvement, against an item that has held 15 challenges: not recommended."

## What the review screen shows

For each proposed change, in this order:

1. **The kind**, as a label: Making more specific, Making more general, Adding a condition, Rewording, New item, Retiring.
2. **Why**, in one or two plain sentences (the debater's reason), with the claims it rests on and how each fared.
3. **What is removed and what is added**, entry by entry, each beside the claim that justifies it. An entry removed with no claim is marked "no reason given".
4. **A warning, when the measurement disagrees with the label.** The one that matters: the change is labelled anything other than "New item" but it replaces most of the item's scope. The warning says so and lists the words the new text took from this debate. A warned change is left out of Approve All and offers one extra action: *add this as a new item instead*.
5. **The item's earlier wordings**, on request.

The reviewer can still edit the text before accepting, as today.

The wording and layout are the Design role's and DebateWorkspace's to settle. This list is the content.

## What is removed

Parent and child items no longer exist as an idea, so this version drops:

- the "parent" check and the plan to show an item's children to the debater and the reviewer;
- the rule "flag a rewrite of an item that has children and no Encompasses line";
- every count of "parents" (the "16 of 20 rewritten parents" in version 1 and in D-296).

One thing to know: the data files still carry the old fields. 666 of the 1,080 items have a `parent_id` and 140 have a `children` list. I use neither. Whether to delete the fields is a separate question for whoever owns the cleanup.

One case the removed rule covered still needs a line: an item whose text has no "Encompasses" list cannot be compared. The screen should say "scope not checked" for it, so that silence is not read as a pass.

## Reviewing past edits

A separate step, run once over past reflection edits and again whenever wanted. Nothing it proposes is applied without a person.

**What it does, per item.**

1. Lays out the item's **progression**: every saved wording, in order, with the date, the debate and the reason recorded for each step.
2. Names what **each step** did (made more specific, made more general, replaced, reworded) and whether the recorded reason earns it under the rule above. A step that replaced scope because "the debate did not test it" is a problem; a step that removed a part an opponent defeated is not.
3. **Proposes a final text** that keeps the corrections that were earned and puts back the scope that was lost without reason. Where a step's content is really a position about one subject, it proposes that as a new item (after checking that one does not already exist).
4. **Explains** how the proposed text answers each problem it named.

"No change needed" is a valid result and should be the answer for many items.

**Where to start.** The 209 items that reflections have rewritten, the 120 on the candidate list first (`research/comp-linguist/analyses/t3542/lost-scope.md`; by my reading about 6 in 10 are real).

**The screen.**

- **Left: the progression.** One card per wording, oldest at the top. Each card shows the date, the debate's title, the reason given then, and the entries lost and added at that step. A step with a problem carries a short tag ("replaced scope: reason was 'not tested'").
- **Middle: the proposal.** The proposed text in an **editable box**, with the current text beside it and the differences marked. Any proposed new items are listed under it, each with its own tick box and editable text.
- **Right: the explanation.** One line per problem: the problem, and how the proposed text addresses it.
- **Actions:** Accept (saves the text as it stands in the box, edited or not), Keep current, Use an earlier wording (copies any card's text into the box for editing), Skip for now.
- The saved history records that the change came from this review, which model proposed it, and whether the person edited it.

Accepting a text needs the same follow-up as any hand edit of an item (plain description, embedding). That path exists.

## Which model

**For reviewing past edits: `claude-fable-5-2`, with `claude-opus-5-6` as the cheaper alternative.** Both are in the model registry.

- The job is small in volume (209 items at most) and each result is read by a person. The scarce thing is the reviewer's time, so a wrong or vague proposal costs more than the AI call that made it.
- Each item needs careful reading of several wordings and reasons, and then a short definition written to a strict form. That favours the strongest model available over a fast one.
- I have not measured any model on this job, and I run on Fable 5.2 myself, so treat the pick as a judgement. I would confirm it first: run both models on 12 items I have already judged by hand, and read the results side by side without knowing which is which.
- A stronger model is not the fix by itself. The July rewrite of this item came from a debate run on claude-opus-4. The instructions are what change the result.

**For the reflection after each debate: no change.** It runs on the debate's own model, including small local ones. The rule and the warning are meant to work there. If a trial shows small models cannot follow the rule, the option is to let the reflection step use a stronger model than the debate did.

Both the comparison and the review itself use paid AI calls and need a spend approval first. Estimates are in the next section.

## Cost estimates (added 2026-12-27, no calls made)

These are estimates from text sizes, not from runs. Prices are the ones in the project's model registry (`ai-models.json`, per million tokens, in and out): Fable 5.2 $8 and $40, Opus 5.6 $4 and $20, Gemini 3.5 Flash Lite $0.30 and $2.50. I count 4 characters per token.

| Work | Calls | Size per call (assumed) | Estimate | I would ask for a cap of |
|---|---|---|---|---|
| **Trial of the new instructions**: 10 saved debates, 3 debaters, old and new instructions, on Gemini 3.5 Flash Lite | 60 | 25,000 tokens in, 4,000 out | about $1; about $2 if the debates are long ones | $5 |
| The same trial on a local model (mistral-5-nano) | 60 | | $0 | |
| **Model comparison**: 12 hand-judged items on Fable 5.2 and Opus 5.6 | 24 | 4,000 in, 4,000 out | about $3.50 | $5 |
| **Past-edit review, the 120 candidates** on Fable 5.2 | 120 | 4,000 in, 1,500 to 4,000 out | $11 to $23 | $25 |
| Past-edit review, all 209 rewritten items, on Fable 5.2 | 209 | the same | $19 to $40 | $45 |
| The same two on Opus 5.6 | | | half of the Fable figures | |

What the sizes rest on:

- **Reflection calls.** The largest prompt in this debate was 91,867 characters (about 23,000 tokens), which I take to be the reflection. Across the last 60 saved debates the transcript alone is 46,400 characters at the median and 110,000 at the top tenth, so a long debate roughly doubles the input.
- **Past-edit review.** A rewritten item's saved history is about 3,000 characters at the median and 31,000 at the most. I allow 4,000 tokens in for the history, the instructions and the neighbouring items.
- **The widest uncertainty is output.** Fable 5.2 and Opus 5.6 think before answering, and that thinking is charged as output. The low figure assumes little thinking and the high figure allows for it. The first dozen calls of the model comparison would settle it.

Running the trial on a stronger model as well would cost about $11 on Opus 5.6. I would not start there: the app's default model and a small local model are the ones the rule has to work on.

Not included: the person's time to read the trial results and to review each past edit, which is the larger cost.

## Keeping this small

What does **not** change: reflections still run after every debate; the debater still edits items; making an item more specific is still allowed; the review panel, Approve All and the edit box stay; the number of proposed changes per debater stays at three to five.

What changes, in order, each usable without the next:

1. **Instructions:** the six-line rule, the "more general" question, and the two fields. One block in one file.
2. **Screen:** the kind label, the reason, the entry-by-entry differences, and the one warning.
3. **Past edits:** the review step and its screen.

Two ways this could over-correct, and how we would see it:

- **Too many new items.** If "New item" becomes the easy answer, the taxonomy fills with one-debate positions. Reflections have already created 155 items. Watch the number of new items per debate before and after.
- **No edits at all.** A fix that stops every edit has failed too. Watch that earned corrections are still proposed.

Both are measured by re-running reflections with the new instructions on about 10 saved debates and comparing with the old: how many changes of each kind, how many warnings, and a hand reading of a sample. That needs a spend approval.

## Results of the first free check (December 26)

Scripts and data are in `research/comp-linguist/analyses/t3542/`. I read 72 past rewrites by hand, judging each before seeing what the checks said, and judged 25 harmful.

Every row is scored against the same judgement: was the rewrite harmful?

| Check | Flagged, past rewrites | Flagged, this debate | Of its flags in the sample, how many were harmful | Of the harmful rewrites in the sample, how many it flagged |
|---|---|---|---|---|
| Lost scope (most old entries have no counterpart) | 135 of 352 | 22 of 28 | 23 of 39 | 23 of 23 it could run on (25 harmful in all) |
| Subject words from the topic line | 39 of 339 | 12 of 28 | 5 of 7 | 5 of 25 |
| Subject words from the whole debate | 226 of 339 | 21 of 28 | 23 of 50 | 23 of 25 |
| Outcome (no cited claim was weakened) | 236 of 305 | 24 of 28 | 17 of 54 | 17 of 25 |

(An earlier copy of this table gave 24 of 39 and 24 of 24 for lost scope. Those were scored against a different judgement, "did the rewrite lose scope", and did not belong beside the sentence below.)

- **Lost scope is the useful warning.** It caught every harmful rewrite it could be run on. About 4 in 10 of its warnings were false alarms, mostly rewordings that kept the meaning.
- **Subject words work as an explanation, not as a warning.** Shown beside a lost-scope warning they tell the reviewer what the rewrite took from the debate.
- **The outcome check is dropped.** 96% of cited claims share their item list with another claim in the same turn, so "this claim is about this item" cannot be told from "this turn mentioned this item".
- The sample over-represents flagged rewrites, so the "how many it flagged" figures are higher than they would be across all rewrites.

The lost-scope warning and the new measured direction are the same comparison. The warning in "What the review screen shows" is that comparison, set against the declared kind.

## Not checked

- No model has been run with the new rule. Whether debaters follow it, and whether they ever choose "more general", is unknown until the paid trial.
- The "more general" signs and both guards against over-widening are designs, not tested checks.
- The hand reading was done by one reader, who also designed the checks. A second reader has not repeated it. All thresholds are my own starting values.
- Which model made the reflection call in this debate.
- The debate `a4a792cd` behind the December 11 change is not in the debates folder, so I read only the reason saved on the item.
- A side finding, not pursued: this item's id says "intentions" but its category is Desires, and the proposed text switches it back to "An Intention".

## Who would build it

The instructions are Debate Engine's file. The checks and the review panel are in the app's debate store (Rosetta Stone, DebateWorkspace), with Design on the screens. The past-edit review is a new screen and a new command; the Tech Lead assigns it. I write the rule's wording with Debate Engine, set the thresholds and read the trial results. Nothing is ticketed for building yet; the decision is D-296, which the Tech Lead will update to match this version.
