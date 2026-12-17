# Aligned tab

Spec for the first and default WHAT tab on a BDI item: the other camps' items it agrees with. Tickets: t/2509 (feature), t/2514 (this spec). Data rules and architecture: `engineering/tech-lead/design/aligned-tab-hld.md`. Status: accepted by Tech Lead (p/18#615).

## 1. Table and columns

- One table: **ID | Label | Alignment**, plus a last, header-less **How** cell. A visually hidden caption reads `Items in other camps that agree with <label>`.
- Order: score descending, then label (HLD). No user sorting in v1, so the column headers are plain text, not buttons.
- **ID cell:** the node id, mono, `--text-sm`.
- **Label cell:** the label as a text button, with a secondary line `<Camp> · <Category>` in `--text-secondary`, `--text-xs`. The camp is in words, never colour alone.
- **Alignment cell:** the number alone, two decimals (`0.92`), right-aligned, `font-variant-numeric: tabular-nums`. No bar and no word. A bar scaled from the floor to 1.0 exaggerates small differences, a bar from 0 makes every row look full, and a word ("Strong") invents a boundary the data does not have. The header has a small info button: `Confidence of the approved link between the two items, from {floor} to 1 (the floor is the selection constant, currently 0.90, t/2515). It is not the probability that people agree.` (tooltip on hover and focus, and the same text as `aria-describedby`).

## 2. Click to the BDI card

- Inline, the #7806 pattern. Never navigate: the user keeps their place and the list.
- The Label button is the one tab stop. Its name is `Open node: <label> (<id>)`, with `aria-expanded` and `aria-controls`. Clicking the ID cell does the same, as a mouse and touch convenience only (not a second tab stop, not a button role).
- The card opens in a full-width row directly under its row and reuses the existing BDI card (the one `NodeAnchorRow` opens). Esc closes it and returns focus to the Label button. Opening another card does not close this one.
- If the id no longer resolves, the row text is `<id> (unknown node)` and the button is disabled, with no card.

## 3. The "how" (the rationale)

- A **How** text button with a chevron at the end of the row (`aria-expanded`, `aria-controls`). It opens a full-width row above the node card if both are open.
- Content: the rationale verbatim, as a quote block (`--text-secondary`, left rule), then one muted line: `Linked in both directions` (when `mutual`) or `Link from this item` / `Link to this item` (by `direction`), plus `Approved link, score 0.92`.
- Collapsed by default. If there is no rationale, the How button is not rendered.

## 4. The same-camp group

- Included, collapsed by default, at the bottom, under a labelled disclosure `Same camp (N)`. When open it shows the note `Agreement within <camp>, not across the divide.`
- The same columns and behaviour. Separated by a rule and a `--sp-4` gap, not by a different table style.
- With no cross-camp rows but some same-camp rows: show the empty state and keep the group collapsed beneath it. Never open it automatically.

## 5. States

- **Loading:** three skeleton rows, `aria-busy=true` on the region.
- **Empty (the common case, about 63% of items at the 0.90 floor, t/2515):** two plain lines, no apology, no "yet", no exclamation mark. Line 1 (`--text-primary`): `No close agreement with another camp is recorded for this item.` Line 2 (`--text-secondary`): `Only approved links scoring {floor} or higher count as agreement. Other connections are under Knowledge Graph.` where **Knowledge Graph** is a text button that switches to that tab, the only action. The floor in the copy comes from the same constant the selection uses, never a hard-coded number. Left-aligned at the table's size, no illustration. The tab stays the default even when empty and the app never switches tabs for the user. Nothing flashes: skeleton while loading, then the result, with no intermediate empty frame.
- **Error:** `Could not load the aligned items.` with a `Retry` text button. The table is not shown.
- **Tab label:** `Aligned (n)` where `n` is the cross-camp row count (`rows.filter(r => !r.sameCamp).length`, computed on the client). Plain `Aligned` while loading and when `n` is 0, never `(0)`.

## 6. 390px and accessibility

- Below 640px the table is stacked rows: line 1 is the Label button (wraps, no truncation); line 2 is `ID · 0.92` with the How button at the right. Use CSS grid, and keep explicit `role=table/row/columnheader/cell` on the elements, because `display: block` drops table semantics in some screen readers. The header row is visually hidden at that width but stays in the accessibility tree.
- Row tap targets are at least 44px; Label and How are each at least 44px tall. No horizontal scroll.
- `--text-primary` for the label, `--text-secondary` for the secondary line, a 2px `--focus-ring` everywhere. Check all four themes.

## 7. Reserved slot: a shared statement (phase 2)

- Above the table: a region named `Shared statement`, rendered only when a statement exists. v1 renders nothing there and takes no space. Build it as `<AlignedSharedStatement item={…} />` returning null, so phase 2 has a seam with no layout change.
- If phase 2 ships it gets its own spec. Placeholder intent only: a quote block with an `AI-drafted` provenance label and links to the two items it was checked against.

## 8. Evidence for the stamp

Real data at 1280 and 390, light and dark: (1) an item with several cross-camp rows; (2) the empty item; (3) an item with same-camp rows, the group collapsed and open; (4) the How row and the node card open together; (5) the loading and error states; (6) the 390 stacked layout with a long label; (7) keyboard: Tab order, Enter to open, Esc to close with focus returned. Plus a DOM line for the table roles at 390 and the Label button's name.
