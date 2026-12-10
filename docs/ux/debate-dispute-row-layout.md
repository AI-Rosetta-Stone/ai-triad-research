# Dispute row: the verdict lives on the winning position, and the reason is a popover
n> Superseded in part by `debate-dispute-card-round2.md` (t/1801 items 5 to 7, 2026-12-10): §3 and §4 below (the `Stronger ▾` pill and its popover) are replaced by an always-visible reason line, and the type chip and `about` line of §1 and §2 are folded into a sentence.

Status: proposed, 2026-12-09 (human report, screenshot `c:\tmp\t3.png`). Owner: Design. Build: DebateWorkspace (renderer). Amends `debate-synthesis-v2.md` §6 (dispute card) and the t/1154 row.
Problem: in an open "What is still contested" row the answer to "who won, and why" is spread over three places: a `Safetyist stronger` chip in the header, an `about what matters more` line under the chips, and a `Why: the Safetyist's argument had fewer logical gaps` line above the positions. The reader has to join them to the Safetyist column below.

## 1. What changes (open row)

```
Before
  ▾ D1  Whether a forecast harm with no recorded incident justifies limits ...
        [Values] [Safetyist stronger]
        about what matters more
        Why: the Safetyist's argument had fewer logical gaps.
        ( Accelerationist )   ( Safetyist )   ( Skeptic )
        stance ...            stance ...      stance ...

After
  ▾ D1  Whether a forecast harm with no recorded incident justifies limits ...
        [Values]  about what matters more
        ( Accelerationist )   ( Safetyist · Stronger ▾ )   ( Skeptic )
        stance ...            stance ...                    stance ...
                              ┌ Why the Safetyist's argument was stronger ┐
                              │ Its argument had fewer logical gaps.      │   (popover, on click)
                              └───────────────────────────────────────────┘
```

## 2. Qualifier beside the type chip

- The qualifier (`about what matters more`, from `bdi_layer`, `debate-synthesis-v2.md` §6) goes on the **same line as the type chip**, after it: `[Values]  about what matters more`. The chip first, then the phrase, so it reads `Values about what matters more`.
  - Interpretation note: the report says "to the left of" but its example reads chip first, then phrase; this spec follows the example. If the human meant the phrase before the chip, it is a one-line order swap.
- Phrase: `--text-sm`, `--text-secondary`, normal weight, baseline-aligned with the chip, `--sp-2` gap. It wraps under the chip's line only if the width runs out (390 px: phrase may wrap to a second line at the chip's left edge, never alone to the right).
- It shows in the **collapsed** row too, in the same place (it is short and describes the question, not the answer).
- When there is no type chip: the phrase stands alone on that line. No qualifier: nothing.

## 3. The verdict moves onto the winning position

- In an **open** row with a camp verdict, the verdict chip (`Safetyist stronger`) is removed from the header. The winning position's own camp pill carries it: the pill text becomes **`Safetyist · Stronger`**, in the camp's colour, with a solid (filled) camp-tint background instead of the no-fill style the other pills keep. Lightness and a text word, so it isn't colour alone; no icon is needed, and a `★` is not used.
- The other pills are unchanged. Exactly one pill carries `Stronger`.
- The pill with `Stronger` is a **button** (see §4) and shows a `▾` after the word. The other pills are not controls.
- **Collapsed row:** the positions aren't visible, so the header **keeps the verdict chip** (`Safetyist stronger`). That makes the rule: the verdict is shown once, on the winning position when positions are visible, otherwise in the header chip.
- **Unresolved and No verdict** (`v.kind` is not `camp`): no position can carry it, so the header chip (`Unresolved`, `No verdict`) stays in both states, as today.
- The outcome strip at the top of the synthesis is unchanged.

## 4. Why is a popover on that pill

- The `Why: …` line is removed from the row body. Its text appears in a **popover opened from the `Safetyist · Stronger` pill**.
- Popover (`design-system.md` §Popover): anchored under the pill, `max-width: 28rem`, `--bg-primary` card with the standard border and shadow, `--text-sm`. Click outside or `Esc` closes it; focus returns to the pill.
- Heading line: `Why the Safetyist's argument was stronger` (`--text-sm`, weight 600; the camp name in its colour via `CampText`). Body: the reason sentence from `criterion` through the same constant table as before (`d.why`), without the `Why: the Safetyist's` prefix: `Its argument had fewer logical gaps.` (the builder keeps one string; the popover heading supplies the subject).
- The pill is a native `<button aria-expanded aria-haspopup="dialog" aria-controls>`; the popover is `role="dialog"` with `aria-labelledby` its heading. It is non-modal: no focus trap, no backdrop. Tab moves on and closes it.
- It opens on click and on Enter/Space. Not on hover (touch and keyboard parity).
- **Under 640 px** it is a bottom sheet, not an anchored popover (`design-system.md` §Bottom sheet): full width, backdrop, swipe or Close to dismiss.
- **No reason text** (`d.why` empty): the pill still carries `Stronger` but is plain text, not a button, and has no `▾`.
- Find in the debate: if the find bar has a match in the reason text, that row's popover opens (as the row opens today for a match inside it), and the match is highlighted.

## 5. Look and tokens

- Winning pill fill: the camp's existing `-bg` token (`--color-acc-bg`, `--color-saf-bg`, `--color-skp-bg`), border in the camp colour, text in the camp's text token. Contrast measured live in harvard, light, dark and bkc (`/design-review-workflow`), 4.5:1 for the pill text.
- Pill height and padding unchanged, so the three columns stay aligned. The `▾` is part of the pill's text run.
- Focus ring: `--focus-ring`, as for other buttons.

## 6. Edge cases

- Two positions tie or the verdict camp has no position in this row: treat as Unresolved, header chip.
- A verdict camp whose pill is missing from `positions[]`: header chip stays; no pill is marked.
- Long camp names: the pill wraps its text to two lines; the `▾` stays on the last line.
- Collapsed to open: the header chip disappears and the pill gains `Stronger` in the same render. No animation.

## 7. Not in this spec

- Renaming `Stronger` or changing how verdicts are computed.
- The dispute's own card in the Disputes tab (`debate-synthesis-v2.md` §6 applies; if it shows the same chip the same rule holds, to be checked by DebateWorkspace and named in the PR).

## 8. Review

Design reviews with 1280 and 390 captures, light plus one of dark or bkc: an open row with a camp verdict, the popover open (and the bottom sheet at 390), a collapsed row, an Unresolved row, and a No-verdict row.
