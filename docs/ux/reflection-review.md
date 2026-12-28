# Reflection review screen (t/3554, t/3600)

**Last updated:** 2026-12-28  **Author:** Design

Decisions D-296 (a) and D-305 (d). Mock-up: `mocks/reflection-review/index.html` (all items made up; add `?theme=light|dark|harvard|bkc`). The new-item action follows the Tech Lead's ruling at t/3554#20 and is not in the mock-up. Splitting and applying rules: t/3600#2 (Tech Lead). The changes come from `splitIdeaEdit` and `applyIdeaChanges` (`lib/debate/ideaChanges.ts`, t/3601#2). The past-edit review (t/3556) is a separate screen.

## What D-305 changed

A rewrite of an existing idea is no longer approved whole. The person picks each change; anything the rewrite drops stays unless ticked. So an edit to an existing idea has no `Recommended` / `Your call` / `Not now` outcome, no `Approve & apply`, and is never in bulk.

## Card for a rewrite of an existing idea, top to bottom

1. Kind chip (`Revise`), category and id. A saved trial result also shows its kind and strength line, as built. It ticks nothing.
2. **Title:** the current label, then the **facts line** (below).
3. **Why:** the debater's reason and evidence, then the warnings that apply.
4. **Pick the changes** (below).
5. **Text that will be saved** (below).
6. Existing blocks, unchanged: compliance, unsupported evidence, tag check, rephrase toggle, apply errors, enrichment status.
7. Actions.

The old Current / Proposed boxes, the "First line now / proposed" boxes and the removed / added list are replaced by parts 4 and 5.

## Facts line

One line in `--text-secondary`, small, under the title: `Used in 12 debates · challenged in 4 · last rewritten Dec 11, 2026`

- Facts only: no advice, colour, icon or `held`.
- A missing figure is left out with its separator; zero is a figure and shows. No figures, no line.
- `1 debate`, not `1 debates`. When the first figure is missing, the next reads in full: `Challenged in 4 debates`.
- It wraps; it is never cut.
## Pick the changes

Heading `Pick the changes`, then `Nothing changes unless you tick it.` and a count: `0 of 5 ticked`. One checkbox per change, all unticked. The `Encompasses` and `Excludes` groups each have a **Tick all** box (below); nothing ticks the whole rewrite, the title or the first sentence.

| Change | Checkbox label | Also shown |
|---|---|---|
| Title | `Change the title` | Now and Proposed side by side, changed words marked, then `− Drops: <words>` when `dropped` is not empty |
| First sentence | `Change the first sentence` | Now and Proposed side by side, changed words marked, then `− Drops: <words>` in the removal style |
| Added entry | `+ Add “<entry>”` | |
| Removed entry | `− Remove “<entry>”` | removal style |
| Reworded entry | `~ Change “<old>” to “<new>”` | one checkbox for the pair |
| Unsure match (`may_be_same_as`) | a `Remove` row and an `Add` row, next to each other | `These two may be the same point. Ticking only “Add” keeps both.` |
| Whole list (`list_replaced`) | `Replace the Encompasses list` (or `Excludes`) | Now and Proposed side by side, `− Drops: <words>` when given, and `These entries can't be told apart safely, so the list changes as a whole.` |

Order: title, first sentence, then an `Encompasses` group and an `Excludes` group. A group with no change is not shown.

### Tick all, per list (t/3662)

- **Where:** the first line inside the group, directly under its name, its box in line with the row boxes, with a thin `--border-color` rule below it. The name (`legend`) stays `Encompasses` or `Excludes`.
- **Label:** `Tick all`. Accessible name `Tick all Encompasses changes` / `Tick all Excludes changes`.
- **States:** empty when no row in the group is ticked, mixed (`indeterminate`) when some are, checked when all are. It follows ticks made by hand.
- **Click:** empty or mixed ticks every row in the group, removals included; checked clears them. One update; the other group, the title and the first sentence don't change.
- **Off** whenever the row boxes are off (edited text, saving). **Not shown** for a group with one row, which includes a replaced list.
- Count, saved text, warnings and blocks behave as for ticks made by hand. A row at least 44 px high under 640 px.

## Text that will be saved

Always visible, below the changes: title, then the three lines. It starts as the current text and updates with each tick; ticked changes are marked in it. An entry nobody touched stays word for word and in place.

- When a list has more than 5 entries, a quiet note: `Encompasses now has 7 entries.` Saving is still allowed.
- `Edit text` turns the block into a title field and a text box. Once the person types, the checkboxes are off, with `You edited the text. Reset to pick changes again.` and a `Reset to ticked changes` button. Nothing typed is lost without that button.

## Buttons

| State | Primary button | Other | Note beside the button |
|---|---|---|---|
| Nothing ticked, not edited | `Apply changes`, off | `Dismiss` | `Tick a change, or edit the text.` |
| N ticked | `Apply 1 change` / `Apply N changes` | `Dismiss` | |
| Edited by hand, differs from current | `Apply edited text` | `Dismiss` | |
| `pickable: false` | `Apply edited text`, off until edited | `Use proposed text`, `Dismiss` | `The current text isn't in the three-line form, so changes can't be picked one by one.` (or `The proposed text`, by `reason`) |

