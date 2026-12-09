# Debate statements show their own label (S3)

Status: proposed, 2026-12-09 (human report, screenshot `c:\tmp\t1.png`). Owner: Design. Build: DebateWorkspace (renderer).
Problem: the Terms section, the term card ("From turns S3-S4, S7, S24, S26"), the fact-check header, the Why panel and the synthesis all link to statements by label (`S3`). The statements themselves don't show that label, so a reader who follows a link, or wants to know which statement a link meant, can't tell which one is S3 or whether they landed on it.
Cause (mine): `debate-statement-density.md` §5 and `debate-fact-check-card.md` §1 moved the id out of the visible header into a `title`, when the id was only a diagnostics label. Since then the id became the public handle for every statement link (`debate-terms-section.md`, the term card, the synthesis links). This spec reverses that part of both.

## 1. The label

- Every transcript card shows its statement label as the **first item in its header**: `S3`, the existing on-screen label (stored index + 1, `statementId` in `DebateWorkspace.tsx`, `turnLabel` in `glossary/editorLogic.ts`). One source for both, so a link and its target can never disagree.
- Cards that get it: opening and response statements, moderator questions and interventions, fact-check cards, and the collapsed two-line row of an older turn. The Synthesis card keeps its label **Synthesis** (links to it already say `Synthesis`).
- Hidden housekeeping turns have no card and so no label. Their numbers are skipped, which is why labels can jump (`S4`, `S6`); that is correct and needs no explanation.

```
Before:  Safetyist · Response
After:   S3  Safetyist · Response
         S4  Fact check  DISPUTED                  of Skeptic · Response
```

## 2. Look

- `--text-xs`, weight 600, `--text-secondary`, `font-variant-numeric: tabular-nums`. It is a quiet reference, not a heading; the speaker stays the loudest part of the header.
- Fixed `min-width: 2.5em` (room for `S99`), left-aligned, followed by `--sp-2`. The speaker names then line up down the page whatever the number of digits.
- No border or chip. It's text, like the `S` links that point at it, so the eye matches them.
- Contrast: `--text-secondary` on the card background already meets 4.5:1 in harvard, light, dark and bkc (it is the Mentions column colour); no new token.
- The `title` stays and now says `Statement 3` plus the kind (`Statement 3 · Response`) for diagnostics, where it used to carry the bare id.

## 3. Collapsed turns

Line 1 of a collapsed turn is `▸  S3  symbol  Speaker  Kind` (the label sits after the caret, before the symbol). Line 2 (the claim) still aligns with the speaker name, so it indents to match the new label's width. The label is never truncated.

## 4. Landing on a statement from a link

A link that says `S3` has to make it obvious which card is S3.

- The jump scrolls the card to the top of the transcript pane, with the sticky header clearance the pane already uses, and expands it if collapsed.
- It gives the card a **2 px `--focus-ring` outline with 2 px offset**. Amended 2026-12-09 (t/1678#2): there is no timer; the outline stays until focus leaves the card header or another jump happens, the same as `revealClaimCard`. One behaviour for every jump, nothing to special-case for reduced motion. It is not colour alone: the card's `S3` is right at the top edge of the viewport.
- Keyboard focus moves to the card header (`tabindex="-1"`, the header is the focus target) so a screen reader announces `Statement S3, Safetyist, Response`, and the link's Back works as the user expects.
- The link's own `title` / tooltip is `Go to statement S3`, with ` · Safetyist, Response` added only where the link already carries the target (the fact-check header's target link, Why and synthesis links). Terms rows and the term card keep the plain form; no lookup is added for a tooltip. The visible text stays `S3`. (Amended 2026-12-09, t/1678#2.)

## 5. Accessibility

- The header reads `Statement S3 Safetyist Response`: the label is `<span class="stmt-label"><span class="sr-only">Statement </span>S3</span>`. The visible text `S3` is inside the name.
- Not a control, not in the tab order.
- Label order is the DOM order, so the label comes before the speaker for everyone.

## 6. Where else the label must appear

| Place | Today | Change |
|---|---|---|
| Fact-check card header | id in `title` | visible `S4` first, per §1; the `of Skeptic · Response` link may gain `(S3)` after it: `of S3 · Skeptic · Response` |
| Why panel and claim links | `S` links | none; target now labelled |
| Synthesis links, Terms section, term card | `S` links | none; target now labelled |
| Diagnostics window | already shows `S` ids | none |
| Exports (PDF, Markdown) | full text | unchanged; the Markdown brief already says `(statement S12)` |

## 7. Edge cases

- Opening slot states (`thinking…`, `retrying…`, `failed`) get the label too: the label is stable from the moment the slot exists.
- A debate with 100 or more statements: `S100` fits the fixed width; header never wraps because of it.
- 390 px: the label stays on line 1 with the speaker. If the kind label has to wrap, it wraps under the speaker, not under the label.
- Print: the label prints.

## 8. Not in this spec

- Renumbering or stable ids across edits (a debate's transcript doesn't reorder).
- A statement index or jump-to box (the Outline and the Terms section cover navigation).

## 9. Review

Design reviews with 1280 and 390 captures, light plus one of dark or bkc: a statement card, a fact-check card, a collapsed older turn, a landed-on card (outline visible), and the term card's `From turns` links next to the targets.
