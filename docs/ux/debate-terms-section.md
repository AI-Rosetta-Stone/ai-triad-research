# Debate outline "Terms" section (t/1600, parent t/1599)

**Author:** Design. **Status:** ready for DebateWorkspace (t/1602) once the lib function (t/1601, `findEntityMentions`) publishes its result shape. PI request t/1599: one place that lists everything the debate refers to, each item opening its card. TL plan: t/1599#1 (read-only, no new stored data). Builds on `debate-glossary.md` (t/1533): the marker, the `DebateTerm` card and the entity card are reused, not redrawn.

## 1. What it is

A reader opens a debate and meets "the merged design", "METR", "California Privacy Protection Agency". Today each is explained only where a glossary term is marked. The Terms section is the **index of those**: every glossary term (both layers) plus every approved entity and organization the transcript and synthesis mention, grouped, each opening the card it already has.

It is for **readers first**: signed out, community, desktop, web. It is read-only. Administration (define, hide, edit) stays where it is (section 7).

## 2. Placement (recommendation)

**Where the list lives: a section at the end of the debate page, reached from one new outline item.** Not a list inside the outline column.

| Option | Pros | Cons |
|---|---|---|
| **A. Outline item `Terms (N)` that jumps to a full-width Terms section after the Fact Check block** (recommended) | The outline stays a short navigator (it is about 160 px wide and holds sections, rounds, fact checks). The row needs width: name, first turn, count, turn links, a type group. The same layout serves 1280 and the phone. Mirrors how Fact Check works (an item plus a section) | A reader must scroll to the end (the outline item does that for them) |
| B. The list inside the outline column | Always visible while reading; a card opens without losing place | 160 px fits only a name; no room for counts and turn links; dozens of entities make the outline longer than the debate; on phone the outline is a closed disclosure anyway |
| C. A dialog (like the admin Terms list) | One implementation | Hides the index behind a click; readers never find it; fights the "Terms" button that already exists for admins |

**Outline item.** `Terms (N)` is the last item of the outline, after `Fact Check` and its numbered sub-items; `N` is the number of rows. It is a plain section item (same style as `Fact Check`), tooltip `Terms, organizations and people this debate refers to`. Omitted entirely when there are no rows (as Fact Check is when there are none). On phone the outline is the closed disclosure above the transcript (`OUTLINE_NARROW_QUERY`); the item is its last entry.

**The section.** After the last transcript entry and the Fact Check block, before the footer or "Back to top" row, a section with an `h2` `Terms` and a muted count (`23`). It is always expanded (it is the point of the item; a collapsed index would hide what the outline item promised).

## 3. Grouping, order and what counts as a row

Four groups, always in this order, each with an `h3` and its count; an empty group is not drawn:

1. **Coined terms**: glossary entries of `kind: 'text'` (both layers merged, suppressed ones left out).
2. **Organizations**: entities of registry type `institution`, plus glossary entries linked to one.
3. **People**: entities of type person, plus glossary entries linked to one.
4. **Other entities**: every other approved entity type (`legislation`, `event`, `artifact`).

