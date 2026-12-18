# Possibly Aligned tab

Spec for the WHAT tab on a BDI item that lists other camps' items the matcher linked to it. Replaces `aligned-tab.md` (draft 1, t/2514), which called the tab `Aligned`, showed a score column and made it the first and default tab. Tickets: t/2509 (feature), t/2514 (first spec), t/2558 (name, caption, strength; v2 and v2.1), t/2579 (pop-out card), t/2580 (caption wording), t/2581 (PI's changes). Built in #7828, #7908 and #7914. Data rules: `engineering/tech-lead/design/aligned-tab-hld.md`. Status: built and stamped.

**Why it changed.** The rows are links an AI model judged (approved SUPPORTS edges at a confidence of 0.90 or more); hand checks put them at roughly 55 to 83 percent real, and no band above the floor held up (0.95 read 6 of 9). So the tab never claims agreement, never shows a number as a strength, and says plainly that no person checked it.

## 1. Name, place and default

- **Name:** `Possibly Aligned (n)`, `n` the count of cross-camp rows, as the count badge other tabs use. Plain `Possibly Aligned` while loading and at 0.
- **Order in WHAT:** Strongest objection, Possibly Aligned, Knowledge Graph (PI, t/2581 follow-up).
- **Default:** the tab opens selected only when the item has at least one cross-camp row (D-210 b). An item without opens on Strongest objection, and Possibly Aligned stays reachable with its empty state. The default is decided once, when the rows have loaded; the app never switches tabs afterwards; the reader's own pick always wins; a deep link opens the tab even when empty; same-camp-only rows count as none. Switching into the WHAT group from another group follows the same rule. The tab remounts for each item, so open rationales never carry over.

## 2. Caption and strength

- **Caption**, always above the rows, not a tooltip, not dismissible, `--text-secondary`, `--text-sm`: `An AI model judged one item to support the other. Not checked by a person; some of these are not real matches.` It wraps to two lines at 1280 beside the control, which is accepted.
- **No strength column and no number in a row.** Rows are in score order (descending, then label); rank carries the rest. The raw score is not shown anywhere in the rows.

## 3. Rows

- One table, columns **ID | Label | chevron**. No second line under the label (camp and category are not shown; the camp is visible in the ID prefix and in the pop-out card), no provenance line.
- **ID** is a button: mono, `--text-sm`, underlined like the Label; the **Label** is a text button. Either opens the pop-out node card (`WhyNodePopover`, the card a debate reference opens), anchored to the clicked element; below 700px it is the app's bottom sheet; Esc, an outside click or Close dismisses it and focus returns to the clicked element; clicking the same one again closes it. An id that no longer resolves is plain text.
- **Chevron:** a 44x44 button at the end of the row, an SVG about 16px (closed points right, open points down; rotation only, no animation), `--text-secondary`, `--text-primary` on hover and focus, 2px `--focus-ring`. It is the one keyboard toggle for the row: `aria-expanded`, `aria-controls` the rationale row, name `Show rationale for <label>` / `Hide rationale for <label>`. Tab order: ID, Label, chevron. A row with no rationale has no chevron.
- **Whole-row click** (everything except the ID and Label buttons) is a mouse and touch convenience that calls the same toggle; no role, no tab stop; hover tint `--bg-hover`.
- **Rationale row:** full width under its row, the rationale verbatim as a quote block (left rule aligned with the Label text, `--text-secondary`, `--text-sm`), nothing else: no heading, no score, no provenance.
- Rows are about 45px tall at 1280; the header rule runs to the right edge (the chevron column has a header cell with screen-reader text).

## 4. Expand all / Collapse all

One text button (`--accent-text`, `--text-sm`), on the caption's line at the right at 1280 and on its own 44px line under the caption at 390, left-aligned. `Expand all` when any rationale is closed, `Collapse all` when all are open. Shown only when two or more rows have a rationale. It acts on the rows shown (the same-camp group only while it is open). A polite live region says `All rationales shown.` or `All rationales hidden.`

## 5. The same-camp group

Included, collapsed by default, at the bottom under `Same camp (N)` with the note `Agreement within <camp>, not across the divide.`; same columns and behaviour. With no cross-camp rows but some same-camp rows the empty state shows and the group stays closed.

## 6. States

- **Loading:** three skeleton rows, `aria-busy`; the tab has no count meanwhile.
- **Empty** (no caption, nothing to qualify): `No possible match with another camp is recorded for this item.` and `Only links the matcher scored {floor} or higher are listed. Other connections are under Knowledge Graph.` The floor is the selection constant, never hard-coded; Knowledge Graph is a text button that switches tab.
- **Error:** `Could not load the possibly aligned items.` and a `Retry` text button.
- Text buttons (Expand all, Retry, Knowledge Graph, the chevron's hover) use `--accent-text`; `--focus-ring` is for the focus outline only (it measured 3.3:1 as text in bkc).

## 7. 390 and accessibility

Below 640px the table is stacked rows with explicit `role=table/row/columnheader/cell`: line 1 the Label button (wraps, no truncation); line 2 the ID button at the left and the chevron at the right; the rationale row full width under it. The tab strip scrolls sideways and the selected tab and its badge are scrolled into view. Targets are 44px; no horizontal scroll. Text is 4.5:1 in all four themes; nothing relies on colour alone.

## 8. Reserved slot

A region above the table named `Shared statement` is reserved for a later phase (`<AlignedSharedStatement />`, rendering nothing and taking no space now); it needs its own spec if it ships.
