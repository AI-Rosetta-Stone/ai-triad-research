# Defined terms are marked wherever debate prose appears: the rule

Status: proposed, 2026-12-10 (PI request on t/1820, screenshot `c:\tmp\t11.png`: `merged design` unmarked in a dispute question; rule ticket t/1822; build t/1823, DebateWorkspace 2). Input: the audit on t/1820#3. Builds on `debate-glossary.md` §2, §3 and §11 (the mark and the card) and `debate-inline-entity-mark.md` (entity marks use the same machinery). This file decides only **where a mark applies, where it does not and what stands in, and how the card behaves wherever it opens**.

## 1. The rule in one line

**A defined term is marked wherever the debate shows prose that a reader reads, and nowhere that the text is the label of a control or a tooltip.** One mark, one card, everywhere.

## 2. One mark

The existing mark, unchanged (`debate-glossary.md` §11): 2 px dotted underline in `--accent-text`, the text keeps its own colour, solid on hover and while the card is open. A coined term, an entity-linked term and a Vocabulary term look the same (the card says which). Every surface uses the one component (`GlossaryTermView` through `CampText`); no surface draws its own underline. A find match keeps its background and its solid underline, the term's dotted underline stays on top, as today.

## 3. Every occurrence, not the first

**Mark every occurrence** of a term in a block of prose; the longest match wins and marks never nest (as today). Reasons: a reader who meets the term in the fourth sentence should not have to hunt for the first one to get its card; each dispute card, tile, position and statement is read on its own, so "first in the block" would leave most cards with one mark at most; and it is what the transcript already does, so no surface regresses. The dotted underline is quiet enough that a term used three times in a paragraph stays readable.

## 4. Prose is marked: the surfaces

Marked, with the text outside any interactive host. This list is the surface list the build pins with a test (each row = one component).

- Conclusions: bottom line (whole, t/1813), decisive crux, **the dispute tiles' questions** (t/1815).
- What is disputed: **the dispute question**, camp positions, the stronger-reason line; the BDI sentence and the verdict pill are labels (§5).
- Common ground, Strongest arguments, **Report > Why** (the reference text), Cruxes, Open questions (the question text), Next moves.
- **Brief**, both forms: the structured claim and points (they are prose; today they mark only while Find is active) and the old `brief` string.
- Transcript statements (the body), **the collapsed turn's claim line** (§6), a statement's **Why** and **How** tabs (BDI grounding, plan, moves, assumptions, claims) and the Lineage row's `Matched in the statement` quote (debate text outside a control).
- **Fact checks** (the claim, the verdict text) and the concluding sections of a synthesis.
- A diagnostics item's **debate-derived** text in the How (details) views (the Topic Scope fields, the data it shows). Fixed help text and intro lines in those views are UI copy, not debate text, and are not marked. The **Theory and Mechanisms page is static documentation, not debate text, and is not marked.**

## 5. What is not marked, and what stands in

A mark is a control (it opens a card), so it cannot live inside another control, and it does not belong in a label. Where a mark is not drawn, the term is **plain text** (no dotted underline, no half-mark that does nothing), and the reader reaches the definition in the Terms view or on the same words in the prose of the open card.

| Where | Not marked because | Stands in |
|---|---|---|
| Chips and verdict pills, the BDI sentence's layer word, camp badges | labels, short, often a control | plain text |
| Outline items, section headings, tab labels, breadcrumb crumbs, the dispute header's `D1` | labels of controls; a mark in a heading adds noise | plain text; the section's prose marks |
| Any text inside a `<button>`, `<a>`, `<label>` or a menu item | interactive hosts cannot hold a second control (button in button) | restructure the host (§6) or plain text |
| Tooltips and native `title` text (turn-symbol tooltips, the strip tile tooltip) | a tooltip cannot contain a tooltip; `title` cannot hold markup | the tile's description becomes visible text (t/1815), so its terms mark there; other tooltips stay plain |
| The term card's own definition and the Terms list's definition column | a card inside a card; text-only on purpose (Second Opinion condition 6) | plain text, as built; this rule does **not** change it |
| A Vocabulary row's summary and source sentence (inside the row's toggle button) | labels in a control | plain text |
| A Vocabulary entry's dictionary definition and a Lineage popover's entry summary or example | definitions inside a card, like the term card | plain text |
| Edit / editor fields, code and monospace ids | not reading prose | plain |

