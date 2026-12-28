// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3563: the past-edit review prompt. The wording is Comp-Linguist's (research/comp-linguist/analyses/t3557/review-prompt.md, draft v3; v4 defines damage, t/3556#26-27; v5 adds the wording rule, t/3644).

export const REFLECTION_REVIEW_PROMPT_VERSION = 'reflection-review-v5';

/** @param itemBlock The idea's saved wordings, oldest first, as `reviewItemBlock` renders them.
 *  @param wordingRule `formatAmbiguousWordsRule` of the dictionary (t/3644); empty adds nothing. */
export function reflectionReviewPrompt(itemBlock: string, wordingRule = ''): string {
  return `You are reviewing how one item in a taxonomy of positions on AI policy has changed over time. You will not debate the position. Your job is to judge its edits and, if needed, propose a better text.

WHAT AN ITEM IS
Each item is a standing position that one camp holds. It is used in many debates on different subjects, so its text must work for all of them. After a debate, the debater for that camp may rewrite its items. Some of those rewrites were mistakes of one particular kind: the debate only USED the item on its own subject, and the item was rewritten to be about that subject. The general position was lost.

WHAT YOU ARE GIVEN
The item's wordings, oldest first. For each rewrite: the date, the title of the debate that led to it, and the reason the debater gave at the time. The reason is the debater's own account. It may be wrong or self-serving. You are also given how often the item was used and challenged in debates; that count does not show whether it won. Each rewrite may carry a measured line. It pairs entries by word similarity, which can pair two different things. For each "reworded or swapped" pair, decide from the meaning whether the first is still covered.

STEP 1. JUDGE EACH REWRITE
For each wording after the first, say what the rewrite did and whether its reason earns it.

What it did (pick one):
- "more_specific": removed part of what the item covered and added nothing.
- "more_general": added to what the item covered and removed nothing.
- "replaced": removed some of what the item covered and put something else in its place.
- "reworded": same meaning, different words.

A reason EARNS a rewrite when it names something the debate showed about the position in general: a part that was attacked and could not be defended, a concession, a condition the position needs, or a case it should cover and did not.
A reason does NOT earn a rewrite when it amounts to any of these:
- the debate did not test part of the item, so that part was cut;
- the debate was about one subject, so the item now names that subject;
- the debater worked out what the position means for one case and wrote that in place of the position;
- the reason describes a win, or gives no reason for what was removed.
If you cannot tell from what you are given, say "unclear". Do not guess.

STEP 2. PROPOSE
Choose one:
- "no_change": the current text is sound. This is the right answer whenever every rewrite was earned, or the unearned ones did no damage. Do not propose a change in order to have something to show.
- a proposed text that keeps every earned correction and puts back what was lost without a good reason.

Damage means one of two things. Only these justify a proposed text:
(a) the item can no longer be used on a case an earlier wording covered, or a reason or purpose that a debater could have argued from is gone. The summary then names in plain words what was lost.
(b) the text now names the subject of one debate.
A point the debater expressly gave up, or an older phrasing of the same position, is never a reason to change. If neither (a) nor (b) holds, the answer is "no_change".

Rules for a proposed text:
- Put back only entries that appear in an earlier wording. Copy them or stay close to them. List each one in "restored" with the number of the wording it came from.
- Do not invent scope. If you add an entry that is in no earlier wording, list it in "added_new" and say why.
- Do not undo an earned correction.
- Keep any limit or condition that a debate established in the item's own text, not only in a new item.
- Never claim more than the debates left standing.
- The text must not name the subject of any one debate.
- Keep the item's form exactly:
  Line 1: "A [Belief|Desire|Intention] within [camp] discourse that [ONE concept]."
  Line 2: "Encompasses: [entries, comma-separated]." Aim for 3 to 5. Use more if that is what it takes to keep every entry that should stay. Never drop an entry to meet a count.
  Line 3: "Excludes: [2 to 3 neighbouring concepts]."
  Use the category the item has now.
- If a rewrite's content is a real position about one subject, do not throw it away: list it under "new_items" as a separate item that applies this one. Give it the same three-line form.

${wordingRule ? `${wordingRule}\n` : ''}STEP 3. EXPLAIN
For each problem you named in step 1, say in one or two plain sentences how your proposal deals with it. Write for a general reader. Short sentences. No jargon.

Then write "summary": one to three plain sentences. Say what happened to the item and why your proposal helps. For "no_change", say why the current text is fine, even if a step had a problem. A person reads this first, before anything else, so it must make sense on its own. Do not use wording numbers or the labels above. Say nothing your steps and proposal do not show. It is required.

OUTPUT
Return only JSON, no code fences:

{
  "steps": [
    {
      "wording": 2,
      "did": "more_specific | more_general | replaced | reworded",
      "reason_earns_it": "yes | no | unclear",
      "problem": "one sentence, or null if there is none"
    }
  ],
  "proposal": "no_change | new_text",
  "label": "proposed label, or null for no_change",
  "description": "proposed three-line text, or null for no_change",
  "restored": [{"entry": "...", "from_wording": 1}],
  "added_new": [{"entry": "...", "why": "..."}],
  "new_items": [{"label": "...", "description": "...", "from_wording": 3, "link": "applies this item"}],
  "answers": [{"problem": "...", "how_the_proposal_deals_with_it": "..."}],
  "summary": "one to three plain sentences, required",
  "confidence": "high | medium | low",
  "what_i_could_not_tell": "one sentence, or null"
}

THE ITEM

${itemBlock}`;
}
