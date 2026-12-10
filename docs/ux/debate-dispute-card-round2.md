# Dispute card round 2: a BDI sentence on the D line, the stronger reason always shown, "What this drew on" in Advanced only

Status: proposed, 2026-12-10 (PI request on t/1801, items 5 to 7, screenshot `c:\tmp\t2.png`; addendum to t/1802). Owner: Design. Build: DebateWorkspace (t/1806, `SynthesisPanel.tsx`). Amends `debate-dispute-row-layout.md` §1, §3 and §4 (the `Stronger ▾` popover goes) and builds on `debate-synthesis-v2.md` §6 and the settle sentences of t/1757.

## 0. How I read the PI's screenshot

The coloured marks on `t2.png` do not sit exactly on the text, so this is my reading, for the PI to check on staging:

- **Pink** on `Bottom line`, **green line** under the Decisive crux, **orange boxes** on the strip segments `D1 D2 D3`, **yellow box** on `What it takes to settle them`, **purple box** on `What is still contested (3)`: these are the five changes of t/1757 (`Conclusions`, the `Disputes` label, `Dispute D1`, the settle box as sentences, `What is disputed`). They are built (#6518) and are not re-opened here.
- **Items 5 to 7** (TL's transcription on t/1801#3) are about the dispute cards below the boxes: the `D1` heading line and the `Values / about what matters more` chip line (5); the `Safetyist · Stronger ▾` badge (6); the `What this drew on (N) ›` buttons under each position (7).

## 1. The D line: a sentence in BDI terms (item 5)

The card's header becomes three lines (two when collapsed with no verdict pill):

```
▾ D1  A dispute about **desires** (what matters more), resolved via a judgment call.
      Whether a forecast harm with no recorded incident justifies limits on releasing
      downloadable model files. Such files cannot be recalled once posted. ...
      [ Safetyist stronger ]
```

- **Line 1:** the id (`D1`, mono, weight 700, as today), then the sentence in `--text-sm`, weight 400, the BDI word in **bold**, in the style of the settle sentences (`(D2) is a dispute about **beliefs** which can be resolved via new evidence`).
- **Line 2:** the question text, `--text-md`, weight 600 (it keeps the heading's weight, but sits below the sentence and is no longer on the `D1` line). It may wrap.
- **Line 3:** the verdict pill (`Safetyist stronger`, `Unresolved`, `No verdict`) as today, alone. The separate `Values` type chip and the `about what matters more` text are **removed**: the sentence carries them.
- A card with no known layer and no known type (and an unmatched-preference card) shows no sentence: line 1 is the id and the question, as today.

**Template**, one sentence, `A dispute about **{layer word}** ({what it is about}), resolved via {resolution}.` The layer comes from the dispute's `bdi_layer`; when there is none, from its type (the same fallback the settle grouping uses):

| Layer (type) | Layer word | About | Resolved via |
|---|---|---|---|
| belief (empirical) | **beliefs** | what is true | new evidence |
| desire (values) | **desires** | what matters more | a judgment call |
| intention | **intentions** | what the plan should be | a comparison of the plans' costs and risks |
| none (definitional) | **terms** | what a word means | clearer terms |

The words in the last two columns are exactly the settle box's (`SETTLE_ACTION` and the layer resolutions in `synthesisView.ts`); the sentence is built from the same `settleSentenceParts` so the card, the settle box and the export cannot drift. Unknown raw type with no layer: no sentence.

## 2. The stronger reason is always visible (item 6)

Placement (my pick, the TL's proposal): **a short line directly under the winning camp's badge, in its own column**, above the stance text.

```
(Safetyist · Stronger)                  <- the badge: no caret, no button
Stronger: its argument had fewer logical gaps.   <- --text-xs, --text-secondary
The narrow gate should stand without any incident. A stripped ...
```

- The badge keeps its mark (`Safetyist · Stronger`) but is **plain text**: no `▾`, no popover, no bottom sheet. `StrongerPill` and `DisputeReason.css` go.
- The line reads `Stronger: its argument {phrase}.` from the existing criterion phrases (`CRITERION_PHRASE`: `had fewer logical gaps`, `cited more or better evidence`, `drew on more authoritative sources`, `was more specific and testable`, `took more relevant considerations into account`, ...). An unknown criterion code reads `Stronger: {code}.` (never blank). The camp's name is not repeated (the badge above names it).
- No criterion, or no winner (`Unresolved`, `No verdict`): **no line** is shown; the verdict pill says it.
- The line wraps; it is not clamped (the reason is the point). At 390 the columns stack and the line stays under its badge.
- It is plain text, so a find match inside it needs no special opening logic (the popover's `findHit` code goes). Its text is in the export as today.
- A collapsed card shows only the verdict pill; the line is visible as soon as the card is open, with no further click.

## 3. "What this drew on" only in Advanced (item 7)

The `What this drew on (N) ›` buttons under each position (and wherever else the same link renders today) are **shown only when the Advanced view is on**. With Advanced off they are absent, not disabled, and take no space; the `Show in transcript` link above them stays for everyone. Turning Advanced on or off updates the cards at once, with no reload.

## 4. Not in this spec

- The Why tab, Common ground or Strongest arguments cards (they keep their own links; item 7 names the dispute cards).
- Changing the verdict pill's wording or the strip.
- A longer rationale: the popover only ever held this one line, so nothing else moves.

## 5. Review

1280 and 390 captures, harvard plus one of dark or bkc: an open belief dispute, an open desire dispute, an intention dispute, a definitional dispute, a card with no layer (no sentence), a decided card (badge, reason line under it), an unresolved card (no line), a collapsed card with its verdict pill; Advanced on and off for the drew-on buttons; a find match inside the reason line.