## 6. Hosts that hold prose: the delegated toggle

Two prose surfaces sit inside a click-to-toggle host and are the PI's case: **the dispute question** (the header toggles the card) and **the collapsed turn's claim** (the header toggles the statement). Marking them without button-in-button:

- The prose is **outside the button**. The row has a **small toggle button** (the caret, with the id: `▾ D1`) that carries `aria-expanded`, `aria-controls` and the accessible name `Expand D1` or `Collapse D1`, and is the keyboard and screen-reader control. The question (or claim) is plain text beside it, marked.
- **Mouse users keep click-anywhere:** a click on the row toggles it, **except** a click on a term mark (it opens the card and does not bubble to the toggle) or on another control. Keyboard users use the caret button (Enter, Space), as they do today.
- The row keeps its hover cue and `cursor: pointer` on the non-text parts; text stays selectable. **A click that ends a text selection does not toggle the row** (the selection is not empty, `window.getSelection().toString() !== ''` at click time), so dragging to copy a question never collapses it; a test pins it.

Other toggles whose text is a **label** (Why-node rows, Vocabulary rows, group headings) are not restructured: §5, plain text.

A claim that is clamped (the `is-long` case) may cut a term mid-mark; the visible part still opens the card. Nothing needs special handling.

## 7. The card, wherever it opens

The card is the one of `debate-glossary.md` §3 (preview on hover or focus after 300 ms, pinned on click, tap, Enter or Space; content: name, the kind chip, the definition, `Open term`, and the shared close control on a phone, §7). On every surface the same card, with these guarantees:

- **Never clipped.** The card is placed against the **visible area**, not the box of its container: above the term, flipped below when there is no room, shifted horizontally to stay inside the visible scroll area and the viewport with an 8 px margin (the scrollbar gutter is not visible area; the `useCardPlacement` fix of #6500). It is drawn **in a portal outside any `overflow: hidden` ancestor** (a tile, a clamped claim, a card, the outline rail). Width `min(320px, 100vw - 16px)`, max height `60vh`, the content scrolls inside.
- **Phone:** tap pins it (no hover preview on touch), full width, with the **shared × close control** (`shared/CloseX`, t/1825) in the card's top right corner, `aria-label="Close"`, 44 px target. **No text `Close` button on any tooltip or card** (the PI's ask, t/1824); this replaces the `Close` button of `debate-glossary.md` §3 and `debate-inline-entity-mark.md` §4. **Amended (t/1823, after the capture review): a pinned card has the shared × at every width**, as the node card does (t/1826), because Esc and an outside click are not discoverable; Esc and an outside click still close it too. A hover or focus **preview** has no ×. Wherever a card has a close control, it is that ×.
- **Keyboard:** focus on a mark previews it; Enter or Space pins it; Esc closes and returns focus to the mark; Tab from a pinned card's mark enters the card.
- A preview closes when the pointer leaves both the term and the card, on blur, on Esc, and when the page scrolls the term out of view.
- The mark's accessible name is its visible text; `aria-haspopup="dialog"` as built.
- **Many marks, many tab stops** is the accepted trade of `debate-inline-entity-mark.md` §3; no roving tabindex.

## 8. Not in this spec

- Changing what a card contains, or marking terms inside a card.
- New matching rules (the matcher, aliases, the Vocabulary scope stay as built; t/1823 turns marking on and restructures two hosts; it adds no matcher).
- Marking in the exports.

## 9. Review

Captures at 1280 and 390 in harvard plus one of dark or bkc, on the t11 debate (`b6fd58f0`): `merged design` marked in the D1 question (click the mark: the card opens and the dispute does not toggle; click the row: it toggles; keyboard: the caret toggles), in a tile, a position, Common ground, Why, Cruxes, Next moves, the structured Brief, a collapsed claim, a statement's Why and How tabs; a fact check; a term in a chip and an outline label **not** marked; a card near the top, the right edge and over a clamped claim, never clipped; the 390 pinned card with the × control; a drag-selection of a question that does not toggle the row. Plus the test that pins the surface list of §4 and a Find match inside a marked term.
