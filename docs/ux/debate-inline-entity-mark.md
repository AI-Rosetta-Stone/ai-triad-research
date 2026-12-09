# Inline entity mentions in statement text

Status: proposed, 2026-12-09 (PI, screenshot `c:\tmp\t10.png`: the quoted "2026 Unit 42 Global Incident Response Report" in a statement "should be a link"; build ticket t/1697). Owner: Design. Build: DebateWorkspace (`EntityMentionTerm`, `GlossaryTermView`), after the t/1695 card (`entity-more-info-link.md`).
Today only glossary entries are marked in statement and synthesis text. A registry entity the statement names (an organization, a law, a report) is listed in the Terms section but is plain text where it is read.

## 1. Decision: the same mark as every other defined term

The TL's brief asked for a mark "distinct from the dotted glossary underline". This spec does not do that, on purpose, and says why so it can be overruled:

- `debate-glossary.md` §11.1 already rules that **every defined term in running text (a coined glossary term, an entity-linked term, a vocabulary term) is drawn the same way** and opens the same kind of card, and the card says which kind it is. An entity mention is an entity-linked term; a second mark style would undo the rule the PI asked for on 2026-12-08.
- The PI said the report "should be a link". What the reader needs is the way to the source, and the card now carries it (`More info: {label} ↗`, t/1695). Drawing the mention as a coloured, solid-underlined link would make it look like the camp-name colours and the in-text reference links the statement already has, and would lead the reader off the page on a first click.
- If the PI wants entity mentions to look different, the alternative is a **solid** (not dotted) 2 px underline in `--accent-text` for entities only; it costs one more mark to learn. Recommendation: keep one mark.

So: `.glossary-term-trigger` styling (2 px dotted underline in `--accent-text`, solid on hover and when open; §11.2) applies to an entity mention unchanged.

## 2. What is marked

- Mentions of **approved registry entities** in turn text and in every synthesis section, placed with a **render-time pass** over the statement text using `entityMatchersFor(registry)` (corrected 2026-12-09, Quality on #6439). The mentions the Terms section computes (`lib/debate/entityMentions.ts`, `EntityMention`) carry turns, counts, first turn and synthesis sections but **no character offsets**, so they can't place a mark in a sentence or support the overlap rules in this section. The pass is a second scan, kept cheap: the matchers are built once per registry, the result is memoised per statement text, and it runs only for text on screen. **Owner: DebateWorkspace** (renderer); no change to Debate Engine's `entityMentions.ts` is needed. If a later change adds offsets to the lib scan, the renderer can switch to them without a spec change.
- **The mark covers the entity's name or alias only**, not surrounding punctuation or quotation marks: in `"2026 Unit 42 Global Incident Response Report"` the underline starts at `2026` and ends at `Report`, the quotes stay plain.
- Same word-boundary rules as the glossary matcher.
- **Every occurrence** is marked (as glossary terms are, `debate-glossary.md` §2), at the same 2 px dotted weight.
- **Overlap:** a glossary or vocabulary mark wins over an entity mark on the same text; between two entity matches the longer one wins. Overlapping spans render once.
- Not drawn inside links, `.ref-link` or already-marked text, and not in the speaker header.
- Find hits keep their background and solid 1 px underline; the term's dotted underline stays on top (the §11.2 coexistence rule).

## 3. The card (hover, tap, keyboard)

- The card is the **entity card of t/1695** with the same interaction as a glossary term (`debate-glossary.md` §3): preview on hover or keyboard focus after a short delay (`role="tooltip"`), pinned on click, tap, Enter or Space (non-modal `role="dialog"` named by the entity).
- Content: name, `{type}` and provenance chips, description (with the AI note for an AI-drafted one), the `More info: {label} ↗` row when the entity has a valid ref, `Open entity` and `Close` (and `Edit` for an admin on a glossary-linked term; not on an entity-only mention, which has no glossary entry to edit).
- Loading, failure and `This entity no longer exists` states are the existing ones.
- Tap on touch pins the card; a second tap outside closes it. Opening the More info link leaves the card open.

## 4. Keyboard and screen reader

- The mark is a native `<button type="button" aria-haspopup="dialog" aria-expanded>` whose accessible name is its visible text, as the glossary trigger (`debate-glossary.md` §11.3). It is in the tab order in reading order.
- The entity type is announced from the card, not the button name, so running text reads naturally.
- With many entity mentions in a statement the tab stops multiply. That is the same trade as for glossary terms; do not add a roving tabindex in this spec. Name this in the PR if a statement has more than about ten marks.
- Esc closes a pinned card and returns focus to the mark.

## 5. 390 px

- The mark is inline text, so it keeps the text's size; the **tap target is the text's own box** (a mark inside a paragraph cannot be 44 px high without breaking the line spacing). To make taps reliable, the trigger gets `padding-block: 0.25em` and a matching negative margin so its hit area grows without moving lines.
- The card is full width as the glossary card is at 390; the More info row is at least 44 px high.
- A mark that wraps across two lines stays one button.

## 6. Edge cases

- The statement text is the **Brief** or the **Full** text: each is scanned by the render-time pass (§2) on its own text, so a Brief paraphrase gets marks for whatever entity names it contains and none for names it leaves out.
- A mention inside a quoted, linked or code span is not marked.
- A registry lookup that has not finished: no marks yet; they appear when the registry arrives, without moving the text (an underline does not change layout).
- An entity that is also a coined term in the debate's own glossary: the glossary mark wins (it is that entry's card, which already shows the entity card for an entity-linked term).
- Counts in the Terms section are unchanged.

## 7. Review

Design reviews with 1280 and 390 captures, light plus one of dark or bkc: the PI's example (a quoted report title with the underline inside the quotes and the quotes plain); a statement with a glossary term and an entity side by side; the card pinned from a mark, with its More info link; an overlap (glossary over entity) drawn once; a mark inside a find match; the focus ring on a mark.
