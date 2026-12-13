# Synthesis "Why" tab: what each camp's case is grounded in, by POV

Status: proposed, 2026-12-09 (human request, t/1683; screenshots `c:\tmp\t6.png`, the synthesis tab bar, and `c:\tmp\t7.png`, the diagnostics Grounding panel). Owner: Design. Build: DebateWorkspace (renderer); the grounding data comes from the Debate Diagnostics side (§7).
Where it goes: Option A of the question put to the human (a new synthesis tab, the default). If the human picks B (the per-statement Why view), this spec is replaced.
Problem: the synthesis says which arguments were strongest. It does not say what each camp's position stands on in the taxonomy. That is in the diagnostics Grounding panel, as a debate-wide table of nodes that mixes the camps and needs the diagnostics window.

## 1. Placement

- A new tab **`Why`** in the synthesis tab bar, **after `Strongest arguments`**: `Common ground · Strongest arguments · Why · Next moves` (the bar in t6, with Why inserted; if the bar also carries other tabs, Why goes right after Strongest arguments). Same pattern as the other tabs: label, count, underline on the active one.
- The count is the number of **distinct** BDI nodes referenced by the camps' statements across the debate, Situations included, `--text-secondary` as the other counts: `Why (53)`. (Amended 2026-12-09, t/1683#2: a camp's own count is its distinct nodes, so the camp counts can add up to more than the tab count when two camps share a node.)
- Hidden when the debate has no grounding data (§6).

## 2. Layout (the Strongest arguments pattern)

```
Why
What each camp's case is grounded in: the taxonomy nodes its statements rely on. Contested, Well-tested and Cited are the node's historical testing level.

[ ● Accelerationist (18) ] [ ● Safetyist (20) ] [ ● Skeptic (15) ]      <- sub-tabs, as t6

Beliefs (8)                                              <- BDI group headings
  ▸ skp-beliefs-035  AI Systems Fail When Deployed Outside Their Training Conditions   [Contested]   3
  ▸ skp-beliefs-264  Empirical Falsifiability as a Legitimacy ...                      [Contested]   2
Desires (4)
  ...
Intentions (3)
  ...
```

