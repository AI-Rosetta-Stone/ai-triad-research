# Reflection review screen (t/3554)

**Last updated:** 2026-12-27  **Author:** Design

Design, 2026-12-27. Decision D-296 (a). Mock-up: `mocks/reflection-review/index.html` (all items made up; add `?theme=light|dark|harvard|bkc`, `&open` to expand everything). Content and rules: Comp-Linguist (t/3542#12, #15). The past-edit review (t/3556) reuses the labels and the before-and-after view.

## One card, top to bottom

1. **Outcome chip** (`Recommended`, `Your call`, `Not now`), **kind chip**, category and id.
2. **Title**: the label; a changed label shows old struck through, arrow, new.
3. **One sentence with the sum in words.** It names the strength, how often the item was used and challenged, and the result.
4. **How this was worked out** (closed): the points, and "The numbers are advice."
5. **Warning**, only when one applies.
6. **Why**: the debater's reason, then each claim and how it fared.
7. **What changes**: one row per entry, `+ Added` or `− Removed`, with the claim that justifies it or `no reason given`.
8. **Full text, current and proposed** (closed): side by side, stacked under 640 px. The proposed side is editable.
9. **Earlier wordings** (closed).
10. Actions.

## Words

| Thing | Words |
|---|---|
| Kinds | `Make more specific`, `Make more general`, `Add a condition`, `Reword`, `New item`, `Retire` |
| Strengths | `Could be slightly improved`, `Missed something`, `Partly wrong`, `Wrong` |
| Record | `used in N debates`, `challenged N times`. Never `held`. |
| Bulk button | `Approve recommended (N)` (replaces `Approve All`) |

## The cases

| Case | Chip | Primary button | Other buttons | In bulk |
|---|---|---|---|---|
| Recommended edit | Recommended | `Approve & apply` | `Add as a new item instead`, `Dismiss` | yes |
| Your call | Your call | none | `Approve & apply`, `Add as a new item instead`, `Dismiss` | no |
| Not now | Not now, quieter card, details closed | none | `Apply anyway`, `Delete the note` | no |
| Replaces most of the item | Your call, even when the points allow it | `Add as a new item instead` | `Replace the item anyway`, `Dismiss` | no |
| An edit the app turned into a new item | Your call, kind `New item` | `Add new item` | `Change the original instead`, `Dismiss` | no |
| A new item the debater proposed | as today, kind `New item` | `Add new item` | `Dismiss` | yes |
| Scope cannot be checked | Your call | none | as Your call; full text opens by itself | no |
| Old debate, no kind or strength | no chips | none | as Your call | no |

**Near-copy.** A new item that is very close to an existing one, whoever proposed it, carries the warning "Very close to an existing item:" with a link to that item. It has no primary button and is not in bulk.

Turned-into-new edits stay out of bulk because too many new ideas is the main risk being watched; revisit after the trial (t/3555, Tech Lead, t/3554#4).

`Retire` uses the Recommended or Your call layout; its change rows are replaced by "The whole item is retired." A reflection with no change shows the debater's summary only, as today.

The other existing blocks (compliance, unsupported evidence, tag check, rephrase toggle, apply errors, enrichment status) keep their present behaviour, between **What changes** and the actions.

## Accessibility

- Added and removed are said in words and a sign, not by colour alone.
- Chips are text. Warnings use `role="note"`.
- Buttons are 44 px high under 640 px.
- Text contrast measured on the mock: at least 4.5:1 in light, dark and harvard; bkc after one fix.

## Scope that cannot be checked

An item with no "Encompasses" list has no size points, so such an edit is never Recommended (Tech Lead, t/3554#4; Comp-Linguist may object).
