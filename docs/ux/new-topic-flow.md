# New Topic flow, Topic Home, topic switcher and the unsourced mark

**Last updated:** 2026-12-17  **Author:** Design

Status: UX spec, draft 4 (t/1990, phase 5 of t/1947). Author: Design. Input: `docs/design/FS-new-topic-flow.md` (draft 7). Direction approved by the PI (D-142). D-143 and D-148 (b): the mark is on everywhere for the AI topic at build time. D-147 (a): the mark has two levels, `No source` and `Cited, not yet evidenced` (section 8). Nothing here is built until phases 1 to 4 land.

Mockups (static HTML in `docs/ux/mocks/new-topic/`, PNGs on t/1990): 01 switcher, 02 New topic dialog, 03 step 1, 04 step 3 with the teaching view, 05 step 4 review, 06 Topic Home of a new topic, 07 Topic Home of the AI topic (light and dark), 08 the two-level mark in a list and detail (light and dark), 09 the 175 nodes in two levels, 13 the hosted reader's view of the mark, 14 the page `What this mark means`, 15 the stage 7 camp review, 10 the palette, 11 states, 12 phone.

## 1. What this covers and the words used

Stages 1 to 7 of the functional spec, Topic Home, the switcher, the unsourced mark and a camp palette. Stage 7 is the person's review of the camps (D-156, section 9); stages 8 and 9 appear as placeholders. Words on screen (agreed with the Platform Architect): **perspective** (camp), **sub-topic**, **starting point** (seed node), **belief, desire, intention** (with a one-line explanation the first time, in a "Why beliefs?" disclosure), **voice** (persona), **topic** (pack). Code and file names keep their own terms.

The flow is for one researcher on their own machine. Clarity and density beat flair: plain sentences, one thing to decide per screen.

## 2. Where things live

1. **The topic chip.** Desktop only. At the right end of the location bar, before the ⧉ button: `▣ {topic name} ▾`, with a small status tag while the topic is in setup (`Setting up`). It is always visible, on every tool, so a person never wonders which topic they are editing. The name truncates at 24 characters. The `title` holds the full name **and the folder path**, so two topics with the same name are told apart (the chip itself shows the name only). It opens the switcher (section 7). It is a `button` with `aria-haspopup="menu"`, `aria-expanded`, accessible name `Topic: {name}. Switch topic`.
2. **The setup flow** is a view of the Rosetta Stone (Home) tool, not a new rail item: breadcrumb `Home › Set up: {topic} › Step 3`. It opens from the Topic Home "Continue setup" card and from the New topic dialog.
3. **Topic Home** is the existing Home page (section 5).
4. The flow and Topic Home are **desktop only** in this version. The hosted app and a signed-out reader keep today's Home and show no chip.

## 3. The setup flow: frame (criterion 1)

### 3.1 Layout

A full-pane view, desktop at 1100 px and up:

- **Left column, 230 px: the stepper**, for steps 1 to 5 only. Each step: a numbered circle (a check when approved, a ring when current), the step name, and a one-line subtitle. A completed step is a button that reopens it (section 3.6). Below the list: `Saved 2 minutes ago` and `Spent so far $0.34 of $5.00` with a thin bar.
- **Main column, up to 880 px**: the step's title (`Step 3 of 5: Perspectives`), one sentence of purpose, then the step's content.
- **Footer bar**, always visible: `Leave and continue later` on the left; on the right the next step's name in small text and the primary `Approve and continue`.

Below 900 px the stepper collapses to a header: `Step 3 of 5`, the step title, a progress bar and an `All steps ▾` button that opens the list as a sheet (mock 12). At 390 px the footer is two 44 px buttons: `Later` and `Approve and continue`.

Stages 6 to 9 never appear in the stepper: they are a loop (documents, checks, debates) and live on Topic Home as measures and the next action (section 5). Setup is steps 1 to 5.

### 3.2 What every step shows

1. A **purpose sentence** and the person's task in the imperative ("Check that each reads as a worldview. Edit anything.").
2. The **tool's proposal**, visibly separate from what the person has approved: proposals sit in soft panels; approved text sits in plain fields.
3. For every action that calls a model, a **cost card** *before* it runs: `Check my wording: 3 calls, about $0.02 to $0.06` with the primary button on it. A range, never one number. After it ran, the actual is added to the footer total.
4. **Approving never spends** and says so where it could be doubted ("No model is called when you decide. What you see is what is saved.").
5. **Saving** is automatic after every edit. The word is `Saved`, with the time; there is no Save button. Git is never named (it is named only at stage 9).
6. `Leave and continue later` returns to Topic Home. Nothing is lost; Home shows "Continue setup: step 3 of 5".

