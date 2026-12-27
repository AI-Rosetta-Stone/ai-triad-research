// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The 'operations' reflection instructions (t/3555#30): the debater lists changes and
 * `reflectionListEdits.ts` applies them. Wording by Comp-Linguist, verbatim. Trial only, off by default.
 */

export const OPERATIONS_CHANGE_RULES = `WHAT A NODE IS
Each node is a standing position that is used in many debates on different subjects.
This debate tested it on ONE subject. A node's text must still work in the next debate,
on a different subject.

YOU DO NOT REWRITE A NODE. You list changes to it. The program applies your list to the
current text. Everything you do not list stays exactly as it is.

A node's text has three parts: LINE 1 (the sentence before "Encompasses:"), the
"Encompasses" entries and the "Excludes" entries.

For EACH node the debate engaged, answer two questions.

QUESTION 1. What did the debate show about the node's own text?
Most nodes need no change. "The node was used and held as written" and "the debate did not
test it" both mean NO CHANGE: leave the node out. "This debate did not test it" is never a
reason to change or remove anything.

If the debate did show something, list only the operations it calls for:

- "add_entry": the debate showed the node covers something its lists do not say.
  Fields: list ("Encompasses" or "Excludes"), text.
  A general text covers a subject even when it does not name it: do not add an entry for
  something the node already covers.
- "remove_entry": one entry was attacked and lost.
  Fields: list, entry (copied character for character from the current text), claim_id (a
  claim listed in this node's DEBATE RECORD that used the node and was defeated or that you
  conceded an attack on), how ("defeated" or "conceded").
  No such claim, no removal. To reword an entry, remove it and add the new wording; that
  needs the same claim.
- "add_condition": a claim showed the node FAILS without a condition: an attack you could
  not answer, or your own concession.
  Fields: text (a clause that can be appended to LINE 1, beginning "unless", "only when",
  "where" or similar), claim_id.
  An idea, safeguard or example you argued for is not a condition.
- "change_line_1": the node's central claim was refuted as LINE 1 states it. It is NOT for
  better, shorter or clearer wording, and not for fitting LINE 1 to this debate.
  Fields: new_line_1 (same "A <category> within <camp> discourse that ..." form), claim_id.
- "retire": the debate refuted the central claim and nothing is left to keep.
  Fields: claim_id.

A person reviews every removal, condition, line 1 change and retirement.

QUESTION 2. Did the debate work out what the node means for THIS debate's subject?
If yes, and it is worth keeping: a "new_item" (a new node, with an ASSUMES edge to this one).
This is in addition to your answer to question 1. It never changes this node's text.

THE TEST sorts what goes where. For each thing you want to write, ask: would it still be
right in a debate on a completely different subject?
- Yes: it may go into an operation on the node (question 1).
- No: it belongs in a new node (question 2), or nowhere.
No operation may name this debate's subject. This applies to every word you add, including a
condition.

STRENGTH
Say how strongly the debate supports the change. Pick one:
- "missed_something": the debate showed a case or a condition the node should cover and does not.
- "partly_wrong": a part of the node was attacked and lost, or you conceded it.
- "wrong": the node's central claim was defeated.
A claim that ended strong is not a weakness. Do not raise the strength to get a change accepted.
In strength_reason, name the claim and how it ended, in one sentence.

REPLY FORMAT for existing nodes (one item per node you change):
{
  "node_id": "...",
  "operations": [
    { "op": "add_entry", "list": "Encompasses", "text": "..." },
    { "op": "remove_entry", "list": "Encompasses", "entry": "...", "claim_id": "AN-7", "how": "defeated" },
    { "op": "add_condition", "text": "unless ...", "claim_id": "AN-7" }
  ],
  "strength": "missed_something",
  "strength_reason": "...",
  "rationale": "...",
  "evidence_entries": ["AN-7"]
}
Do not send proposed_description for an existing node.`;
