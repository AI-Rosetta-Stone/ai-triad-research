# Debate: round headings in the transcript body

Ticket: t/2336 (child of t/2252, round titles; the outline side is t/2253, #7644). Status: UX spec, draft 1. Author: Design. For Rosetta Stone. Not built.

Problem: the outline now shows `Round N: Title`, but the rail has room for about nine characters of the title at 1280 and the body shows no round boundary at all. A round title is only readable in a tooltip. The body should show it where the round starts.

## 1. What is shown

One heading at the start of each round, above the round's first statement card:

`Round 2: Who bears the cost`

- Text: exactly the string the outline shows (`Round {n}: {title}`), from the same source (`roundTitleMap.ts`, keyed by the round's first entry id), so the two cannot disagree. Plain text: no glossary marks, no links, no markdown (the title is model text).
- A round with no stored title shows `Round {n}` alone, but only in a debate that has at least one stored title. A debate with **no** stored titles (an old debate, a failed or disabled pass, a hosted debate before the pass ran) shows no round headings at all: a bare `Round 1 ... Round 5` adds nothing the outline does not already say.
- Order on the page: the phase hairline `Cross-Examination` first (unchanged), then the `Round 1` heading, then the cards. The heading is never placed above a phase hairline.

## 2. Look

The heading is one level below the phase hairline, so it must be quieter in structure and different in form, not another centred rule:

- Left aligned, no rules either side (the hairline is centred with a line each side; two of those in a row would read as one level).
- Sentence case, as written (the hairline is uppercase).
- `--text-sm` (0.8125rem), weight 600, `--text-secondary`. No colour bar, no camp colour (cards own the camp colour).
- Spacing: `margin: var(--sp-5) 0 var(--sp-2)` (more above than below, so it binds to the cards that follow), and the first round's heading sits under the hairline's own margin without doubling it.
- Wraps at any width, never truncated (titles are at most 55 characters, so two lines at 390 at most).
- Not interactive: no button, no hover state, no tap target needed.
- Theme: tokens only; check `--text-secondary` on the page surface at AA in all four themes (it is the existing secondary text colour).

## 3. Where and when

- Views: Brief and Transcript (both render the transcript column). Not in Report, How, Terms.
- Statement, Why and How modes: the same. Collapsed cards (Brief): the heading stays visible between collapsed cards; it is outside the card and is the skeleton of a collapsed list.
- Find-in-page: the heading is not part of the transcript text and is not counted or highlighted.
- When titles arrive (they are written once, after the first synthesis): the headings appear into a transcript the reader may be reading. Content must not jump: hold the scroll anchor the way `holdScrollAnchor` does for t/2157, so what the reader is looking at stays put.
- Exports (file, share, print) are not changed here; say so on the ticket if they should include headings.

## 4. The outline and the heading

The outline scrolls to a round's first entry id today. With a heading above that card, scrolling to the card would hide the heading under the top of the viewport. Rule: for a round that has a heading, the outline's target is the heading (it carries `data-round-heading-for={firstEntryId}`), and the scroll-spy's current-round position uses the heading's top, so the highlighted outline row switches when the heading reaches the reading line, not when its first card does. Rounds without a heading keep the first entry as the target.

## 5. Accessibility

- A real heading element, one level below the view's nearest heading (the builder checks the page's level order; if the transcript column has no heading above it, use the level that follows the debate title). Screen reader users can then move round to round by heading, which the card list does not allow.
- Nothing is announced when headings appear (no live region).
- Contrast and the 12 px/13 px sizes follow the design system minimums.

## 6. 390 px

The heading is a block of text under the same side padding as the cards; no layout change; wraps to two lines for a long title. The outline sheet's own behaviour (wrapping rows) is t/2253.

## 7. What needs `Approved (Design):` at build time

Packed or real-app captures at 1280 and 390, light and dark: the `Cross-Examination` hairline followed by the `Round 1` heading; a mixed debate with a long title and a round with no title; a debate with no stored titles (no headings); Brief with collapsed cards showing the headings between them; the outline click landing with the heading visible; the scroll anchor holding when titles arrive (a short screen recording or two shots). Keyboard: heading navigation is a screen reader step I cannot capture; say what was tested.