After applying: `Applied 2 of 5 changes.` and `Left out:` with the unticked changes. A hand-edited save says `Applied your edited text.`

In the three-line-form fallback, the current and proposed texts show side by side (stacked under 640 px) and the box to save starts as the current text. `Use proposed text` copies the proposed text into the box; it saves nothing by itself.

## When Apply is blocked

The button is off and the reason shows beside it (`aria-describedby`). This applies to ticked changes and to hand-edited text.

| The result would | Reason |
|---|---|
| have no `Encompasses` entry | `This would leave Encompasses empty. Keep at least one entry.` |
| have no `Excludes` entry | `This would leave Excludes empty. Keep at least one entry.` |
| lose the three-line form in another way | `The text needs its three lines: the idea, Encompasses, Excludes.` |

Each test applies only when the current text passes it: an idea that was never in the three-line form can still be edited by hand.

## When the idea has changed

Changes are always worked out against the idea as it is now.

- Changed since the debate: `This idea changed after the debate. The changes below compare the new text with the idea as it is now.`
- A tick no longer fits at save: `Not saved. “<entry>” is no longer in the idea. Check your ticks.` The list is worked out again; ticks that still fit stay.

## Header and bulk

- `Approve recommended (N)` becomes **`Add new items (N)`**. It adds only new items the debater proposed; never a change to an existing idea, never a retirement, never a near-copy. It is hidden when N is 0.
- Line under the header, when any rewrite is pending: `Changes to existing ideas are picked one by one on their cards.`
- `Dismiss all` is unchanged.

## Other cards

| Card | Primary | Other | In bulk |
|---|---|---|---|
| New item the debater proposed | as built | `Dismiss` | yes |
| New item with a near-copy (`Very close to an existing item:` and a link) | none | as built, `Dismiss` | no |
| Retirement (`The whole item is retired.`) | `Approve & apply` | `Dismiss` | no |

A reflection with no change shows the debater's summary only.

## Warnings

- Most entries would go: `⚠ The new text drops most of what this idea covers. It stays unless you tick the removal.`

## Add as a new item instead (t/3554, last step)

When a rewrite would replace most of an idea, picking changes helps little. The person can keep the idea as it is and save the new text as its own item.

### When it shows

Only on a pending rewrite that shows the "drops most" warning above (the same test: more than half of the `Encompasses` entries removed). The warning gains a second sentence: `If this is really a different point, add it as a new item instead.`

### Where

In the actions row, after the primary button and before `Dismiss`:

`Apply N changes` · `Add as a new item instead` · `Dismiss`

It is a secondary button, on whether or not anything is ticked. It saves nothing by itself.

### The form

It replaces "Pick the changes", "Text that will be saved" and the actions row. The title, facts line and reason stay.

- Heading `New item`, then `“<current label>” stays as it is.` and where the new item goes: `The new item is filed under it, as a narrower version.`, or, when the current item already has a parent, `The new item is filed beside it, under “<parent label>”.` (t/3623)
- `Title for the new item`: a text field. `Text`: the same text box as `Edit text`.
- Both start with the **person's edited text** if they edited it, otherwise the **proposed title and text**. Ticks are not used.
- Buttons: `Add new item` (primary) · `Back to changes` · `Dismiss`.
- `Back to changes` restores the card as it was, ticks and edits included. What was typed in the form is kept and is there if the form is opened again.
- Focus moves to the title field on opening, and back to `Add as a new item instead` on `Back to changes`.

### When `Add new item` is blocked

The reason shows beside the button, as above.

| Case | Reason |
|---|---|
| Title empty, or the same as the current label (ignore case and outer spaces) | `Give the new item a title of its own.` |
| Text loses the three-line form, or a list is empty (only when the proposed text passes that test) | `The text needs its three lines: the idea, Encompasses, Excludes.` |

The card's evidence and tag checks apply to the new item too. After a refusal the reason shows under the actions, and the button reads `Add anyway (no evidence)` or `Add anyway (different tag)`.

### Near-copy warning

The same check and words as for other new items (`Very close to an existing item:` and a link), against all of the camp's items, the current one included. It runs when the form opens and again when the person leaves a changed field. While it warns, `Add new item` stays on but is not the primary button. If the check can't run: `The new item couldn't be checked against existing ones.`

### What is saved

- The new item is in the camp of the current one. The hierarchy is two levels (t/3623): if the current item has no parent, the new one is its child (`parent_id`, relationship `specializes`); if it has one, the new one is a child of **that parent**, with the current item's `parent_relationship`. Its category is the one its first sentence names, else the current item's.
- The current item's title, text, category and history don't change.
- It is never part of `Add new items (N)`.
- On failure, the usual error block shows and the form keeps the text. Trying again must not make a second item.

### Afterwards

The card is closed and reads: `Added as a new item: <id and title, as a link>. “<current label>” is unchanged.`

## Accessibility

- Each group is a `fieldset` with a `legend`. The checkbox label carries the verb, so nothing is said by colour or sign alone.
- The ticked count is `role="status"`. The saved-text block is not announced on each tick.
- Rows are at least 44 px high under 640 px; the label is part of the hit area.
- Removal style: `--error-bg` behind `--text-primary`; added: `--success-bg`. Text contrast at least 4.5:1 in all 4 themes.
