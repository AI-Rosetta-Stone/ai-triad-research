# The debate Report, calmer: summary first, depth on request

Status: UX spec, draft 1, 2026-12-18. Owner: Design. Build: DebateWorkspace (tickets under the parent named on the Design ticket). Approved by the PI on 2026-12-18 ("I love the new layout and am fine with change 6", which hides the Well-tested and Cited badges). Builds on `debate-three-views.md` (the Report view and its outline rail), `debate-dispute-tiles.md`, `debate-dispute-row-layout.md` and `debate-why-tab.md`.

Mockup (static, illustrative; the text is copied from the PI's screenshots of the TRACE Act debate): `docs/ux/mocks/report-calmer/report-calmer-1280-390.html`. Where the mockup and this text differ, this text wins (section 7 lists the one difference).

## 1. The problem and the idea

The Report opens with every section expanded: a six-line Conclusions paragraph, a second block that repeats the dispute text, then eight layers per dispute card, 33 Why rows and more. Nothing says where to read first. **The idea: the Report opens on the answer, and every section is a row you can open.** No data, prompt or schema changes: every figure below already exists in today's Report.

## 2. Page structure

Top to bottom: the header (title, `AI-drafted` tag, Sources and More buttons), the source description clamped to 2 lines with `Show more`, the **At a glance** band, then the **section list**. The section order, ids and anchors do not change, and the outline rail keeps listing the Report's sections.

## 3. At a glance (replaces Conclusions and the dispute-tile block)

A `--bg-secondary` card, `--sp-4` padding, no inner box. Contents, in order:

1. Heading `At a glance`.
2. **The conclusions text**, clamped to 3 lines (`-webkit-line-clamp: 3`), and a text button `Read the full conclusions` that expands it in place to the whole text and changes to `Show less` (`aria-expanded`). No clamp and no button when the text already fits.
3. **`Decisive crux`**, a label and the decisive-crux sentence as today, on one labelled line (a muted label column of 112px at 1280; stacked at 390). Omitted when there is none.
4. **One tally strip**: `Stronger case, by dispute:` then four items, each a swatch, the camp name and the count (`Accelerationist 0`, `Safetyist 0`, `Skeptic 0`, `Unresolved 2`); the Unresolved swatch is dashed. The camp name is written, never colour alone. At 390 the camp names may shorten to `Accel.` and `Safety` only if they would wrap; otherwise written in full.

**Removed:** the heading `Which camp made the stronger case (model's assessment)`, the two dispute tiles, and the footnote `(D1, D2) are disputes about beliefs…` (the kind moves onto each dispute card, section 5). The tally figures are the ones the tile legend shows today.

## 4. The section list

Each of the Report's sections (What is disputed, Common ground, Strongest arguments, Why, Cruxes, Open questions, Next moves) becomes a **section row** over its existing body.

- **Row:** a real `<button>` across the whole header line, at least 44px tall: chevron (right when closed, down when open, rotation only, no animation), section name (`--text-md`, semibold), the count in `--text-secondary`, and a one-line teaser in `--text-secondary`, `--text-sm`, truncated with an ellipsis, hidden below 640px. `aria-expanded`, `aria-controls` the body. Rows are separated by 1px `--border-color` rules, no card boxes.
- **Teaser:** the first item's text, clamped to one line. No generated text. A section with no items is not shown (as today).
- **Defaults:** At a glance is always shown. **Desktop open:** What is disputed, Strongest arguments. **Closed:** Common ground, Why, Cruxes, Open questions, Next moves. **Under 640px:** only What is disputed is open. The open state is remembered per section for the page visit (not stored).
- **`Expand all` / `Collapse all`:** one text button above the section list, right-aligned: `Expand all` when any section is closed, `Collapse all` when all are open. It acts on sections only. The inner lists keep their own controls (for example the disputes list's `Open all disputes`, section 5), so the page no longer has two buttons both called `Expand all`.
- **The outline rail and links:** a rail click, a deep link, a `Crux C2 ›` chip, an `N open questions ›` chip or a `Show in transcript` back-link **opens the section it targets**, then scrolls. Scroll-spy keeps highlighting by position.
- **Find in the page:** when a find hit is inside a closed section, that section opens as the hit becomes current, and stays open.
- **Print and export** open every section.

## 5. What is disputed: the dispute card has three tiers

Replace the eight layers of today's card. Each card is a `--bg-secondary` box, 1px border, `--radius-md`.

- **Tier 1, always shown, is the toggle:** one button across the whole top line (`aria-expanded`): the ID (mono, bold), the dispute question (bold), one status pill (today's four states: a camp's stronger case, `Unresolved`, and the others as built), and a chevron. Under the question, one quiet line, `--text-muted`, `--text-xs`: `{Kind}: {gloss}`, built from the kind and gloss strings the card builds today (for example `Beliefs: a question about what is true`).
- **Removed from the card (PI, red boxes on t/2585):** the sentence `A dispute about … resolved via new evidence.` and the `Resolvability` block with its raw value. The data fields are unchanged and are not shown. (t/2585 removes the Resolvability line; this spec removes the sentence with it.)
- **Tier 2, when the card is open:** the two (or three) camp positions side by side at 1280 and stacked at 390, each with a 4px left rule in the camp colour, the camp name in words, its one-paragraph position, and `Show in transcript`.
- **Tier 3, one more disclosure under the positions:** a text button whose label follows the pill: `Why it is unresolved` for an unresolved dispute, `Why {camp} made the stronger case` when a camp won, `Rationale` otherwise. It opens the rationale paragraph in place (`aria-expanded`). Beside it, the existing chips `Crux C2 ›` and `N open question(s) ›` (unchanged behaviour: each opens its section filtered to this dispute).
- **Defaults:** the first dispute's card is open when there are at most two disputes; otherwise all cards are closed. `Open all disputes` / `Close all disputes` (one text button, right of the section row's body heading line) opens or closes every card.
- **390:** the top line wraps: ID and pill on the first line with the chevron at the right, the question below at full width (44px minimum height for the whole top line).

## 6. The other sections

- **Strongest arguments:** keep the camp tabs. Each argument shows its text, then one meta line `Supported by N · Show in transcript` (`--text-secondary`, `--text-sm`). The first 2 per camp are shown, then `Show N more` (the existing capped-list pattern). The intro sentence stays.
- **Why (PI-approved change 6):**
  - The **node title is the link** that opens the node card; the separate `Card` column is removed.
  - **The `Well-tested` and `Cited` badges are not shown.** A node with any other testing level keeps its badge (today that is `Contested`, in the error colour with its text, never colour alone). The section intro changes from `Contested, Well-tested and Cited are the node's historical testing level.` to `A Contested badge marks a node that past debates challenged.` (Comp-Linguist to confirm the sentence; the hiding stays either way.)
  - Within a camp, the nodes are grouped under three subheaders, **Beliefs, Desires, Intentions**, each with its count and a chevron. **Beliefs is open; Desires and Intentions are closed** (the counts remain visible, so nothing is hidden behind a link). A group with more than 5 nodes shows 5 and `Show all N`.
  - The row's `N references` text and its existing expander stay.
- **Common ground, Cruxes, Open questions, Next moves:** unchanged inside their rows (their bodies are as built; t/2586 adds `Research plan` to two of them separately).

## 7. The mockup's one difference

The mockup shows the Why section's other types behind the link `Show Desires (2) and Intentions (4)`. The build uses the closed subheaders of section 6 instead, so the counts stay visible.

## 8. Colour, type, motion, accessibility

- Existing tokens only: `--bg-secondary` for the At a glance card and the dispute boxes, `--border-color` rules, `--accent-text` for text buttons and links, the camp colours for position rules and tally swatches (always with the written name), `--text-secondary` and `--text-muted` for teasers and kind lines. Check all four themes.
- Every disclosure is a real `<button>` with `aria-expanded` and `aria-controls`, keyboard Enter and Space, a 2px `--focus-ring`. No animation on any chevron; nothing moves, so `prefers-reduced-motion` needs no special case.
- At 390 every control is at least 44px tall; no horizontal scroll; the teasers are hidden.
- A screen reader hears the section list as a series of buttons named `{Section}, {count}, collapsed/expanded`.

## 9. Evidence for the stamp

The Report of the TRACE Act debate, or one with the same shape (two disputes, a decisive crux, strongest arguments, a Why section with several nodes), at 1280 and 390, light and dark: (1) the page as it opens; (2) At a glance with the conclusions expanded; (3) one dispute card closed, open, and with its rationale open; (4) Expand all and Collapse all on the section list; (5) a Why section with Beliefs open and Desires closed, a Contested badge visible, and no Well-tested or Cited badge; (6) a rail click into a closed section, and a find hit in a closed section; (7) keyboard: Tab through the section rows, Enter to open, the focus ring. Also a debate with a single dispute and one with five (the default-open rule), and one with no decisive crux.
