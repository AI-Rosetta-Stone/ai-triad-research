// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The 'scoped' reflection instructions (t/3552, D-296): an item is a standing position, so a debate
 * on one subject may not rewrite it to that subject. Wording by Comp-Linguist (t/3552#4, #5, #7),
 * approved on t/3552#6 and #8. Off by default until the trial on saved debates is read (t/3555).
 */

/** `classic` is today's wording; `scoped` is the t/3552 wording; `operations` asks for a list of changes (t/3555). */
export type ReflectionInstructions = 'classic' | 'scoped' | 'operations';

/** Item 5 of the 'Consider' list, and the added item 7 (it follows item 6). */
export const SCOPED_CONSIDER_UNUSED = `5. **Nodes you avoided** — Was there a node you could have used and did not, because you could
   not defend it? Name the claim that made you avoid it. A node that simply did not come up
   tells you nothing about that node.`;

export const SCOPED_CONSIDER_WIDER = `
7. **Wider than written** — Did the debate show that any node holds more widely than its text
   says? Look for a node that held on a subject its text does not mention, and for a node whose
   text names a case from an earlier debate.`;

export const SCOPED_SWEEP_RULE = 'Do not edit these. If the debate showed one of them is wrong, say so in reflection_summary.';

export const SCOPED_CHANGE_RULES = `WHAT A NODE IS
Each node is a standing position that is used in many debates on different subjects.
This debate tested it on ONE subject. A node's text must still work in the next debate,
on a different subject.

For EACH node the debate engaged, answer two questions.

QUESTION 1. What did the debate show about the node's own text?
Take the FIRST line that fits:

1. The debate refuted the node's central claim.
   -> change_kind "retire".
2. A specific part of the node was attacked and you could not defend it, or you conceded it.
   -> change_kind "more_specific": remove only that part. The proposed text must no longer contain it.
3. A claim listed in this node's DEBATE RECORD used the node on a subject its text does not
   mention, and that claim was not defeated (you did not concede it, and it ended at 0.5 or
   higher). Or the node's text names one particular case and you defended the wider principle.
   -> change_kind "more_general": widen the text to take in that subject, naming the general
      kind of subject, not this debate's. Keep everything it already covers.
      Using a node on a subject its text already covers does not count. A general text covers a subject even when it does not name it.
4. A claim showed that the node FAILS without a condition: an attack you could not answer, or
   your own concession.
   -> change_kind "add_condition". An idea, safeguard or example you argued for is not a
      condition. The condition must pass THE TEST: state the general circumstance.
5. The wording is unclear, and none of the above fits.
   -> change_kind "reword": nothing removed, nothing added.
6. Anything else, including "the node was used and held as written" and "the debate did not
   test it".
   -> NO EDIT. "This debate did not test it" is never a reason to change or remove anything.
   Most nodes end here.

QUESTION 2. Did the debate work out what the node means for THIS debate's subject?
If yes, and it is worth keeping:
   -> change_kind "new_item": a new node, with an ASSUMES edge to this one.
   This is in addition to your answer to question 1. It never changes this node's text.

EVERY EDIT CHANGES THE TEXT. If your proposed_description would be the same as the current one, leave the edit out.

THE TEST sorts what goes where. For each thing you want to write, ask: would it still be
right in a debate on a completely different subject?
- Yes: it may go into the node's text (question 1).
- No: it belongs in a new node (question 2), or nowhere.
An edited node must not name this debate's subject.
This applies to every word you add, including a condition or an exception.

SCOPE RULE
An edit keeps every "Encompasses" entry unless a claim in this debate defeated that entry.
In scope_changes, list each entry you remove and each entry you add, each with the claim id
that justifies it. Do not remove an entry without a claim.
To change what a node covers, change its Encompasses and Excludes lines. Change Line 1
only when the concept itself changes.
A "more_general" edit removes nothing, and each entry it adds must pass THE TEST.

STRENGTH
Say how strongly the debate supports the change. Pick one:
- "slightly_improve": better wording. The debate showed nothing wrong.
- "missed_something": the debate showed a case or a condition the node should cover and does not.
- "partly_wrong": a part of the node was attacked and lost, or you conceded it.
- "wrong": the node's central claim was defeated.
A claim that ended strong is not a weakness. Do not raise the strength to get an edit accepted.
In strength_reason, name the claim and how it ended, in one sentence.`;

export const SCOPED_NEW_NODE_EDGE_RULE = `
- When the new node applies an existing node to this debate's subject, give an ASSUMES edge from the new node to that node.`;

/** Earlier wordings and the record of an item, shown under its description. */
export interface ReflectionNodeHistory {
  /** Newest first: each is a wording the item had until `date`. */
  earlier_wordings?: { date: string; debate_title?: string; description: string }[];
  record?: { used: number; challenged: number };
}

export function renderNodeHistory(n: ReflectionNodeHistory): string {
  const wordings = n.earlier_wordings?.slice(0, 2) ?? [];
  const earlier = wordings.length === 0 ? '' : `\n  EARLIER WORDINGS (newest first):${wordings.map(w =>
    `\n    replaced ${w.date}${w.debate_title ? `, after a debate on "${w.debate_title}"` : ''}: ${w.description}`).join('')}`;
  // 'used' and 'challenged', never 'held': the older records cannot say an item held (t/3550).
  const record = n.record && n.record.used > 0
    ? `\n  RECORD ACROSS DEBATES: used in ${n.record.used} debates, challenged in ${n.record.challenged}.`
    : '';
  return earlier + record;
}
