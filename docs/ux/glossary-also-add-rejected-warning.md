# Glossary editor: "Also add" warns when the name matches a rejected entity

Ticket: t/1783 (child of t/1777; asked by the TL, low priority, needed before t/1775's first batch that rejects entities). Build: DebateWorkspace. Data: `rejectedNameMatches(surfaces, entities)` from `lib/linkTargets` (#6547); the editor fetches the full records of its matches with `api.getEntity` for the reason and the day (t/1783#2). Builds on the Also add design in `docs/design/t1616-glossary-link-kinds-hld.md` and the in-place refusals of `AlsoAddPanel.tsx`.

Rule: this is a **warning, never a block**. The admin can always continue.

## 1. When it applies

- Only when **Also add is ticked and the kind is `Entity`** (rejected status exists for entities only; Organization and Vocabulary term skip the check).
- It runs when the admin presses **Save**, not while typing: the check needs the entity list and the matches' records, and a warning that flickers as the name is typed is noise. No match: the save proceeds exactly as today, with no extra step.
- While the check runs the Save button shows its busy state (`Saving…`); nothing else changes. If the check itself fails (the list or a record cannot be fetched), the save proceeds and the failure is logged as a WARN; the warning is advice, so it must never block the add.
- The surfaces checked are the term and each alias the editor holds for the new entity. One rejected entity matched by two surfaces is **one** match.

## 2. Where it appears: an inline step in the editor, above the footer buttons

Not a second dialog (a dialog over the editor dialog loses the typed text's context and doubles the focus traps). The editor stays as it is; the **footer area is replaced by a warning block** and the Save button is not shown until the admin chooses.

```
+------------------------------------------------------------+
| ...the editor as the admin left it (text kept)...           |
+------------------------------------------------------------+
| ⚠ A rejected entity has this name                           |
|   Smith · ent-900                                           |
|   Rejected 9 Dec 2026: a bare surname.                      |
|                                                             |
|   You can still add it. Check that it is a fuller or        |
|   correctly typed entity, not the same one again.           |
|                                                             |
|            [ Back to the editor ]   [ Add anyway ]          |
+------------------------------------------------------------+
```

## 3. What each match shows

One list item per rejected entity, in the order `rejectedNameMatches` returns them:

1. **Name**, weight 600, then the entity id in `--text-xs` mono after a dot (`Smith · ent-900`), so the admin can tell two rejected entities with the same name apart.
2. **`Rejected {day}: {reason}.`**: the day as `9 Dec 2026` (never the raw `YYYY-MM-DD`), the reason verbatim. A missing reason reads `No reason was recorded.`; a missing day reads `Rejected (date not recorded):`.
3. **`Matched your term "{surface}" (an alias of {name}).`** only when the match was on an **alias**. In the data (`RejectedMatch`), `surface` is the new term's spelling and `matched` is the rejected record's own name or alias as stored: show this line when `matched` is not the entity's `name`; omit it when `matched` is the name, whatever the case the term was typed in (`smith` matching `Smith` is a name hit, no line).

The heading is `A rejected entity has this name` for one match, `{N} rejected entities match this name` for several. The advice sentence follows the list once, not per match.

## 4. The buttons

- **`Back to the editor`** (the default, filled button): closes the warning, restores the Save button, nothing was written, the typed text and ticks are kept. Esc does the same.
- **`Add anyway`** (secondary): runs the add and the save exactly as if there had been no warning.

The TL's Continue / Cancel map to `Add anyway` / `Back to the editor`: `Cancel` is ambiguous here (cancel the editor, or the add?), and `Continue` hides that the entity goes live at once.

## 5. Multi-match

- Up to **3** matches are listed. More: the first 3, then a text button `Show all {N}` (`aria-expanded`), which lists the rest in place. One pair of buttons covers all of them; there is no per-match decision.
- A long reason wraps; it is never truncated (it is the point of the warning).

## 6. Focus and announcement

- When the block appears, **focus moves to its heading** (`tabindex="-1"`); the block is `role="group"` labelled by the heading, and its text is announced by moving focus (no live region is needed; do not also use `role="alert"`, which would read it twice).
- Tab order: heading, `Show all` (when present), `Back to the editor`, `Add anyway`.
- `Back to the editor`, or Esc, returns focus to the Save button. `Add anyway` follows the normal save: the existing busy state and the existing success or refusal handling.
- While the block is open the form behind it is `inert`, so the warning cannot go stale: any change needs `Back to the editor` first, and the next Save re-checks.

## 7. 390

The block is full width inside the editor; the buttons stack, `Back to the editor` on top, both 44 px high. The editor scrolls so the block's heading is in view when it appears. No horizontal scroll.

## 8. Not in this spec

- Blocking an add, or a role-based override.
- Warning on Organization and Vocabulary additions (no rejected status there).
- Showing the rejecting role, a link to the rejected record, or an undo-rejection action.
- Anonymous or signed-out users: Also add is already unavailable to them.

## 9. Review

Design reviews 1280 and 390 captures: no match (Save goes straight through); one match; an alias match; no reason and no date recorded; four matches with `Show all`; Back and Add anyway; a failed check (the add proceeds). Plus the WARN log line for the failed check.