### 3.3 Starting a topic (mock 02)

`New topic…` in the switcher opens a dialog: **Name** (80 characters, counter), **Where to keep it** (by default `AI Triad topics` directly under your home folder, `Change…`; a folder in OneDrive is refused there: "That folder is in OneDrive, and a topic can't be kept there. Choose another folder."), and a plain note: when you press `Create and restart` the app restarts and opens the new topic at step 1; the current topic stays as it is. A name that makes an existing folder is refused inline ("There is already a topic folder with that name"). The tool never deletes a topic; `Remove from the list` (section 7) leaves the folder alone.

### 3.4 The five steps

**Step 1, Frame the topic (mock 03).** Fields: *The issue* (a sentence, 300 characters, counter); *Topic name on screen*; *Short id* (a slug, editable until approval, tagged `fixed once you approve`); the *domain phrase* (inside a collapsed "More" with its explanation); *In scope* and *Out of scope* (two short lists); and the **budget** (`Stop and ask me at $5`, a dollar amount, default $5, set once here and changeable later from Home; for the PI's pilot the ceiling is already decided, D-136, so $5 is only a default). The `Check wording` card calls the critique. Results: a checklist of the four checks (one issue and not a field; two reasonable people could disagree; wording does not lean one way; scope is clear), each with a check or a warning and the reason in a sentence; up to three **sharper wordings** as cards with `Use this` and `Edit`. Choosing one fills the issue field; the person can still type. `Approve and continue` needs the issue, the id and the scope; it opens a one-line confirmation: "The short id cannot change after this. Continue?"

**Step 2, Sub-topics.** The tool proposes 10 to 15 sub-topics. Each row: a checkbox (unticked: the person chooses), the label (editable in place), a one-paragraph description and the main tension, collapsed to one line with `More`. A counter `6 chosen (5 to 8 works well)` and an `Add your own` row. Five to eight is guidance, not a lock: outside it a warning line says so ("Fewer than 5 may leave gaps. More than 8 makes the grid hard to read.") and `Approve and continue` stays enabled; it is blocked only below 3 or above 15 chosen, with the reason beside it. The pilot measures the right number. A chosen sub-topic's description can be edited because it sorts documents later.

**Step 3, Perspectives (mock 04).** Three cards side by side at 1280 (stacked at 390). Each card: the **name** and **symbol** (shape and colour, section 8), a role tag (`Argues for`, `Argues against`, `Sees both sides`), a description (600 characters), typical voices, key texts, and the read-only `Key pro · prefix pro` with the tag `fixed after step 4`. All text is editable.

- **Typical voices** are kinds of people only, such as "utilities". The tool suggests them.
- **Key texts** is an optional list and starts empty (`None yet`, button `Add a text`). **The tool suggests none:** in a real test it invented a study (t/3176#11). One line under the three cards, tied to each list with `aria-describedby`, reads: "Key texts: the tool doesn't suggest any, because AI can invent them. Add ones you know. Real sources come later, when you add documents."
- **Real names the AI mentions are not shown.** They are kept only to stop a debater's voice from using them.

Below the cards the **teaching view**: "See how each perspective sees a sub-topic". It shows **two sub-topics at once, as two rows of three paragraphs** (one per perspective, each with that perspective's colour on its top border). **The first pair arrives with the tool's perspective proposal, with no click**, so the lesson is not optional. Two selectors let the person pick another pair and a `Show another pair` button runs it, with a cost card that shows whatever the cost helper reports (the numbers in the mockups are examples, never fixed copy). If a proposed perspective reads like a sub-topic, a note above its card says so ("This reads like a subject, not a way of seeing the issue"). Then two plain questions: "Will this topic recommend policy actions?" and "Can its claims be checked against evidence?" (yes or no; the module switches).

**Step 4, Starting points (mock 05).** The tool drafts about 55 starting points (5 beliefs, 5 desires, 5 intentions for each of three perspectives, plus 10 situations). The review is one list grouped by perspective then category, each group a collapsible header with `n of 5 decided`. Each item: the text, a state tag (`Not decided`, `Accepted`, `Edited`, `Rejected`), and `Accept`, `Edit`, `Reject`. A decided item stays in place; **`Not decided` is the only state that blocks Continue.** Controls above the list: `23 of 55 decided`, filters for perspective, category and state (the default view is `Not decided`, so the list shrinks as the person decides). Keyboard: J and K move between items, A accepts, E edits, R rejects, and the focused item shows its ring; every button has its text label and is also reachable by Tab. Bulk action: `Reject the rest of this group` only, which asks first and lists how many. There is **no bulk accept**: starting points are the tool's unsourced guesses, and the approved direction is a decision per item; the keyboard flow keeps per-item decisions fast. (If the PI wants a bulk accept, it is a one-line addition that asks first; not drawn.) Footer: `Apply 23 decided` (saves what is decided now; the rest wait) and `Continue (decide all first)`. No glyph is drawn on each starting point in this view: every one is unsourced by definition, so the header says "nothing here has a document behind it yet" once. **Situations** sit under a second tab, reviewed the same way, each showing its three interpretations as three short paragraphs.

**Step 5, Voices.** For each perspective a **voice** panel: the drafted text in an editor and a one-sentence summary above it. A `Hear them debate` button runs one short debate on a sub-topic question, with a cost card ("about 46 calls, about $0.09"). The result is a short transcript the person reads, then adjusts the voices and can run it again. Each voice has `Approve`; the step completes when all three are approved. A running debate follows section 3.5.

### 3.5 States every step has (mock 11)

| State | Screen |
|---|---|
| Running | What is happening and how far ("Writing the three perspectives. Call 2 of 3"), a determinate bar when the count is known, `Cancel` (stops before the next call and keeps what is done), and "You can leave this screen. It keeps running." Focus stays on the control; progress is in an `aria-live="polite"` region updated at most every 5 seconds. |
| Failed | A red `Did not finish` tag, one sentence of what failed in plain words, what was kept ("2 of 3 perspectives were written"), `Try again`. Never a stack trace; details under `Show details`. |
| Partly done | Which parts exist and which do not, with `Continue`. |
| Stopped at the budget | "This step would take the total to about $5.40. Your budget is $5.00." with `Raise budget to…` (a dollar field) and `Stop here`. |
| No AI key | "This step needs an AI key" and `Enter a key in Settings`. Steps that need no model still run. |
| Offline | "No network. You can still review and edit what you have." and `Try again`. |
| PowerShell 7 missing | Checked at app start. "Topic setup needs PowerShell 7. Install it from Microsoft, then restart this app." `Open the download page` and `How to check`. The flow is not offered until it is present. |

All of these use the warning and error tokens, an icon and text (never colour alone), and keep the footer reachable.

### 3.6 Leaving, resuming, reopening

- **Leave** with the footer button, the breadcrumb or the back arrow: no confirmation (everything is saved). The next visit to Topic Home shows the Continue card.
- **Reopen** a completed step from the stepper. The step shows its approved text with an `Edit` mode. Before a change is saved, one sentence says what it will flag, from the functional spec's table: **"This will mark 15 starting points for review. They were drafted from the old description. Nothing is deleted."** with `Change and flag` and `Cancel`. A change that flags nothing (a name, a colour, a symbol) saves without the sentence. Flagged items carry the tag `Drafted from an earlier version` and appear in Topic Home's "Waiting for review".
- A camp key, an id prefix or the topic id, once used, is shown as text with a lock icon and the title `Cannot change after step 4`; there is no edit control.

## 4. Cost, budget and spend (criterion 1)

- One **budget per topic**, set in step 1, shown in the stepper footer and on Topic Home ("Spent $0.34 of $5.00") with a thin bar. The bar turns to the warning tokens at 80 percent.
- **Before** any model step: the calls and dollar range that the cost helper reports, on the button's card. The numbers in this document and the mockups are examples; the copy never hard-codes one.
 **After**: the actual is added to the total and the card shows `Done. 3 calls, $0.03`.
- A step that would pass the budget does not start; the **Stopped at the budget** state appears first, with the choice to raise it.
- All amounts in dollars, two decimals under $10, no decimals above $100. The estimate is labelled "about".

## 5. Topic Home (criterion 2)

Topic Home is the existing Home page with the topic's standing above today's introduction. Desktop only; hosted and signed-out readers keep the page as it is. Width: the 880 px column.

Order, top to bottom:

1. **Header:** the topic name (large), a tag (`Setting up`, `Ready` or `Built in`), the issue sentence or the topic's one-line description.
2. **Next step card** (mock 06, 07): the one recommendation by the fixed rules, as a card with a left accent: the label `NEXT STEP`, a title, one sentence of reason, one primary button. Example: "Continue setup: step 3 of 5, Perspectives. You approved the issue and 8 sub-topics. Perspectives come next." Only one card, never a list.
3. **Four measures** in a row (cards): Sourced, Documents, Waiting for review, Spend or Balance. The card set is the same for every topic. Values read as `886 of 1,061` with a one-line second value.
4. **Sourced share block** (section 8.4): the share, the three classes, the two index lines and the link to the list.
5. **Coverage grid** (only for a topic with sub-topics): perspectives down the side, sub-topics across the top; each cell shows distinct documents as the main number with a pale-to-strong tint in three steps (none, thin, fair), and the sourced-node count as the second line. A cell is a button that opens the documents for that perspective and sub-topic. An `Unassigned` column at the right; when it is large, one sentence under the grid says "Many documents do not fit a sub-topic. A sub-topic may be missing." Colours in the grid never carry meaning alone: the tint step is also written in the cell's accessible name ("thin, 4 documents").
6. **Balance, Documents, Debates** as a compact table of counts per perspective and category, with the warning on the smallest.
7. **Later stages** (new topics only): the row `Review the camps` with its button (stage 7, section 9) and, below it, the placeholders for stages 8 and 9, each tagged `Not yet available`.
8. **About this tool:** today's Home content, below, unchanged.

**The AI topic** (mock 07): no setup progress, no coverage grid (it declares no sub-topics), no Coming later. The Sourced block and the 175-node list are the new content. The next step card works the same.

**A new topic** (mock 06): measures show zeros with their meaning ("Nothing to source yet"), the grid is replaced by one sentence ("The grid appears when you start adding documents"), and the Continue setup card is the next step.

## 6. Harvest dialog default (open point)

The harvest dialog starts every item **unticked**, for every topic. Ticked by default is approval by omission. For a mature topic: a `Select all in this group` button and shift-click range selection per group, a counter `0 of 37 chosen`, and an Apply button labelled with the count (`Apply 12`), disabled at zero. This changes today's AI topic behaviour and rides the PI's product decision.

## 7. The topic switcher (criterion 3, mock 01)

- Opens from the topic chip as a popover (not a page): a list titled `Topics on this computer`, then `New topic…` and `Open a topic folder…`, then a footnote "Switching restarts the app onto the other topic. Your work is saved first."
- Each row: a check on the open one, the name (bold), a tag (`Built in`, `Setting up: step 3 of 5`, `Ready`), the one-line description, and the folder path in small muted type. A `⋯` menu per row: `Remove from the list` (the folder is left alone, said in the item's hint) and `Show in folder`.
- Choosing another topic runs the **restart check**. If there is unsaved work or a running job it lists them ("1 debate is running. Wait for it, or stop it and switch.") with `Wait` and `Stop it and switch`; with nothing in the way it switches at once with a short "Opening {topic}…" screen. A job is never stopped without the person's answer.
- **Opening a folder** checks it: a manifest that does not parse, a newer pack format than the app understands, or a file the manifest names that is missing each give a one-sentence reason and leave the person where they were. A topic still in setup is accepted. A folder with no manifest opens as the AI topic **only if it passes today's data-folder check** (non-empty `taxonomy/` and `dictionary/`), with a warning line in the popover ("No topic file here. Opened as the AI topic."); any other folder is refused with a one-sentence reason and the person stays where they were.
- When the data folder is fixed by the `AI_TRIAD_DATA_ROOT` environment variable, the chip stays and the switcher items are disabled with the reason ("This computer is set to always use C:\Data\ai-triad-data").
- **Drafts of topics past the cap:** when a topic falls out of the five most recent, its cached data is dropped silently, but anything the person wrote there (a draft question) is listed in a dialog `Notes saved from older topics`: each note with its topic, date and first 80 characters, and `Keep` or `Discard` (keep is the default focus). Reached from the switcher footer when any exist, and shown once after a switch that pushes a topic past the cap.
- Keyboard: the chip opens the popover with Enter or Space, arrow keys move between rows, Enter chooses, Esc closes and returns focus to the chip. The rows are `menuitemradio` with the open topic checked.

## 8. The unsourced mark and the seed label (criterion 4)

### 8.1 The mark (two levels, D-147 (a))

The index gives every camp node one of three states, shown by a quiet glyph at the left of the node's row (before the category tag) and before the title in the node detail. The glyph is one `Glyph` element with a `level` prop, used everywhere a node appears; `11 px`, 1.5 px outline in `--text-muted`, no fill, never coloured (for a new topic every node has one, and a loud mark on everything says nothing).

| State | Glyph | Accessible name and `title` | Detail notice |
|---|---|---|---|
| Evidenced (a summary links it to a passage) | none; a hidden glyph of the same width keeps text aligned | none | none |
| **Cited, not yet evidenced** (cites a document, no passage linked) | dashed ring with a 4 px centre dot | `Cited, not yet evidenced` | neutral panel (`--bg-secondary`, normal border) |
| **No source** (cites nothing, nothing linked) | dashed ring, empty | `No source` | warning tokens |

The two glyphs differ by shape (the centre dot), not by colour or weight alone, so they stay apart in forced-colours and at small sizes. The wording is "Evidenced" rather than "sourced" in every place that counted nodes.

Where it is drawn (on a pack where the setting is on for this surface): the taxonomy list and detail, debate references to a node, and exports (desktop and editors: both levels). On the hosted reader: **no source only** (section 8.5; mock 13). **Not drawn** on the step 4 review (every item would carry it; the header says so once).

### 8.2 The detail says which level it is (mock 08)

The node detail opens with a notice panel and one sentence per level:

| Level | Panel | Sentence |
|---|---|---|
| Cited, not yet evidenced | neutral panel, bold line `Cited, not yet evidenced` | "This node cites {n} documents. No summary links it to a passage in any of them yet." The number is a link to the list. Muted line below: "Where the label comes from: summaries link nodes to passages in documents. No such link exists for this node in this topic's source index. Nothing here was checked by a person." Actions: `Find evidence for this node`, `What does this mean?`. |
| No source | warning panel, bold line `No source` | "This node cites no document, and no summary links it to one." When debates have referred to it, a muted second line: "Debates have used this node {n} times." (a fact about use, not a kind of sourcing). |

`debate_refs` lists the debates that referred to a node; it does not mean the node came from a debate. `Find evidence` opens stage 6's search suggestions for that node's perspective and sub-topic. `What does this mean?` opens the explanation (what the index is, the three states, that links are made by a model while summarising and are not checked by a person); the same text is the hosted page (section 8.5, mock 14). A node with origin `starting point` also gets the chip `Starting point` (origin, not support: a starting point that gets a document stays a starting point and its glyph goes away only when a passage is linked). Both sentences live in one place in the code.

### 8.3 Finding the nodes (mock 09)

- The taxonomy list has a **`Without evidence`** filter (an item in the existing filter menu; it selects both levels) and the header count `416 nodes · 62 without evidence`.
- **The list view**: a page `Nodes without summary evidence` (desktop and editors), reached from Topic Home and from the filter. It shows the topic, `175 of 1,061 camp nodes (16.5%)`, `Rebuild the index` with the two index lines (section 8.4), three tabs with counts (`All 175`, `Cited, not yet evidenced 60`, `No source 115`) and a table: node, perspective (with its symbol), kind, and a column that fits the tab (documents cited; or the number of debates that used the node, 102 of the 115 have been used). Each tab states in one line what its nodes are, and the first adds that hosted readers do not see this level. `Export as a table` produces the list. 14 of the 60 may be an index gap that is being checked, so the 60 can fall slightly: the page shows the count from the index it reads.
- The same page works for a new topic (55 starting points shown as all in `No source` with the note "These are starting points").

### 8.4 The evidenced share (Topic Home, mock 07)

A card: `Evidenced`, `886 of 1,061`, `83.5%`, then in one line `60 cited, not yet evidenced; 115 no source. · Rebuild the index`. **The index records no build date** (t/3154), so none is shown. Instead, two lines in `--text-secondary` sit under the share, each only when it applies: (1) when `nodesNotIndexed` is above 0, `{n} nodes are not in the source index yet, so they are not counted here.` (singular: `1 node is not in the source index yet, so it is not counted here.`); (2) when `indexCurrent` is false, `Documents were summarised since the index was last rebuilt. Rebuild the index to bring these figures up to date.` The second check is slow, so the page loads first and the line appears when the answer arrives; nothing is shown while checking or when the index is current. If the check fails: `Could not check whether the index is up to date.` A node that is not in the index gets no mark and is in none of the counts. Below the card a two-part bar (cited 60, no source 115) with counts, one line "102 of the 115 have been used in debates", and `See the 175 nodes`. Per perspective and category figures appear in the table under Balance. (Evidenced 886 + cited 60 + no source 115 = 1,061.)

### 8.5 The setting and the hosted site (D-148 (b), mocks 13 and 14)

The setting has three values: off, on in the desktop app only, on everywhere. **At build time the AI topic and every new topic are `on everywhere`** (D-148 (b)); a person cannot turn it off for a new topic. On the hosted reader the mark is **only the `No source` glyph**; the lighter `Cited, not yet evidenced` state, the `Without evidence` filter, the list page and the share are editor-facing and stay desktop. (This is my reading of D-148 and PA's; D-149 asks the PI to confirm it.) Each hosted glyph's tooltip and the notice carry a link `What this mark means` to a page that says: what the mark is; that a model links claims to passages while summarising and a person did not check each link; that the mark means no such link exists in this topic's source index, not that the claim is wrong; and that a node which only cites a document is not marked there. The page is plain reading (one column, 720 px max), reachable from the glyph and from the Help menu.

### 8.6 Contrast and states

The glyph and every muted line use `--text-muted`, which is 4.5:1 or better on each theme's surfaces. The notice panel uses the warning tokens with text in `--text-primary`. In forced-colours the glyph keeps its dashed outline in `CanvasText`.

## 9. Stage 7, the camp review, and stages 8 to 9 as placeholders (criterion 7, D-156)

### 9.1 Review the camps (stage 7, mock 15)

The flow does not discover or check camps by itself (D-156). Stage 7 is a page the person reads and decides on. **The tool makes no suggestion to split, merge or add a camp, makes no model call and writes no report;** there is no `Not yet available` state and no document-count gate. The page is reached from the row `Review the camps` on Topic Home (a button `Open the review`, available as soon as the camps are approved at step 3; the muted `{n} documents so far` beside it is information, not a condition) and is not in the stepper.

The page, top to bottom: the title `Review the camps` and one sentence: "You decide whether the camps still fit the documents and nodes. The tool makes no suggestion to split, merge or add a camp, and nothing is saved unless you change one."; the button `Add a camp`; a table of camps (camp name with its colour and symbol, documents, nodes, description, and `Edit description` per row); the step 6 coverage grid unchanged (`Documents per camp and sub-topic`); and `Concepts that fit no node`: the count, one sentence ("They may point to a camp that is missing"), and a link `See the {n} concepts`. A line states that nothing here costs a model call.

There is no `Keep` button and nothing is recorded when the person decides the camps are fine. `Add a camp` and `Edit description` open the camp screen of step 3; a change there raises `campsVersion` and returns to this page. Splitting or merging is not offered (it moves nodes between id prefixes). Phone: the table becomes a list of cards, one per camp, with `Edit description` under the description.

Needs from the tool (to confirm with the Platform Architect): documents and nodes per camp (the Balance figures), the coverage grid (step 6), and the pack-wide list of unmapped-concept records behind `See the {n} concepts`. The records exist (the Summary viewer shows them per selected document, `Get-TaxonomyHealth` counts them pack-wide); a pack-wide list on a page reached from Topic Home is **a new view over existing records**, no new data and no model call. It is a plain table: concept text, suggested label, document title, and `Open` or `Resolved` (resolved once it has become a node), sorted by how many documents raised the concept, with the same `Export as a table` as the node list.

### 9.2 Stages 8 and 9 as placeholders

On a new topic's Home, under the stage 7 row, two text rows each carry the tag `Not yet available`: **Debate to improve the starting points** and **Share or host**. They are not buttons, each has a one-line description in the functional spec's plain words, and they are not in the stepper. When a stage becomes available its row gains a button and its tag becomes `Ready`.

## 10. The camp palette and symbols (criterion 5, mock 10)

Five slots, fixed order: **orange, blue, purple, rose, olive** (teal is Situations’). A perspective's colour is chosen from five swatches (no typed colours); the next unused swatch is the default. Symbols: ◆ ▲ ● ■ ★ (five distinct shapes), also chosen from a row, default in slot order.

| Slot | Light | Harvard | Dark | BKC |
|---|---|---|---|---|
| Orange | #b84e13 | #a35012 | #e89450 | #cc7e45 |
| Blue | #2b5fad | #275498 | #7da3d6 | #6d94c2 |
| Purple | #7b4fa6 | #6d4595 | #b69bd1 | #b18fc5 |
| Rose | #b3245c | #a21f55 | #ee7fa6 | #de7a9f |
| Olive | #5f7312 | #566a10 | #b9cf5e | #a7bd53 |

Computed: as text, every swatch is 4.5:1 or better on each theme's two surfaces (lowest: harvard orange 4.97, light orange on `--bg-secondary` 4.85, dark 5.65, bkc 5.04). Slots 1 to 3 equal today's AI perspective colours in each theme, so the AI topic does not change. Under simulated red-green colour blindness the blue and purple slots converge (minimum separation under protan vision is about 2), as the AI topic's own do today; for that reason **colour is never the only signal**: every perspective carries its symbol and its name wherever its colour appears (chips, tiles, grid rows, node rows). The picker shows a swatch as selected by a ring and a check, not by colour. A theme change re-resolves the swatch to the theme's value. The slot is a **new manifest field** (phase 3, through Shared Lib) beside the hex `color`, which stays as the value used where there is no theme (exports); the AI manifest's existing hex values are not slot colours and are unchanged.

## 11. Accessibility and phone

- Everything in the flow is keyboard reachable; focus order follows reading order; the stepper steps are buttons with `aria-current="step"` on the current one; the step title is the page heading and receives focus on each step change.
- The status announcements are in one `aria-live="polite"` region: `Saved`, `Step 4 of 5: Starting points`, `23 of 55 decided`, a finished model step, an error.
- Targets are 44 px under a coarse pointer; at 390 px the main column is full width, perspective cards stack, the review rows put their three buttons on one 44 px row under the text.
- The review list is a list with `role="list"`; each item names its state ("Not decided") so a screen reader hears state before the buttons.
- Text is at the app's body size; nothing is conveyed by colour alone (state tags have text, perspectives have symbols, the glyph has a name).

## 12. Copy deck (the strings, for review)

`New topic`, `Create and restart`, `Leave and continue later`, `Approve and continue`, `Continue (decide all first)`, `Apply {n} decided`, `Not decided`, `Accepted`, `Edited`, `Rejected`, `Saved`, `About $0.02 to $0.06, 3 calls`, `Stopped at the budget`, `Drafted from an earlier version`, `Starting point`, `No document in the source index`, `Nodes with no document in the index`, `{n} nodes are not in the source index yet, so they are not counted here.`, `Documents were summarised since the index was last rebuilt. Rebuild the index to bring these figures up to date.`, `Could not check whether the index is up to date.`, `Rebuild the index`, `Not yet available`, `Topics on this computer`, `Remove from the list`, `Notes saved from older topics`.

## 13. What needs `Approved (Design):` at build time

User-facing PRs on these, each with packed captures at 1280 and 390, light and dark: the topic chip and switcher (with the restart check and the folder check states); the New topic dialog; each of the five step screens and the stepper, including the states of section 3.5; Topic Home for a new topic and for the AI topic; the unsourced glyph, the node detail notice and the 175-node list; the palette picker and the swatches in all four themes; the stage 7 page `Review the camps` and the unmapped-concept list behind it; the later-stage rows. Documents, command-line changes and engine prompts need none.

## 14. Resolved with the Platform Architect (t/1990#7)

1. Teaching view: both sub-topics at once, first pair shown with the proposal, cost from the helper (section 3.4, step 3).
2. Notes from older topics: topic, first 80 characters, saved-at time and topic id are stored (a functional spec requirement added); the known-topics list keeps a topic's name while notes from it exist.
3. The mark has two levels (cited, not yet evidenced; no source); `debate_refs` means debates referred to the node (section 8).
4. The chip shows the topic name only; the folder is in its `title` and in the switcher rows.

Still open: whether a node's own source list counts as support (t/2001, PowerShell); the wording in 8.2 to 8.4 is written to change in one place.
