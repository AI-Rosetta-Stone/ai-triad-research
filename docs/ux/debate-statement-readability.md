# Debate statements: paragraphs and reading typography

Status: spec (human request, `c:\tmp\t2.png`). Author: Design. Implementers: Debate Engine (the prompt), DebateWorkspace (the display).

## 1. Problem

A statement of 400 words arrives as one block: 17 lines of about 85 characters, 14 px, with about 30 dotted term underlines. Nothing tells the eye where one idea ends and the next begins. Readers of a research tool need to scan a long argument, find the part they want, and come back to it.

Measured on the S9 statement of the t/1855 debate: one `<p>`, about 2,300 characters, 6 clear moves (rebuttal, what was cut, the Safetyist's proposal and the position change, the trigger design, the no-fault fund, the closing exceptions).

## 2. Decisions

1. **Paragraphs** are the main fix: written by the model (source), and made by the display for old debates (fallback).
2. **Reading typography** for the open statement body.
3. **A restrained initial** (human ask: the first letter of every open statement), section 4.5. A two-line initial sits inside the first two lines, so it costs no height; the risk is noise when many statements are open at once, so it is small, quiet and only on open statements.
4. Section 6 lists what is deferred until we see 1 and 2 in the app.

## 3. Source: Debate Engine's speaker prompt (every statement-writing prompt: opening, response, closing)

Add to the writing instructions:

- Write **3 to 5 paragraphs** when the statement is longer than about 120 words; shorter statements stay one paragraph.
- Separate paragraphs with **one blank line** (`\n\n`). No headings, bullets, numbering, bold or other markdown for structure.
- **One idea per paragraph**, at most about 5 sentences and 110 words. The first sentence of a paragraph carries its point; the rest support it.
- Natural order: respond to what was said; state the position (and say when it changes, in the paragraph where it changes); then the reasons, evidence and proposal; end with limits or exceptions.
- Do not change the content rules or the length budget; this only structures the same text.

The engine stores the text with its `\n\n` as written. A post-check logs a `WARN` (not a failure) when a statement over 150 words has no blank line, so we can see how often the model ignores this. Existing summaries and fields are untouched.

## 4. Display: DebateWorkspace

### 4.1 Paragraphs

The card already renders markdown, so a `\n\n` becomes a `<p>`. A single `\n` inside a paragraph is a space. Term marks, Find highlights and the delegated toggle work per paragraph exactly as in one block (spec `debate-term-marks-everywhere.md`). Copy yields the paragraphs with blank lines between them.

### 4.2 Fallback for old one-block statements

When a statement is over **90 words** and contains **no blank line**, the display splits it into paragraphs **at render time only**. It never writes the split back to the debate. A pure function in one place, with tests:

1. Split into sentences (see the guards below).
2. Start a new paragraph at a sentence end when the current one has **at least 3 sentences and at least 60 words**, and keep it from growing past about 110 words by breaking at the first allowed sentence end after that.
3. Never break before a sentence that begins with a word that refers back (`That`, `This`, `These`, `Those`, `It`, `Its`, `They`, `Such`, `So`, `Then`, `But`, `And`, `Because`, `Which`, `Yes`, `No`, `Fine`).
4. A paragraph is at most 6 per statement; the last paragraph has at least 2 sentences (merge a shorter tail into the one before).
5. **Sentence guards** (do not end a sentence at): the abbreviations `e.g.`, `i.e.`, `vs.`, `etc.`, `Mr.`, `Mrs.`, `Ms.`, `Dr.`, `St.`, `No.`, `Inc.`, `Corp.`, `Ltd.`, `U.S.`, `U.K.`, `E.U.`; a period between digits (`3.5`, `10^26`); a period or `?` or `!` inside a straight or curly quoted span (a quoted title such as `"A Blueprint for Federal AI Governance"`); a period followed by a lowercase letter.
6. If any guard is unsure, do not split: a long single paragraph is acceptable, a broken sentence is not.

The result on the S9 sample is 5 or 6 paragraphs. The fallback is allowed to differ from what the model would write; it exists so the existing debates read better today.

### 4.3 Typography (open statement body, and the same text in the Brief)

| Property | Now | Spec |
|---|---|---|
| Size | `--text-md` 14 px | `--text-prose` 15 px |
| Line height | 1.6 | `--leading-prose` 1.65 |
| Measure (max line length) | 95ch | **75ch**, left-aligned in the card with the card's own padding; the card itself stays full column width |
| Paragraph gap | `0.3em` | **`0.8em`** between paragraphs (about 12 px); no first-line indent |
| Colour | `--text-primary` | unchanged |
| Font | sans | unchanged |

The 95ch measure came from the human's ask to use the width (t/2240); 75ch is a deliberate step back for **this text only**, because a 400-word argument is read line to line. The Conclusions card and other cards keep the full card width (t/1854). If the 75ch band looks too narrow in the app, 80ch is the limit; do not go back to 95ch without a new ask.

Collapsed statements, the clamped preview (first lines), the speaker rule, the chips, the Why and How tabs and the fact-check panels are unchanged. The collapsed preview shows the first paragraph's first lines, as today.

### 4.5 Initial letter (open statements only)

- The first letter of the **first paragraph** of an **open** statement is a **two-line initial**: CSS `::first-letter` on the first paragraph (`float: left; font-size: 2.6em; line-height: 0.85; font-weight: 700; margin: 0.05em 0.12em 0 0`), no extra element, so a screen reader reads the word normally and Copy is unchanged. Tune the size so the initial's height equals exactly two lines of body text.
- **Colour:** the speaker's camp colour (`--color-acc`, `--color-saf`, `--color-skp`; `--text-primary` for Moderator and System), the same token as the speaker name, so it passes contrast in all four themes (measure it; fall back to `--text-primary` in any theme where the camp colour is under 4.5:1 at that size, 3:1 is allowed for large text over 24 px).
- **Not applied** when: the statement is collapsed or clamped; the first character is not a letter (a quote mark, digit, bracket or symbol: skip the initial, do not enlarge punctuation); the first paragraph is shorter than 3 lines at the current width (it would crowd the second paragraph); the statement is a fact check, a system message or a Moderator line shorter than 40 words; at **390 px** (a 2-line initial at that width leaves 3 short lines; skip it).
- **Term marks:** if the first word is a marked term, the initial letter carries no underline (the mark continues from the second letter); the rest of the word keeps the mark. If that looks broken in the app, skip the initial when the first word is a marked term.
- The speaker rule at the left and the chips are unchanged; the initial sits to the right of the rule inside the card's padding.
- Print and forced-colours: plain text, no initial.

### 4.4 Narrow screens

At 390 px the measure is the pane width, and the paragraph gap and size are the same. No change to the 44 px targets.

## 5. Acceptance

1. Engine: a prompt test (or golden) showing blank-line paragraphs for a long statement; the `WARN` check has a test.
2. Display: unit tests for the fallback on the S9 text (expect 5 or 6 paragraphs, no paragraph breaking inside the quoted titles or after `SB 53.` style tokens), on a 60-word statement (one paragraph), a statement already having `\n\n` (untouched), and one with `e.g.` and `3.5`.
3. Packed captures at 1280 and 390, light and dark, of the S9 statement before and after, plus a fact check and a short statement unchanged; Design stamps on those.
4. Copy, Find and the term cards still work across paragraph boundaries.

## 6. Deferred (decide after seeing 1 and 2 in the app)

- A bold or emphasised lead sentence per paragraph.
- Quieter term marks (first occurrence per paragraph only, or a lighter underline).
- An inline "Position change" label where a speaker revises (needs an engine tag).

A mock of the before and after is at `docs/ux/mocks/debate-statement-readability.html` (static, built from the S9 text).
