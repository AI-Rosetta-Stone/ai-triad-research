# Conclusions card: dispute tiles with always-shown descriptions

Status: proposed, 2026-12-10 (PI request, screenshots `c:\tmp\t7.png` and `c:\tmp\t8.png`; t/1814, spec ticket t/1815; build t/1816, DebateWorkspace). Builds on `debate-statement-label.md` (the `Dispute D1` segments, t/1757) and `debate-dispute-card-round2.md`. Changes the `OutcomeStrip` in the Conclusions card of the Report view.

Problem: each dispute's question is a hover tooltip. It hides on touch, it clips at the panel edge (`t8.png`), and the strip is a row of coloured bars with no words. The PI wants the description always shown and the `Disputes` label gone.

Mockups (static, harvard and dark tokens; the real build uses the app's own tokens): `/api/attachments/t1815-mock-1280-light-4.png`, `t1815-mock-1280-dark-6.png`, `t1815-mock-390-light-4.png`.

## 1. What the reader sees

The strip becomes a **row of small cards**, one per dispute, each with a coloured header and the question under it:

```
Which camp made the stronger case (model's assessment)
+--------------+ +--------------+ +--------------+ +- - - - - - - +
| Dispute D1   | | Dispute D2   | | Dispute D3   | | Dispute D4   |   <- header band, camp colour
+--------------+ +--------------+ +--------------+ + - - - - - - - +
| Whether the  | | Whether      | | Whether      | | Whether any  |
| federal ...  | | countable .. | | transfer...  | | new artist.. |   <- the whole question
|              | |              | |              | |              |
+--------------+ +--------------+ +--------------+ +- - - - - - - +
Accelerationist 0   Safetyist 1   Skeptic 2   Unresolved 1             <- legend, as today
(D3, D4) are disputes about beliefs which can be resolved via new evidence
(D1) is a dispute about desires which ...                              <- settle sentences, as today
```

## 2. The `Disputes` label and the lead line

- The `Disputes` h4 **goes**.
- `Which camp made the stronger case (model's assessment)` **stays and becomes the section's lead**, in the removed h4's style (`--text-md`, weight 600, one line, wrapping at 390). It explains what the colours mean, which the cards need; there is no other heading.

## 3. The card

- **Shape:** `--bg-surface` body, 1 px `--border-color`, `--radius-md`, overflow hidden; no shadow (the Conclusions card around it is already a panel).
- **Header band:** the camp colour as today (the winning camp's token), the label `Dispute D1` in the existing mono style, weight 700, `--text-sm`, white on the colour in light themes and the dark ink on the lighter camp tokens in dark (the same pairs the strip uses today; contrast is measured per theme as for the strip). Padding 7 px 12 px.
- **Unresolved or no verdict:** a **dashed** 1 px border all round and a **transparent** header with a dashed rule under the label (no fill), exactly the strip's dashed treatment carried onto the card. Same body.
- **Body:** the dispute's question text, `--text-sm`, weight 400, line height 1.45, `--text-primary`, padding 10 px 12 px 12 px. **No tooltip** (the `title` is removed; nothing hides on hover any more).
- **No clamp and no `Read more`** (the human asked for none on the Conclusions card, t/1813): the whole question is shown, wrapping. The longest questions run to about 7 lines in a 220 px column; that is the cost of always-shown text, and the equal-height rule below keeps the row tidy.
- Cards in a row have equal width and take the height of the tallest, so the headers line up and the bottoms align.

## 4. Layout and counts

- A **grid**: `repeat(auto-fill, minmax(220px, 1fr))`, 12 px gap. Equal column widths at every count, so a final short row keeps the same card width (`t1815-mock-1280-dark-6.png`: four, then two).
- 1 dispute: one card at a single column's width, left-aligned (not stretched across the panel). 2 to 4: one row at 1280. 5 and 6: two rows (4 + 1 or 2, left-aligned). More than 6 keeps wrapping; the grid needs no change.
- **Under 640 px:** one column, full width; each card keeps its header band and shows the whole question (`t1815-mock-390-light-4.png`).
- The **legend** (counts per camp, `Unresolved`) and the **settle sentences** stay below the cards unchanged. The card's colour is the camp's, the legend names it, and the D ids in the settle sentences stay links to the dispute cards under `What is disputed`.

## 5. Dark theme

The same structure on `--bg-secondary` and `--border-color` of the dark theme; the header bands use the lighter dark-theme camp tokens with dark text (see the mockup); the dashed card uses `--text-secondary` for the dashed rule so it still reads against the dark panel. bkc and harvard follow their tokens; no new colour is introduced.

## 6. Reading order, keyboard and screen readers

- The cards are an **ordered list** (`ol`, one `li` per dispute) labelled by the lead line (`aria-labelledby`), so a screen reader says "list, 4 items".
- Each item reads, in order: `Dispute D1` and a visually hidden verdict (`, Skeptic stronger` / `, unresolved`) as the header's text (the colour alone never carries the verdict), then the question as plain text. Then D2, and so on; then the legend; then the settle sentences.
- The cards themselves are **not interactive** (no tooltip, no link, no button): they add no tab stops. A reader who wants the full dispute uses the settle sentences' D links or the `What is disputed` section.
- All the text is visible and in the DOM, so a screen reader and Find read it whole; nothing needs opening.
- No `title` attribute and no hover-only content anywhere on the card.

## 7. Not in this spec

- Making a card a link, or moving the verdict wording onto the card (the colour, the hidden text and the legend carry it).
- The `What is disputed` cards (see `debate-dispute-card-round2.md`) and the settle sentences (t/1757).
- Changing the order of the disputes (still D1 to Dn).

## 8. Review

1280 and 390 captures, harvard plus dark: one, two, four and six disputes; a short and a long question side by side (equal heights); the unresolved dashed card; the card beside the legend and settle sentences; a Find match inside a question; keyboard Tab (the cards add no stops) and a screen-reader pass on the list.
