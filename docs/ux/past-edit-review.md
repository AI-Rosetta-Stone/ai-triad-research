# Past reflection edits: the review screen

**Last updated:** 2026-12-28  **Author:** Design  **Ticket:** t/3565 (screen), under t/3556

A screen for going through old reflection edits one idea at a time: how the idea changed, what went wrong, a proposed text to edit, and why it helps. Data, saving and recovery are in `engineering/tech-lead/design/t3556-past-edit-review.md`. Labels and before-and-after words are shared with [reflection-review.md](reflection-review.md).

Mock-up: [`mocks/past-edit-review/index.html`](mocks/past-edit-review/index.html) (`?case=1..11`, `?theme=light|dark|harvard|bkc`). All ideas in it are made up.

Desktop only, with no feature flag (t/3565#14). Opened from a File menu item **Past reflection edits**, shown only when a review run exists. There is no "Accept all".

## Layout

Header: title, the run (date, how many ideas, how many decided), **Show** (Undecided (default), All, Decided, Needs attention), **Order** (As listed in the review, Least sure first), Close.

Below it, a list of ideas and a detail pane.

| Width | Detail pane |
|---|---|
| 1440px and up | three columns: How it changed, then Current beside Proposed, then Why this helps |
| 901 to 1439px | one column: Why, the two texts, the actions, then How it changed |
| 900px and under | list on top (scrolls, about 180px), the two texts stacked, buttons 44px high |

At one column the explanation comes first so the reader knows what they are judging, and the history comes last.

**List row:** title, id, camp and category, status chip.

**Detail header:** chip, id (for example `saf-intentions-161`), camp and category, current title, then `This wording: used in N debates, challenged N times. Whole life: used in N, challenged N.` Never "held" (t/3550).

**Actions** stick to the bottom of the pane.

## Status chips

| Chip | When |
|---|---|
| Fix proposed | undecided, with a proposal |
| No change | undecided, the model proposes nothing |
| Changed since | the idea no longer matches `current_hash` |
| Interrupted | recovered, nothing had been saved |
| Needs attention | the file matches neither text, no proposal could be read, or the idea has been replaced |
| Accepted / Kept / Skipped / Undone | decided |

## How it changed

A dated list, oldest first. Each step: date, source and debate title, what the change did (below), `⚠` and the problem (or `No problem found.`), what was removed and added (with `−` and `+`, not colour alone), the old and new title (marked, `old → new`, read as "changed to") when the step changed it, **Reason recorded then** (closed), **Wording** (closed, title and description) with **Use this wording**, which copies both into the proposal.

What the change did comes from the measurement (`steps[].direction`), in the past tense, never from what the debate asked for:

| `direction` | Words |
|---|---|
| `more_specific` | Made more specific |
| `more_general` | Made more general |
| `replaced` | Replaced part of the idea |
| `unchanged` | Reworded |
| not checked (`scope_checked: false`) | Scope not checked |

Debate not saved: the source reads `Reflection · debate not saved`, with `Only the recorded reason is left. It is the debater's own account and may be wrong.`

## The proposal

Current and Proposed each show the **title** and the description. Current is read-only.

**Differences are marked** word by word: removed text is struck through in Current, added text is underlined in Proposed (both also tinted), with a line saying so (shown only when something is marked). Use `<del>` and `<ins>`.

Proposed opens with the marks showing. **Edit text** swaps it for a title field and a description box (focus on the title); **Show changes** swaps back and re-marks both sides against the edited text. Accept saves what the fields hold, in either view. If the person has edited, **Use this wording** asks before replacing their text. The question sits under that button, takes focus on **Keep my text**, and returns focus to the button.

After an Accept the two sides are `Before this Accept` and `Current`, marked the same way.

**Checks** sit under the two texts and run again after an edit:

| Check | Words |
|---|---|
| entry put back | `Restored "…", from May 25.` |
| entry in no earlier wording | `⚠ New, not from any earlier version: "…". The model's reason: "…"` |
| same, and not listed by the model | add `The model didn't mention adding it.` |
| no "Encompasses" list | `⚠ Scope not checked.` |
| wrong form, in a changed text | `⚠ The text needs its three lines: the idea, Encompasses, Excludes.` Accept is off. An unchanged idea is not flagged, whatever its form (t/3643). |

**A new idea** has its own box, a tick box `Also add this as a new idea` (never ticked to start), editable text, `It will be linked to this idea as one that assumes it.`, and the near-copy warning with a link when the check finds one.

**Why this helps** (or `Why no change`): the explanation, one line per problem saying how the text deals with it, `Model's confidence:` in words, and `Could not tell:` when present.

## Actions

| State | Buttons |
|---|---|
| Fix proposed | **Accept** (primary), Keep current, Skip |
| new idea ticked | the primary reads `Accept and add 1 new idea`, or `Add 1 new idea` if the text is unchanged |
| No change | **Keep current** (primary), Accept (off until the title or text is edited), Skip |
| Accepted | Undo, **Next undecided** (primary) |
| Undone | as Fix proposed |

**Left-out warning** (t/3643): when Accept would change the text and leave proposed new ideas unticked (and not already added), a flag line sits under the buttons: `⚠ This change moves details into 2 new ideas that you haven't ticked. Accepting leaves those details out.` (`1 new idea` for one). The count follows the ticks and the line goes when all are ticked. Accept still works, with no extra dialog, and the boxes start unticked.

When there is nothing to accept, the line beside the off button reads `Nothing to accept unless you edit the text.`

After Accept the card stays, so the person can see the result and undo. After Keep current or Skip, move to the next undecided idea and put focus on its title.

While an Accept runs: every control that edits is disabled and the button reads `Saving…` until the reload finishes.

## When something is off

The reason is written next to the button, never only in a tooltip.

| Case | Words | Accept |
|---|---|---|
| idea changed after the proposal | `This idea changed after the proposal was made. Accept is off.` `The box still holds the proposed text. "Current" shows the idea as it is now. Run the review again for this idea to get a new proposal.` Button: Copy proposed text | off |
| other unsaved changes | `You have unsaved changes elsewhere. Save them first; Accept writes straight to the file.` | off |
| idea replaced by another | `This idea has been replaced by another one.` with a link | off |
| interrupted, nothing saved | `An Accept was interrupted before anything was saved.` `The idea is unchanged. Your text is still in the box.` | on |
| interrupted, finished by the app | `An Accept was interrupted. It has now been finished.` | (accepted) |
| interrupted, file matches neither | `An Accept was interrupted, and the file now holds neither your text nor the old one. Nothing was repaired.` | off |
| Accept failed | `Not accepted. Nothing was saved.` plus the usual error detail | on |
| undone | `Undone on <date, time EST>. The earlier wording is back.` and, if ideas were added: `An idea added by that Accept is still there: <link>. Retire it if you don't want it.` | on |
| plain description missing | `Plain description missing.` Button: Retry plain description | (accepted) |
| no proposal | `No proposal: the model's answer couldn't be read.` The run file holds no history for it: `No history was saved for this idea.` The person can edit the text | on once edited |

## Accessibility

- The list is a `nav` of buttons; the open one has `aria-current="true"`.
- A disabled Accept points at its reason with `aria-describedby`.
- Banners use `role="status"`; warnings carry `⚠` and words, not colour alone.
- The title field and description box have labels.
- The mock-up's text passes 4.5:1 in all four themes (measured, 11 cases, details open).

## Not drawn

The empty list, the "Show" and "Order" results, the `Saving…` state, the confirm before replacing edited text, and the "no proposal" card.
