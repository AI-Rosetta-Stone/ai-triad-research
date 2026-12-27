# Reflection edits as a list of changes (t/3555#27)

Design, not built. One page.

## Problem
The model rewrites the whole idea text, so parts vanish that nobody asked to remove. In the rerun, 23 of 44 changed edits lost an undefeated part (both readers), and 12 of those 23 declared no removal.

## The change
The model returns operations on the current text. Code applies them. Text that no operation names stays word for word.

| Operation | Fields | What code does |
|---|---|---|
| `add_entry` | list (`Encompasses` or `Excludes`), text | Appends. Eligible for Approve All. |
| `remove_entry` | list, exact entry text, `claim_id`, how that claim fell | Applies only if the removal check passes; otherwise refused and shown as refused. |
| `add_condition` | text, the circumstance it covers | Applied to line 1. Always the reviewer's call. |
| `change_line_1` | new first line | Always the reviewer's call. |

An edit is the list of its operations. If any operation is a reviewer's call, the whole edit is, so Approve All never takes half an edit. There is no 'rewrite' operation. Rewording an entry is a removal plus an addition, so it needs the removal check.

## Removal check
The named claim must (1) use this idea (`taxonomy_refs`) and (2) either end below 0.5 (`computed_strength`), or be attacked by a claim the debater conceded.

- **Matching concessions:** `commitments.<debater>.conceded` holds the text of the *other* side's claim. Exact text (case and spacing folded) matched 87 of 87 entries in the ten debates. Map the text to its claim, then follow its `attacks` edges to claims that used the idea. 16 of the 87 attack a claim by the conceding debater. My earlier "0 conceded" looked for the debater's own claim in that list, which was my error.
- 0.5 is stipulated (my number). So is exact-text matching as sufficient; a paraphrased concession would be missed, which refuses a removal rather than allowing one.
- The check does not test that the claim argued against *that entry*. This is its known hole.

## Excludes entries
Removing one widens the idea. Recommendation: same check, so no entry disappears without a claim.

## Replay on saved edits (no calls)
Each saved edit was split into the operations above from its old and new text. Which operation carries the loss is my reading, with Second-Opinion's notes. "Passes the check" means any cited claim passes, which is generous.

| 23 lost, new instructions | Edits |
|---|---|
| Prevented: the lost part is a removal the check refuses | 5 (R002, R003, R007, R014, R031) |
| Not prevented, but only as the reviewer's call: line 1 or a condition | 14 (R004, R005, R010, R012, R019, R026, R033, R037, R039, R040, R042, R045, R046, R054) |
| **Still automatic:** a removal that passes the check but was not defeated | **4** (R008, R009, R013, R044) |

| 17 fine | Edits |
|---|---|
| Additions, eligible for Approve All | 7 |
| Removal that passes the check | 4 (R018, R021, R030, R038) |
| Line 1, reviewer's call | 3 (R016, R017, R043) |
| **Refused:** removal with no passing claim | **3** (R011, R023, R047) |

Old instructions, 12 edits: of 8 lost, 1 prevented, 6 reviewer's call, 1 still automatic; both fine edits expressible.

So 19 of 23 losses would no longer apply without a person, but only 5 are stopped. 14 of 17 fine edits can be expressed.

## What this does not show
- A model writing operations may behave differently from a model rewriting text. It could move every loss into `change_line_1`.
- **Reviewer load:** 21 of the 44 changed edits changed line 1, so about half would need a person.
- No added entry was judged lossy here, but an entry worded as a requirement would narrow the idea and pass.
- Readers are two Sonnet 5.6 instances reading the same saved edits they had judged.

## Trial, if wanted
Same ten debates, new arm only, gemini-3.5-flash-lite, two runs (about $0.70, inside the $7). Needs a code branch for the reply format and the applier (Debate Engine). Lines, fixed before calls: losses that apply automatically, against 4 of 44 here; share of edits needing a reviewer; refused removals; format failures.
