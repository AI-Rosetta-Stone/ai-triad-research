# Debate page as three views: Report / Brief / Transcript

Status: proposed, 2026-12-09 (PI request on t/1765; spec ticket t/1766). Owner: Design. Build: DebateWorkspace (t/1768), breadcrumb sub-crumbs Rosetta Stone (t/1767, interface fixed on t/1765#1). Builds on `debate-outline-scroll-spy.md` (outline look and scroll-spy), `debate-why-tab.md`, `debate-statement-label.md`. The PI's list and the TL's decisions on t/1765#1 are settled and not reopened here; this file settles the seven edge cases.

## 0. The model, in one paragraph

A debate page shows exactly one **view** at a time: **Report** (the synthesis, flattened), **Brief** (header block, then every statement in its brief form) or **Transcript** (the same page as Brief, every statement in its Full form). The outline lists the three views; the active one is expanded to its sections, which are scroll targets with scroll-spy. The view is in the URL (`?view=report|brief|transcript`). There is no Brief/Full toggle any more: the view sets it.

## 1. Outline (desktop)

The outline rail keeps today's look (`debate-outline-scroll-spy.md` §2). New structure: three **view rows** at the top level; only the active view shows its sections under it.

```
OUTLINE
▾ REPORT                  <- active view row: weight 700, 3px left bar (aria-current="page")
    Conclusions           <- current section: the scroll-spy cue
    Disputes (3)
    Common ground (10)
    Strongest arguments (3)
    Why (53)
    Cruxes (2)
    Open questions (2)
    Next moves (2)
▸ BRIEF
▸ TRANSCRIPT
```

```
OUTLINE
▸ REPORT
▾ BRIEF
    Opening statement
    Cross examination
      Round 1
      Round 2         <- current
    Fact check
      Fact check 1
      Fact check 2
    Terms (25)
▸ TRANSCRIPT
```

- A view row is a button (`▸` collapsed, `▾` active). Pressing an inactive view switches to it (§3). Pressing the active row scrolls to the top of the view. An inactive view's sections are never listed (no accordion to open them without switching).
- **Report sections, in this order:** Conclusions, Disputes, then the former tabs in the panel's own order (`TAB_ORDER` in `SynthesisPanel.tsx`): Common ground, Strongest arguments, Why, **Cruxes, Open questions**, Next moves. Cruxes and Open questions are not dropped by this change; like every former tab, a section with no items is omitted (§5). The dispute chips that today say 'show it in the Cruxes tab, filtered to D2' keep working: they scroll to the Cruxes (or Open questions) section with the same filter applied and its clear control, and their `aria-label` says 'section' instead of 'tab'.
- Counts in parentheses on Report sections are the item counts the page shows; a section with zero items is omitted from the outline and the page (§5).
- Brief and Transcript have the same outline. Only the content form differs.
- Disabled Report: §5.

## 2. Outline at 390 (and any width where the outline is the `Outline ▸` button)

```
+--------------------------------+      +--------------------------------+
| ←  Microsoft's AI Safety Prop… |      | OUTLINE                    ✕  |
+--------------------------------+      | [ Report | Brief | Transcript ] |
| [ Brief · Round 2        ▸ ]   |      |  Opening statement             |
|                                |      |  Cross examination             |
|  (page content)                |      |    Round 1                     |
+--------------------------------+      |  ▌ Round 2                     |
                                        |  Fact check 1 ...              |
                                        +--------------------------------+
```

- The button shows the **view and the current section**: `Brief · Round 2` (view in weight 600, section muted, one line, ellipsized in the section first). `aria-label="Outline: Brief, Round 2"`; it updates silently as the reader scrolls (`debate-outline-scroll-spy.md` §4).
- The sheet opens with the three views as a **segmented control** at the top (three equal buttons, 44 px high, the active one filled, `aria-pressed`), then the active view's sections below, as in §1 but flat. A disabled Report shows `Report` greyed with the hint (§5).
- Pressing a view in the sheet **switches the view and keeps the sheet open**, showing the new view's sections (so a reader can switch and pick a section in one visit). Pressing a section closes the sheet and jumps. Esc, the ✕ and the scrim close it; focus returns to the button.
- At 390 the page header block is the page's own (§4); the sticky breadcrumb bar is `← {title}` only (§7).

## 3. Switching views (behaviour, focus, ARIA)

- **What happens:** the page content is replaced by the new view, the page scrolls to its top, a history entry is pushed (`?view=`), and the title of the browser tab is unchanged. Sub-item clicks and scroll-spy never push history (t/1765).
- **Focus:** stays on the view button the user pressed (it does not move into the content). The content region gets no focus ring. Exception: browser Back and forward restore the view and leave focus where it is.
- **Announcement:** one polite live-region message on a user-initiated switch only: `Brief view, 30 statements` (Report: `Report view, 6 sections`). Scroll-spy and Back are not announced (the breadcrumb and the outline `aria-current` carry the state).
- **ARIA:** the outline is a **`nav` labelled "Debate outline" holding nested lists of buttons**, not an ARIA tree (a tree needs roving arrow keys and the page has none; the scroll-spy spec uses `aria-current="location"` on the current section, kept). The active view row has `aria-current="page"`, the current section `aria-current="location"`. The view rows are ordinary buttons in the Tab order; the sections of the active view follow them. Enter and Space activate.
- **Show in transcript** (Report): switches to Transcript and scrolls to the statement; a history push, so Back returns to the dispute. The target statement gets a 2 s outline highlight (not colour alone: 2 px solid ring) and focus moves to its heading.
- **Scroll position:** switching by click starts at the top of the new view. Back restores the previous view at the position the browser remembers.
- **URL rules:** a link with `?view=report` and no synthesis falls back to Brief with a history `replace`, no error message. An unknown value is Brief.

## 4. The header block, per view

| View | Header | Notes |
|---|---|---|
| Report | **slim bar**: title (one line, ellipsis) + `More ▾` | no debaters strip, no View control. More must stay reachable (Find, Export, Share, Manage terms live there). |
| Brief | full header block as today minus the Brief/Full toggle and the Manage terms button: title, `View: Statement / Why / How`, `More ▾`, then the debaters strip | |
| Transcript | identical to Brief | the title, debaters and View control are the same; only the statements differ |

```
Report:        Microsoft's AI Safety Proposal                          [More ▾]
               ----------------------------------------------------------------
               Conclusions ...

Brief/Transcript:
               blogs.microsoft.com/...-cant-wait
               View [Statement|Why|How]                                 [More ▾]
               DEBATERS  Accelerationist 4 turns | Safetyist 4 turns | Skeptic 4 turns
```

- The `View: Statement / Why / How` control is per-statement, so it is absent in Report.
- At 390 the header block stacks: title, the View control (full width), the debaters as a horizontal scroller as today, `More ▾` at the title's right. The slim bar on Report keeps title and `More ▾` on one line.

## 5. Empty and running states

- **Debate running, no synthesis:** the default view is Brief. `Report` is shown but `aria-disabled="true"` (focusable), muted, with a second line `Not ready yet` in the outline and the sheet; activating it does nothing and raises an info toast `The report is written when the debate finishes.`
- **Synthesis arrives while the reader is on Brief or Transcript:** Report becomes active in the outline (`Not ready yet` goes away). **No automatic switch, no toast, no badge.** The reader chooses.
- **Report with sections missing:** a section with no items is omitted from the outline and the page (no empty headings, no `(0)`). If only Conclusions has content, Report is Conclusions alone.
- **No fact checks:** the Fact check group is absent from the outline and the page (as today). **No terms:** `Terms` is absent. **No cross examination yet:** the group is absent until a round exists.
- **Closed debate with a failed synthesis:** Report is disabled as above with the hint `The report could not be written. Open More to retry.`; Brief stays the default.
- **Loading:** the outline lists the three views at once, the active one with a skeleton of its sections until the data is in.

## 6. The More menu

Order and groups (current menu in `debateMoreItems.ts`, with the two changes of the PI):

```
Debate setup
Manage terms (13)        <- moved here from the header, keeps its count and its existing visibility rule
Comments
Diagnostics
Find in debate
─────────────
Export  (group: JSON, Markdown (brief), Plain Text, PDF, ...)
Share with Community     <- was 'Share'; the busy label stays 'Sharing…'
```

- **Separators are as built today** (`debateMoreItems.ts`): one before the Export group, and none before Share when an Export group exists (a separator goes before Share only when there is no Export group). This spec adds no separator.
- `Manage terms (N)` opens the same dialog as the old button, with focus returning to `More` on close.
- `Share with Community` keeps its enabled/disabled rules and title. The library row says `Submit to Community` for the same action (t/1745); this menu follows the PI's wording. No change to the library here.

## 7. Breadcrumb with a sub-trail

Crumbs: `Debate › {title} › {view} › {group} › {section}` (for example `Debate › Microsoft's AI Safety Proposal › Brief › Cross examination › Round 2`). The deepest crumb is the current location (`aria-current="location"`); the view crumb is a button to the top of that view. Updates from scroll-spy are silent.

Shrink order when the bar is too narrow, until it fits:

1. The **title** crumb ellipsizes first, down to 12 characters.
2. The **group** crumb ellipsizes next, down to 8 characters.
3. The **view and group** crumbs collapse into a single `…` button that opens a small menu listing them (each is a link to its place; the menu closes on selection; focus returns to `…`).
4. **If the title cannot keep 12 characters** (t/1788#6: at 540 the bar showed `Debate > S. > … > Opening statement`), it is not shown as a stub: the title, view and group collapse together into the `…` menu, giving `Debate > … > Opening statement`. The menu lists title, view and group as items. The title already heads the page and the outline button names the section.
5. `Debate` and the deepest crumb never collapse.

At **390** the bar shows only `← {title}`, no sub-crumbs: the outline button (§2) already says `Brief · Round 2`, and repeating it would leave no room for the title. The back arrow and its history rules are unchanged (sub-crumbs are ignored by it, as fixed on t/1765).

## 8. Find across views

- **Find searches the current view only.** The count reads `3 of 12 in Brief`. Report, Brief and Transcript hold different text, and silently jumping between them would change the page under the reader.
- **No match here, matches elsewhere:** the Find bar says `No matches in Brief. 4 in Transcript.` with a button `Show in Transcript` (a normal view switch, §3, with the first match scrolled to and highlighted). When a term exists in neither Brief nor Transcript but in Report, the same line names Report. When it exists nowhere: `No matches.`
- Switching view keeps the Find bar open and its query, and re-runs the search in the new view; the match counter resets to the first match.
- Brief and Transcript share the statements, so a term in a Brief statement is in Transcript too; the other-view hint therefore usually offers Transcript (the full text) first.

## 9. States and a11y checklist for review

- 1280 and 390, harvard plus one of dark or bkc: Report with all sections; Report with only Conclusions; Brief; Transcript; running debate (Report disabled); the sheet with the segmented control; slim Report bar; the five-crumb bar at 1280, at a narrow width with `…`, and at 390.
- Keyboard: Tab reaches the three view rows, then the active view's sections; Enter switches; focus stays on the pressed view row; the live-region message names the view; Back restores the view.
- Contrast and the not-colour-alone cue follow `debate-outline-scroll-spy.md` §2.

## 10. Not in this spec

- Remembering the last-used view per user (the URL and the default rule decide).
- A fourth view, or reordering the views.
- Changes to Statement / Why / How content, or to any Report section's own layout (`debate-why-tab.md`, `debate-statement-label.md` stand; t/1757 wording is already specified).
