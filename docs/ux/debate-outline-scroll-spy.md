# Debate outline follows the reader (scroll-spy)

Status: proposed, 2026-12-09 (human request, screenshot `c:\tmp\t9.png`: as the reader scrolls, the section on screen should be highlighted in the outline on the left). Owner: Design. Build: DebateWorkspace (the debate outline and the transcript scroller).
Today the outline lists Synthesis, Opening statements, each Cross-examination with its Rounds, Fact checks and Terms, and clicking one scrolls there; nothing shows where the reader is.

## 1. The rule

- One outline item is **current**: the last section whose top is at or above a **reading line**, 25 % down from the top of the transcript scroller. A section is the span from its heading to the next outline item's heading.
- At the very top (nothing above the line yet) the first item is current; at the very bottom of the scroller the **last** item is current, so Terms can become current even when its heading never reaches the line.
- **A section is its span on the page** (clarified 2026-12-09, DebateWorkspace 2): fact checks are listed together at the end of the outline but sit between turns on the page, so Fact Check 1 is current while the reader is at it, mid-debate, with Fact Check marked as its group. At the bottom, the current item is the **lowest anchor on the page**, which is Terms whenever Terms exists. Clicking a group (Cross-Examination) marks it current at once and then Round 1 when the jump settles, without flickering through other items.
- The current item is the **most specific** one: inside Cross-examination, `Round 2` is current, not `Cross-examination`. The group heading above a current child gets a quieter cue (§2), so the reader sees both where they are and which group it is in.
- No section gets a model call or a scan of text: sections are the DOM anchors the outline already jumps to, observed with an `IntersectionObserver` (or a throttled scroll handler) on the transcript scroller only, never the page.

## 2. Look (not colour alone)

- **Current item:** weight 700, a **3 px left bar** in `--focus-ring`, and `aria-current="location"`. Text colour stays `--text-primary`, so the cue does not rely on colour.
- **Its group heading** (when the current item is a child): a **3 px left bar in `--border-color`** (neutral) and no weight change; it has no `aria-current`.
- Other items unchanged. Hover and keyboard focus keep their own styles; the focus ring is not replaced by the current cue.
- The bar sits in the item's existing left padding (no layout shift when the current item changes).
- Contrast: the bar is a graphical marker, 3:1 against the pane in all four themes; Design measures it live at review.

## 3. Behaviour

- **Clicking an item** makes it current at once and the spy pauses until the jump's scrolling stops (about 150 ms with no scroll event), so the highlight does not flicker through the sections between. A keyboard activation (Enter on an outline item) behaves the same.
- **The outline follows the reader:** if the current item is outside the outline's own visible area, the outline list scrolls to bring it into view (`scrollWithin` on the outline's own scroller, `block: 'nearest'`, instant under reduced motion). It never scrolls the page and never moves keyboard focus.
- **No announcement:** `aria-current` alone changes; no live region, because a screen reader user who navigates by the outline gets `current location` when they land on the item, and a change announced on every scroll would be noise.
- Sections collapsed or filtered away (a turn collapsed to its claim) still count by their anchor.
- A debate that is still generating: new sections are added at the end; the current item does not jump when one appears below the reading line.
- A short debate where everything fits: the first item is current and stays so.

## 4. 390 px

- At 390 the outline is the `Outline ▸` button that opens the list. The button shows the **current section's name** after the word: `Outline · Round 2` (muted for the name, one line, ellipsized). It updates as the reader scrolls and is not announced.
- When the list is open, the current item has the cue of §2 and is scrolled into view in the list.
- The reading line is the same 25 % of the scroller.

## 5. Not in this spec

- Highlighting turns inside a section, or a progress bar.
- Remembering the position across reloads.

## 6. Review

Design reviews with 1280 and 390 captures, light plus one of dark or bkc: the top of the debate (first item current), the middle of a Cross-examination (a Round current and its group marked), a Fact check, the bottom (Terms current); the `Outline · Round 2` button at 390; the outline list scrolled to follow a long debate; a click jump landing on the clicked item without a flicker (a short recording or a DOM-state log is enough).