Rules:
- A glossary entry with `entity_ref` is **one row** in its entity's group, not two (TL plan). Its card is the entity card, the row's name is the entity's name; if the debate's term differs, the row shows `as “the CPPA”` in muted text.
- Within a group, rows sort **A-Z** (amended 2026-12-09, human request, t/1684; this replaces the earlier first-appearance order): case-insensitive and accent-folding (an explicit `'en'` locale, `sensitivity: 'base'`, so `Émile` sorts with `Emile`; ties keep the first-turn order), no stripping of `the` or `a` (so `the shield` sits under T), numbers natural (`numeric: true`: `Order 14110` before `Order 14365`). `Show all N` caps at the first 10 in that order. The First, Mentions and Where columns are unchanged, so First is no longer ascending down the list. The group has no other sort.
- **Group tooltips (t/1684):** each group heading (Coined terms, Organizations, People, Other entities) is followed by a small info button, a native button with a 24 px icon and a 44 px touch target, named `About Coined terms` and so on. Click, Enter or Space opens a one-sentence popover under it (the app popover: click outside or Esc closes, focus returns to the button; no bottom sheet); the text is also its `aria-describedby`. Texts:
  - Coined terms: `Words or phrases this debate coined, or used with a special meaning. Each has a short definition.` (Corrected 2026-12-09, t/1684#2: vocabulary- and lineage-linked entries take the registry's definition.)
  - Organizations: `Organizations this debate names. They come from the shared registry, not from the debate.`
  - People: `People this debate names. They come from the shared registry, not from the debate.`
  - Other entities: `Laws, events and other items, such as reports, that this debate names. They come from the shared registry, not from the debate.` (Corrected 2026-12-09, t/1684#2: the registry types are legislation, event and artifact.)
- Only **approved** entities appear (TL plan); an unapproved or merged-away one is not listed.
- A term that matches nothing in the text (an admin entry with no occurrences) still lists, with count `0 mentions` and no turn links, so an admin sees it.

## 4. A row

At 768 px and wider each row is one line of four columns; a header row labels them.

```
TERM                              FIRST    MENTIONS   WHERE
the merged design                 S30      9          S30, S35, S37-S39 +3 more
METR                              S26      4          S26, S36, S38-S39
California Privacy Protection…    S12      2          S12, S14
```

| Column | Content |
|---|---|
| Term | The name as a **`DebateTerm` trigger** (the dotted underline, `cursor: help`). Click, tap, Enter or Space pins its card; hover or focus previews it, exactly as in running text (`debate-glossary.md` section 3). A coined term opens the text card; an entity opens the entity card; the card's `Edit` shows for admins only. A name that does not fit wraps, never truncates |
| First | The first turn as its statement label (`S30`), a button that scrolls the transcript to it, like the turn links in the card. `S` numbers are the on-screen statement labels (stored index + 1), as the card already shows them. In the synthesis only: `Synthesis` (a button to the panel) |
| Mentions | A count of occurrences in the transcript and the synthesis: `9`, header `Mentions`. A screen reader reads it as `9 mentions` (`1 mention`) |
| Where | Turn links in the card's pattern: runs collapse (`S37-S39`), more than 6 shows the first 5 and `+3 more`; each number a button that scrolls to that statement. `Synthesis` is one more link when the term appears there |

Nothing else per row: no type chip (the group says it), no origin line (that is the card's), no description snippet (the card has it). Density is the point: 30 rows should fit in about two screens.

**Jumping.** A turn link scrolls the transcript to that statement and gives it a brief focus (the same scroll behaviour the card's turn links have). It does not open the find bar.

## 5. Long lists, filter

- Up to 12 rows in all: no controls.
- **More than 12 rows:** a text field above the groups, `Filter terms`, filters by name and alias as you type (case-insensitive, substring). The count updates in the heading (`Terms 7 of 23`) and an `aria-live="polite"` status says `7 of 23 terms`. No matches: `No term matches “xyz”.` with a `Clear filter` button.
- **A group with more than 10 rows** shows its first 10 and a `Show all 34` button (becomes `Show fewer`). Filtering expands every group so a match is never hidden.

## 6. States

| State | Behaviour |
|---|---|
| Loading | The glossary rows are known at once and draw first. Entity mentions arrive later (the registry lookup, a time-bounded lib call): the section is drawn with the glossary rows and a muted line `Looking for organizations and people…` (`role="status"`) under the last group. When they arrive the rows are added in place (the groups re-sort A-Z) and the outline count updates. No layout shift above the rows; a spinner is not used |
| Nothing at all | The section and the outline item are not drawn (nothing to index) |
| Only glossary rows (no registry, e.g. anonymous with no public registry read) | Just the Coined terms group; no message (the absence of entities is not an error the reader can act on) |
| Entity lookup failed or timed out | Glossary rows stay; under them, muted: `Couldn’t look up organizations and people for this debate.` and a `Try again` button. A WARN is logged. The count shows what is listed |
| A card cannot load (entity gone, network) | The card's own states (`debate-glossary.md` section 3.2). The row stays |

## 7. Relation to the admin Terms dialog

Two different things, so the names must differ:

| | Terms section (this spec) | Admin dialog (t/1532) |
|---|---|---|
| Who | Everyone | Admins only |
| What | Everything the debate refers to; read-only | Only the glossary's own entries: define, edit, hide, revert, add |
| Where | End of the page, outline item | A toolbar button and a dialog |

**Recommendation:** rename the toolbar button and the dialog from `Terms` to **`Manage terms`** (the count stays: `Manage terms 7`, glossary entries only). The reader section keeps the name `Terms`. In the Terms section an admin additionally sees, in the section heading row, a link-style `Manage terms` that opens the same dialog; coined-term rows show `Edit` in their card as today. No admin controls appear in the rows themselves.

## 8. Phone (390 in the shell, 326 px content)

- The outline item sits in the closed outline disclosure; choosing it closes the disclosure and scrolls to the section.
- Rows become stacked cards (as the admin Terms list does under 600 px): the name (trigger) on the first line; below, `First S30 · 9 mentions` in muted text; below, the `Where` links. Each turn link and the first-turn button is at least 44 px high; the name is a 44 px target.
- The filter field is 16 px (no focus zoom) and full width; `Show all` buttons are 44 px high.
- Cards open as `DebateTerm` does at 390: `min(320px, 100vw - 16px)`, clamped, with the Close button.
- Nothing scrolls sideways.

## 9. Accessibility

- `<section aria-labelledby>` with the `h2`; each group an `h3` and a `<ul>`; each row an `<li>` (at 768 px and wider the header labels the columns visually; the DOM is the list, not a `role="table"`, so the phone stacking needs no change of semantics).
- The name trigger is a native button, `aria-haspopup="dialog"`, as `DebateTerm` already is. Turn buttons are named `Go to statement S30` (the visible `S30` is contained in it).
- The count in the heading, the filter result and the loading line are polite live regions; a failed lookup is `role="alert"`.
- Tab order is reading order: filter, then each group's rows (name, first turn, turn links), `Show all`.
- The dotted underline is the only marker, as elsewhere; group, count and header text carry the rest, so colour is never the only signal. Muted lines use `--text-secondary`.
- No animation; reduced motion irrelevant.

## 10. Tokens and components

No new tokens. Section and group headings use the existing heading styles of the Fact Check block; muted lines `--text-secondary` at `--text-xs`; the filter field is the glossary editor's text input; buttons are the existing `btn btn-sm` and link-style buttons. The marker and cards are `DebateTerm` and the entity card, unchanged.

## 11. Not specified (out of scope)

Creating registry entities from the list; a reader-visible definition editor; sorting options; mention highlighting in the transcript ("show every use"); per-term analytics; share-link and export versions of the section (phase 2 with share links).

## 12. Review at implementation

Desktop and web, anonymous and admin, on a debate with a glossary (b6fd58f0 after backfill, or the scratch debate used for t/1532): the outline item and its count; the section with all four groups, an entity row merged with a glossary entry, a term with `0 mentions`; the card from each row type; turn links and `Synthesis`; the filter above 12 rows and `Show all`; the loading line then rows added; the failed lookup and Try again; no section on a debate with nothing; 1280 and 390 in the shell; four themes with text contrast measured; keyboard-only pass; the toolbar button reads `Manage terms` for admins.