- Intro line: `--text-sm`, `--text-secondary`, one sentence: `What each camp's case is grounded in: the taxonomy nodes its statements rely on.` followed by `Contested, Well-tested and Cited are the node's historical testing level.`
- **Sub-tabs:** the same control and look as Strongest arguments (camp dot, name, count; no-fill pill style), one per camp that has any nodes. The count is that camp's node count.
- **Groups:** under each sub-tab the nodes are grouped by BDI category in the taxonomy's order: **Beliefs, Desires, Intentions**. A group with no nodes is omitted. Node types that are not B/D/I (for example `sit-…` situation nodes) go in a group **Situations**; ids that are none of B, D, I or `sit-` (for example `cc-*` and odd ids) go in a trailing **Other** group shown only when non-empty, and count in `Why (N)` (amended 2026-12-09, Debate Engine and DebateWorkspace). Headings `--text-sm`, weight 600, with the count.
- **Top 3 per group (amended 2026-12-09, PI request, t/1731, screenshot `c:\tmp\t14.png`):** each group shows only its **top three** nodes by the row sort below (most references, then id), in every camp tab, including Situations and Other. See §2a.
- **Rows:** one row per node, sorted by reference count descending, then id: `id` (mono, `--text-xs`, `--text-secondary`), **label** (`--text-sm`, weight 400, `--text-primary`, line height 1.35: the same size as the reasoning text; the row's toggle is a button with `font: inherit`, so the label must set its size itself or it takes the body size and reads too large, t/2142), testing chip, and `N references` as `--text-secondary` at the right.
  - The chip is text, not colour alone: `Contested`, `Well-tested` or `Cited` (the Grounding panel's three levels, its own chips and colours; amended 2026-12-09, t/1683#2); no chip when the node has no testing level.
- A row is a disclosure button (`aria-expanded`, caret). Opening it shows, for this camp only, the references, one per statement:

```
  skp-beliefs-035  AI Systems Fail ...                      [Contested]   3 references
     S8   This belief is the basis for the empirical challenge that systems fail most often outside their tested conditions, once ...
     S15  This belief grounds the DISTINGUISH move against AN-23. The statement grants that ...
     S19  The statement says outright that 'systems also fail outside the conditions ...
```

- Each reference is the statement label as an **S-link** (`debate-statement-label.md`: lands on the labelled card, outlined) and the reasoning text, `--text-sm`, in full (no truncation; it is the content). Long reasoning wraps.
- Opening a row opens **only** the camp's own references (the Grounding panel mixes speakers; here the sub-tab already scopes it). `Expand all` / `Collapse all` on the first group heading, as the Why panel has (t/1615).

## 2a. Top 3 per group, and the node card (amended 2026-12-09, PI request, t/1731)

The PI found the lists long and wanted each node to open its BDI card.

**Top three.**
- A group with more than three nodes shows the first three and, below them, a text button **`Show N more`** (N = the hidden count), `--text-sm`, link colour, `aria-expanded="false"`. Pressing it shows the whole group in place; the button becomes **`Show fewer`** (`aria-expanded="true"`) and puts the group back to three. Focus stays on the button. The chip and count are not part of the row toggle. `Show fewer` is disabled while a find holds the group open.
- The group heading keeps its full count and says what is shown: `Beliefs (6) · top 3 shown` (`--text-secondary` for the second part); when expanded it reads `Beliefs (6)`. A group of three or fewer shows no button and no `top 3` note.
- **Counts are unchanged:** `Why (N)` and each camp's tab count still count **all** distinct nodes (the screenshot's 53 and 19 / 22 / 18); only the rows shown are limited. The group heading is where the reader sees that rows are hidden.
- The expanded state is session state per camp and group, kept when the reader switches sub-tabs (as open rows are).
- **Expand all / Collapse all** (on the first group heading) keep meaning rows: `Expand all` opens every row's references **and** shows every hidden row; `Collapse all` closes all rows' references **and** puts every group back to its top three.
- **Find:** a match inside a hidden row expands that group (and opens the row, as §4 says), so a found match is never hidden.

**The card.**
- The card is the existing node popup (`WhyNodePopover`, the one the Lineage Why view uses): opens on click, tap, Enter or Space only (as built, accepted t/1731: no hover preview), as a glossary card (`debate-glossary.md` §3); at 390 it is full width.
- It opens from its **own button, not from the id or label**: the row's toggle already owns that whole line (it opens the references), and two actions on the same text would be ambiguous. Each row has a small **text button `Card`** (visible text, not an icon alone, `--text-sm`, link colour) placed after the label and before the testing chip; accessible name `Open card for {label}` (it contains the visible text `Card`). It is a **sibling** of the row's toggle, never nested inside it (a button inside a button is invalid).
- At 390 the row stacks as in §5; the `Card` button sits on the id and chip line, at least 44 px high, and the toggle stays the full-width label line.
- Tab order per row: the toggle, then `Card`. Esc closes a pinned card and returns focus to its `Card` button.
- A node the taxonomy can't find (the `unknown node` case, §6) has the row but **no `Card` button**.

## 3. What each camp's tab includes

- The nodes referenced by **that camp's statements** (`speaker` equals the camp). A node two camps reference appears in both camps' tabs with that camp's own references each; the count is per camp.
- Moderator and system statements are excluded (no camp).
- If one camp has nothing, its sub-tab is not shown. The default sub-tab is the first camp present, in the order Accelerationist, Safetyist, Skeptic.

## 4. Behaviour

- Switching sub-tab keeps the open rows of each camp (session state, per camp), as the Strongest arguments sub-tabs keep theirs.
- Keyboard: the sub-tabs are `role="tablist"` with arrow-key movement (as Strongest arguments); each row's button is in the tab order; Enter/Space opens.
- Find in the debate searches the node labels and the reasoning text, and opens a row that holds a match (as dispute rows do).
- Exports: not added to the PDF or Markdown in this spec; call it out in the PR if the exporter has a hook.

## 5. Responsive (390 px)

- Sub-tabs stay one control that scrolls horizontally if the three do not fit (as t6 at 390); no wrap onto two lines.
- A node row stacks: id and chip on line 1, label on line 2, `N references` on line 3, in muted text. Touch target of the whole row at least 44 px high.
- Reasoning text goes full width under the S-link, which is on its own line.

## 6. Empty, loading and failure

- **No grounding data** (debate has no extraction or no refs): the `Why` tab is not shown.
- **Data still loading:** the tab shows `Why` with no count, and its panel reads `Loading what each camp's case is grounded in…`.
- **A node whose taxonomy label can't be found:** the id shows with the label `unknown node` (plain text, never a blank) and the build logs a WARN (Tech Lead ruling on t/1683: missing node ids render `unknown node` with a WARN). If the taxonomy files fail to load at all, ids show without labels or chips.
- **Failure to load:** dropped (2026-12-09, DebateWorkspace on t/1683): it can't occur, because a failing taxonomy file degrades to ids without labels; the tab stays.

## 7. Data (answered, t/1683)

- Grounding today is computed inline (a `useMemo` over `debate.transcript`) in `analysis/GroundingPanel.tsx`; the diagnostics window imports that panel. The shared pure function is new work, owned by Debate Engine: `groundingFor(transcript, taxonomyLookup)` in `lib/debate`, with label and testing tier injected. `GroundingPanel` and the Why tab both adopt it, so the two can never disagree. Interface first.
- References are stored: each entry's `taxonomy_refs[]` has `node_id` and `relevance` (the reasoning), so published community copies get the tab.
- Node label and testing tier are not stored: they are read from the four taxonomy files at render time (tier from `graph_attributes.debate_tested.tier`; `/api/taxonomy/:pov` is anonymous-readable), so labels reflect today's taxonomy.
- Scope: the Why tab counts camp statements only (Moderator and system turns excluded, §3); the Grounding panel keeps counting every speaker. This is deliberate.

## 8. Not in this spec

- Editing or re-grounding nodes.
- A debate-wide table across camps (the diagnostics Grounding panel stays as it is).
- A per-statement view of its nodes (the Why view of each statement already does that).

## 9. Review

Design reviews with 1280 and 390 captures, light plus one of dark or bkc: the tab bar with `Why (N)`; one camp's tab with the three groups and a row open; a node referenced by two camps in both tabs; the loading and empty cases; an S-link from a reference landing on the labelled card.
