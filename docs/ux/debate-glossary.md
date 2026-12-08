# Debate glossary: term marking, popups, entity card, "Define this term" editor (t/1533, parent t/1524)

**Author:** Design. **Status:** ready for DebateWorkspace (t/1532, HLD part F) once Rosetta Stone's bridge names (E) are published. HLD: `engineering/tech-lead/design/t1524-debate-glossary-hld.md` (§3.2 entry type, §3.5 admin flow, §3.6 surfaces). PI decisions in force: admin edits are visible to every reader; "Define this term" defaults to linking a similar entity.

The problem in one line: a debate coins a name ("the merged design") and later sections use it as if the reader knew it. The fix reads as one thing to the reader: a marked term opens a short definition.

## 1. Build against what exists

| Existing piece | Reuse |
|---|---|
| `shared/Term.tsx` + `Term.css` (t/1191): the app glossary term, dotted underline, hover/focus/tap card, WCAG 1.4.13 behaviour, viewport clamp | The **look and the open/close behaviour** of a debate term. Extend `Term` to take an entry object (HLD part E); do not build a second popup |
| Entity detail view and its provenance badge (`entity-mentions-detail.md` §5) | The entity card's provenance chip and the "Open entity" destination (DetailPane) |
| `.debate-find-match` (background plus underline), camp spans (`.pov-name`) | Stay as they are; a glossary term must remain readable inside both (section 2) |
| Semantic tint tokens, `--bg-panel`, `--border-color`, `--focus-ring` | All colours. No new tokens |

## 2. Marking a term in running text

**One marker: the app glossary's dotted underline** (`text-decoration: underline dotted; text-underline-offset: 2px`, colour inherited, `cursor: help`). A reader who has met "Steelman" in the app already knows it means "this has a definition". A generated, an admin and an entity-linked term all look the same; the origin is stated inside the popup, not in the text.

- **Every occurrence** is marked (PI: "whenever that text is used"), in the transcript and in every synthesis section. The underline is 1 px and takes the surrounding text colour, so a term used ten times does not shout.
- **Trigger is a `<button>`** (as `Term` already is), inheriting font and colour, no padding, so it flows in a sentence and wraps across lines.
- **Next to find highlights:** the find match keeps its background and solid underline; a term inside it keeps its dotted underline on top. Both signals stay visible. Check at review in all four themes; if the two underlines collide badly, the find highlight wins and the term underline moves to `text-decoration-style: dotted` with thickness 2 px inside `.debate-find-match`.
- **Inside camp spans** (`CampText`): the trigger inherits the camp colour (`color: inherit`).
- **Never nested:** the matcher must skip text already inside a link, a `.ref-link` button, a heading anchor or another term (a button inside a button is invalid and breaks keyboard use).
- **Loading:** the glossary arrives after the text. Marks appear without moving anything (an underline adds no width), so no layout shift. If the glossary fails to load, the text stays unmarked and nothing is shown to the reader (a WARN is logged).
- **A suppressed entry** is not marked for anyone.

## 3. The popup

Same trigger behaviour as `Term` (hover after 300 ms, keyboard focus, tap), with one change: this card can hold controls, so it has two modes.

| Mode | Opened by | Contains | Closes on |
|---|---|---|---|
| Preview | hover, or keyboard focus on the term | the content only, no buttons | pointer leaves the term and card, blur, Escape |
| Pinned | click, tap, Enter or Space on the term | the content plus the action row | Escape (focus returns to the term), a tap or click outside, the card's Close button on phone |

When pinned, the card follows the trigger in DOM order, so Tab from the term enters the card and Shift+Tab returns. A pinned card has `role="dialog"` (non-modal), `aria-label` = the term; a preview keeps `role="tooltip"` and `aria-describedby` as `Term` does. A second click on the term closes a pinned card. Escape on a nested card closes only the card, not the debate view.

Position: above the term, flipping below when there is no room, clamped to the viewport with an 8 px margin (as `Term`). Width `min(320px, 100vw - 16px)`; max height `60vh`, content scrolls inside. Text is `--text-sm` in `--text-primary` (a 60-word definition at `--text-xs` secondary is too faint to read; do not copy that detail from `Term`).

### 3.1 Text definition card

```
┌──────────────────────────────────────────┐
│ the merged design                        │  term, bold
│ A shared plan in which a fiduciary       │  definition, up to 60 words
│ collective holds the assets, with        │
│ reversion, custodian records and floor   │
│ payments, as worked out in turns 22-30.  │
│                                          │
│ From turns 22, 25, 30                    │  muted; each number a link
│ Generated from this debate               │  muted origin line
│ ─────────────────────────────────────── │  pinned only:
│ [Edit]                          [Close]  │  Edit is admin-only
└──────────────────────────────────────────┘
```

| Part | Spec |
|---|---|
| Term | The entry's `term` (display form), bold |
| Definition | Plain text only (Second Opinion condition 6, HLD §4a): always rendered as text, never as HTML or Markdown, in the card, the preview and the editor. Paragraph breaks are not supported (single block) |
| Turns | `From turns 22, 25, 30`; runs collapse (`22-30`); more than 6 shows the first 5 and `+3 more`. Each number is a link-style button that scrolls the transcript to that turn and closes the card. Omitted when `source_turns` is empty |
| Origin line | One of: `Generated from this debate` (origin `ai`); `Defined by an admin` (admin, not AI); `Drafted by AI, edited by an admin` (`drafted_by_ai`). Muted |
| Actions (pinned) | `Edit` (admin only, opens the editor on this entry); `Close` (phone only; elsewhere Escape and outside-click are enough) |

### 3.2 Entity card (`kind: 'entity'`)

```
┌──────────────────────────────────────────┐
│ California Privacy Protection Agency     │  entity name, bold
│ [Organization]  [AI-drafted]             │  type chip, provenance chip
│ The state agency that enforces the CCPA  │  description, 4 lines then
│ and runs rulemaking on automated…        │  "Show more"
│ Linked from this debate as "the CPPA"    │  only when the term differs
│ ─────────────────────────────────────── │
│ [Open entity]                   [Edit]   │
└──────────────────────────────────────────┘
```

- Data from the existing `GET /api/entity/:ref` through `resolveRef` (tombstones followed).
- Type chip and provenance chip are the entity detail view's own components; provenance wording `AI-drafted`, `Human-edited`, `Human-authored`. A short title attribute on the provenance chip explains it (`Written by an AI and not yet reviewed`, etc.).
- `Open entity` opens the entity in DetailPane and closes the card. `Edit` is admin-only and opens the editor.
- **States** (the card keeps its width, so nothing jumps):

| State | Body |
|---|---|
| Loading | The term in bold, then `Loading…` (muted, `role="status"`) |
| Error | `Couldn't load this entity.` and a `Retry` link button; the term stays bold above. Admin also sees `Edit` |
| Not found | `This entity no longer exists.` Admin also sees `Edit` (to relink or write a definition) |
| Redirected (merged) | Show the target entity, with muted `Merged from <old name>` under the chips |

## 4. "Define this term": admin entry points

Admin only. On desktop everyone is admin (`useIsAdmin`), so desktop users see these too; that is intended.

1. **Select text, then the floating action.** On selection end inside a statement or a synthesis section, a small button `Define this term` appears just above the selection (below it on touch, where the system menu sits above). Conditions: 2 to 80 characters after trimming, inside one block (not spanning statements). It disappears when the selection clears, on scroll past it, or on Escape. It is a normal `<button>` (44 px high on touch). It does not appear for a non-admin.
2. **A term's card, `Edit`**, opens the editor on that entry.
3. **The Terms list, `Add term`**, opens the editor with an empty term field. This is the keyboard path (select-and-click has no keyboard equivalent) and works without a selection.

## 5. The editor dialog

A modal dialog, title `Define this term` (`Edit term` when the term already has an entry). Width 560 px; on ≤600 px it is a full-height sheet with a sticky footer. Focus goes to the Term field on open (to the first radio when the term came from a selection and is prefilled); Escape asks to discard only if something changed.

```
Define this term
Everyone who opens this debate will see this definition.

Term             [ the merged design                    ]   12 / 80
Also known as    [the merge plan ×] [ add another…      ]    (max 10)

( ) Link to an existing entity
( ) Write a definition

 ...the panel of the chosen option...

 Appears in turns 30, 35 and 4 more.
 ┌ Preview: this is what readers will see ─────────┐
 │ (the real card, section 3)                       │
 └──────────────────────────────────────────────────┘

                          [Cancel]  [Save]
```

| Part | Spec |
|---|---|
| Intro line | `Everyone who opens this debate will see this definition.` Always shown (PI decision 1). For an entry that replaces a generated one: add `This replaces the generated definition.` |
| Term | Text field, prefilled from the selection, editable. 1-80 characters, counter `n / 80` (warning tone from 70). Label `Term` |
| Also known as | Chip input for aliases, up to 10. Helper: `Other ways this debate refers to it. Matched ignoring case, whole words only.` Enter or comma adds a chip; each chip has a remove button named `Remove <alias>`. At 10: the input is disabled with `Up to 10 names.` |
| Choice | Two radios, `Link to an existing entity` and `Write a definition`. Initial choice: Link when the search found a candidate (HLD §3.5 step 2), else Write |
| Appears in | Read-only line from the matcher: `Appears in turns 30, 35 and 4 more.` These become `source_turns` for a manual definition |
| Preview | The real card component (section 3, preview mode, text rendered as text) updating as the admin types. Labelled `Preview: this is what readers will see` |
| Save | Primary, disabled until the form is valid. `Saving…` while the request runs |

### 5.1 Link to an existing entity

The search starts when the dialog opens with a term, and again (debounced 400 ms) when the term field changes. It uses `GET /api/entities/similar?q=` (top 3 with scores).

| State | Panel |
|---|---|
| Searching | `Looking for a similar entity…` (`role="status"`) |
| Candidates | A radio list of up to 3: **name**, type chip, one-line description clipped, and `similarity 0.78` (muted; it is a cosine score, not a probability, so it is not shown as a percentage). The top candidate is preselected. Selecting a row shows its full description in the preview card |
| Search again | A text field `Search by another name` under the list; Enter searches that text instead of the term |
| No candidate | `No similar entity found.` and a link-style button `Write a definition instead` that switches the choice |
| Search failed | `Couldn't search the entity list. Write a definition instead, or try again.` with `Try again` |

Save is enabled once a candidate is selected. The entry is saved `kind: 'entity'` with `entity_ref`.

### 5.2 Write a definition

```
Definition
[ textarea, 4 rows                                        ]
12 / 60 words        Plain text, no formatting.        [Draft with AI]
```

- Counter counts words as the validator does. It shows muted up to 50, warning tone 51-60, danger tone above 60 (`64 / 60 words`); Save is disabled above 60, and the inline line reads `The limit is 60 words.` (never colour alone).
- `Draft with AI` is offered here and is the first action when no entity candidate passed (HLD acceptance: "the merged design" gets `Draft with AI`).

| Draft state | UI |
|---|---|
| Idle | Button `Draft with AI` |
| Drafting | Button `Drafting from turns 22-30…`, disabled; a `Cancel` link beside it; the textarea keeps what was there and is `aria-busy` |
| Drafted | Textarea filled; a muted line `AI draft: read it and edit before saving.`; the entry will carry `drafted_by_ai`. The button becomes `Draft again` (asks before replacing text the admin has edited: `Replace your edits with a new draft?`) |
| Failed | `Couldn't draft this term: <short reason>. Write it yourself, or try again.` with `Try again` |

An empty definition cannot be saved. An admin who clears an AI draft and types their own text keeps `drafted_by_ai` only if they started from the draft (HLD: "began as an AI draft").

### 5.3 Save outcomes

| Outcome | UI |
|---|---|
| Saved | The dialog closes; a toast `Defined “the merged design”. Everyone sees it now.` (`Updated` for an edit). The marks and card update in place |
| Conflict (`baseVersion`) | Banner in the dialog: `Someone else changed this debate's glossary. Reload to see their changes.` with `Reload glossary`; the admin's text is kept, and Save works after reload |
| 403 | `You no longer have permission to edit this glossary.` Save stays disabled |
| 400, field named | The server's field named on the right input: `Definition: 64 words, the limit is 60.` / `Term: must be 1 to 80 characters.` The dialog stays open |
| Network or 5xx | `Couldn't save. Your text is still here. Try again.` |

### 5.4 Editing an existing entry

When the term already has an entry the dialog opens on it, with two extra actions under the form, as link-style buttons:

- **Hide this term** (generated entry, or any): saves an admin entry with `suppressed: true`. Confirmation line: `Readers will no longer see a popup for this term.`
- **Revert to the generated definition** (only when an admin entry replaces a generated one): removes the admin entry. Asks `Remove your definition and show the generated one again?`

## 6. The Terms list (admin)

Entry: a `Terms` button in the debate's action bar (admin only), with the count as a muted number (`Terms 7`). DebateWorkspace places it in the existing action-bar slot per `debate-action-bar-redesign.md`; it opens a dialog `Terms in this debate`.

| Column | Content |
|---|---|
| Term | The term and its aliases muted beneath |
| Definition | `Definition` or `Entity: <name>` |
| Source | `Generated`, `Admin`, or `AI draft, edited` |
| Turns | `22-30` |
| Actions | `Edit`; `Hide` or `Show` |

- Hidden entries are listed dimmed with a `Hidden` tag and a `Show` button (the suppress flag removed).
- Sorted by first turn; the list scrolls inside the dialog.
- **Empty:** `No terms yet. Select a phrase in the debate and choose Define this term, or add one here.` with an `Add term` button. `Add term` is also in the dialog header at all times.
- **Phone:** the table becomes stacked rows (term, then source and turns, then actions), 44 px targets.

## 7. Accessibility

- Terms are native buttons in the sentence; Enter and Space pin, Escape closes and returns focus to the term. Every control in the card and editor is reachable by Tab in reading order, with `--focus-ring` visible.
- The preview card uses `role="tooltip"` with `aria-describedby`; the pinned card is a non-modal `role="dialog"` named by the term. The editor is a modal dialog with focus trapped and returned to the opener on close (the term or the floating button's anchor).
- The word counter, the search status, the draft status and the save banners are `role="status"` / `aria-live="polite"`; errors that block (400, 403, network) are `role="alert"`.
- Radios are a `fieldset` with a legend (`How to define it`). The candidate list is a radio group, not a listbox.
- Colour is never the only signal: counters change wording at the limit, the origin and provenance are stated in words, find highlights keep their underline.
- Reduced motion: the card appears with no animation.
- Contrast: card text `--text-primary` on `--bg-panel`; muted lines `--text-secondary` (not `--text-muted` below 14 px); counter tones use the semantic text tokens. Measure in all four themes (the review does).
- Touch: `Define this term`, turn links, the card's buttons and every editor control are at least 44 px high; the floating action never covers the selection handles.

## 8. Phone (390 in the real shell, 326 px content)

- Card: `min(320px, 100vw - 16px)`, `max-height: 60vh`, scrolls inside, `Close` button in the action row; outside tap closes.
- Editor: full-height sheet, sticky footer with Cancel and Save, inputs 16 px (no focus zoom), the preview collapses under a `Show preview` disclosure.
- Terms list: stacked rows.
- Check with the shell present (rail 64 px), not a bare harness.

## 9. Not specified

Creating registry entities from debate text ("Propose as entity", HLD phase 2); share-link glossaries (phase 2); a reader-visible glossary list (v1 is admin only: if the PI wants readers to see all terms, it is the same dialog without the actions); per-term analytics.

## 10. Review at implementation

On a desktop build and the website, anonymous and admin: terms marked in a transcript statement and in each synthesis section (b6fd58f0 after backfill: "merged design" at turns 30 and 35 and in every section), none inside links or `.ref-link`; preview and pinned card, text and entity, with loading, error and not-found states; the floating action on a selection, the Terms list and `Add term`; the editor with a candidate (CPPA preselects ent-467), with no candidate (Draft with AI offered), the draft states, each save outcome, edit, hide and revert; a term inside a find match and inside a camp span; keyboard-only pass for the whole flow; 1280 and 390 in the shell; four themes with text contrast measured.

## 11. Addendum (t/1605, PI 2026-12-08): one marker for every defined term, a stronger mark, vocabulary terms

The PI found the term mark too faint in running text, and that a vocabulary term in a statement looks different from a glossary term. One rule for all.

### 11.1 One marker for glossary, entity and vocabulary terms

Every defined term in running text (a coined glossary term, an entity-linked term, a Vocabulary term) is drawn the same way and opens the same kind of card. The card's content says which kind it is (section 3; vocabulary, 11.3). The old pale purple dotted mark on vocabulary terms goes away.

### 11.2 The mark

Keep the dotted underline (a reader already knows it from the app glossary) and make it **visible**: the underline becomes 2 px dotted in the accent text colour; the text keeps its own colour.

```css
.glossary-term-trigger {
  text-decoration: underline dotted 2px var(--accent-text);
  text-underline-offset: 3px;
}
.glossary-term-trigger:hover, .glossary-term-trigger[aria-expanded='true'] { text-decoration-style: solid; }
```

| Theme | `--accent-text` on page / secondary / panel (measured) |
|---|---|
| light | 6.18 / 5.91 / 5.01 |
| dark | 9.84 / 8.14 / 6.86 |
| bkc | 7.74 / 7.48 / 7.63 |
| harvard | 7.05 / 6.58 / 5.65 |

Every combination is above 3:1 for a graphical marker and above 4.5:1 as text. Why the underline and not the text colour (the PI's suggestion): running text already uses colour for **links** (accent colour, solid underline), **camp names** (camp colours) and **find hits** (a background). Colouring term text as well would make a term look like a link. A coloured 2 px dotted underline on unchanged text reads as a different thing from all three, and the dotted/solid difference keeps it apart from links; hover and open turn it solid. If the PI wants more, the next step is a faint tint behind the term (`--accent-bg`, never on find hits), not a text colour.

Coexistence: inside a find match the match keeps its background and its solid 1 px underline; the term's coloured dotted underline stays on top (check at review); inside a camp span the text keeps the camp colour and the underline is still accent-coloured (the underline colour is explicit, not `currentColor`). Not drawn inside links or `.ref-link`, as in section 2.

### 11.3 The vocabulary popup

A Vocabulary term is defined **per perspective**: in the Accelerationist's statement, "frontier" means what the Accelerationist's vocabulary says. The card is the section 3 card (preview on hover or focus; pinned on click, tap, Enter, Space), with this content:

```
┌──────────────────────────────────────────┐
│ frontier                                 │  the term, bold
│ ● As the Accelerationist uses it         │  camp dot and name, muted
│ The most capable AI systems at any time, │  that perspective's definition, as text
│ the ones that push what models can do.   │
│ ──────────────────────────────────────── │  pinned only:
│ [See other perspectives]        [Close]  │
└──────────────────────────────────────────┘
```

| Part | Spec |
|---|---|
| Title | The term as the vocabulary names it |
| Perspective line | A camp dot (the camp colour as a shape beside the text, never colour alone) and `As the <camp> uses it`, muted (`--text-secondary`, `--text-xs`) |
| Definition | The vocabulary entry's definition for the speaker of this statement, plain text |
| `See other perspectives` | Pinned card only. Closes the card and switches this statement to its Vocabulary view (the view that lists every perspective's definition of the terms in it), scrolls it to this term's entry, and moves focus to that entry's heading; a polite live region announces `Showing the Vocabulary view`. Shown only when at least one other perspective defines the term; the count is in the name when there are others: `See other perspectives (2)` |
| Only one perspective defines it | No button; a muted line `Only the <camp> defines this term here.` |
| Same words also a glossary term | The glossary (coined) definition leads, with its section 3 content; the vocabulary block follows under a rule, titled as above. One card, never two |
| Phone | As the section 3 card: `min(320px, 100vw - 16px)`, clamped, `Close` button, 44 px targets; `See other perspectives` is full width |

Accessibility: same trigger (button, `aria-haspopup="dialog"`), preview `role="tooltip"`, pinned non-modal dialog named by the term; the button's name is its visible text.

## 12. Addendum (t/1617, PI 2026-12-08): "Link to an existing item" searches every registry

The PI could not link NIST (an organization) because the editor searched entities only. The link search now covers **entities, organizations, vocabulary terms and intellectual lineage** in one search, and the admin picks the target. The stored shape is the TL's typed ref `{kind, id}` (t/1616); this section is the editor's UI. It replaces section 5.1.

### 12.1 The choice and the search

- **The radio** is renamed from `Link to an existing entity` to **`Link to an existing item`**, with the helper line `An entity, organization, vocabulary term or lineage category.`
- **One search field** replaces the old list plus the separate `Search by another name` field. Label `Find an item to link`, placeholder `Search entities, organizations, vocabulary and lineage`. It is prefilled with the term; it also searches each alias (`NIST` finds the organization with no extra typing). Debounced 400 ms. If the admin has typed in it, changing the Term field does not overwrite it.
- Results rank an **exact name, acronym or alias** first, then similar matches (the TL's resolver); the UI does not re-rank.

### 12.2 Results: grouped, one choice across all groups

```
Find an item to link
[ NIST                                         ]
5 results

Organizations
 (•) NIST   [Organization]  Exact match
     National Institute of Standards and Technology, a US agency that…
Entities
 ( ) NIST AI 800-4   [Entity · artifact]  Similar
     A NIST publication on…
Vocabulary
 ( ) standards   [Vocabulary]  Similar
Intellectual lineage
 ( ) (none)
```

| Part | Spec |
|---|---|
| Groups | `h4` headings, only groups with results: **Organizations, Entities, Vocabulary, Intellectual lineage**. Group order follows the strength of each group's best hit (an exact match's group first); ties in the order listed |
| Rows | A radio, the name (bold), a **kind badge in words** (`Organization`, `Entity` plus its type muted, `Vocabulary`, `Lineage`), a **match reason** (muted: `Exact match`, `Alias match`, `Similar`; no raw cosine score), and a one-line clipped description. Rows are at least 44 px high on touch |
| Selection | One radio group across every group: choosing a row in one group clears any other. The best match is preselected when it is an exact or alias match; a merely similar top hit is not preselected (the admin chooses), and Save stays disabled until one is chosen |
| Size | Up to 5 rows per group and 12 in all; a group with more shows `Show 4 more` (a button) |
| Current link | When editing an entry that already links an item, that item is the first row, in a group `Current link`, preselected |

### 12.3 Keyboard

The results are a single `role="radiogroup"` inside a `fieldset` whose legend is `Choose what to link to`; group headings are not focusable. From the search field, **Down** moves focus to the first result; **Up/Down** move between results across groups (arrow keys select, as for any radio group); **Tab** leaves the list. `Enter` in the search field searches now (skips the debounce). Each row's accessible name includes the badge and reason (`NIST, Organization, exact match`). A polite live region announces the result count (`5 results`, `No results`).

### 12.4 The preview card, per kind

The preview below the form is the real reader card (section 3), updating as the admin moves between rows. All kinds share the section 3 shell (title, chips, body, turns line, action row); the body differs:

| Kind | Card |
|---|---|
| Entity | As section 3.2 (name, entity type and provenance chips, description clamped to 4 lines with `Show more`, `Open entity`) |
| Organization | Name, an `Organization` chip, the organization's description clamped to 4 lines with `Show more`, `Open organization` (opens the organization detail) |
| Vocabulary | The term, a `Vocabulary` chip, then the dictionary's **single definition** for it as plain text (HLD 10.3: one definition string per term, no per-perspective list), `Open vocabulary` (opens the Vocabulary view of the term). This is the registry card; the per-perspective card in a statement (section 11.3) is a different thing and is unchanged |
| Lineage | The item name, an `Intellectual lineage` chip, then its two category labels as muted text (`Level 1: <L1 label>`, `Level 2: <L2 label>`; lineage items have no other description), `Open lineage`. A row in the search results shows the same two labels as its one-line description |

States are as section 3.2: loading (`Loading…`), error (`Couldn't load this item.` plus `Retry`), not found (`This <kind> no longer exists.`; admins see `Edit`). A merged or renamed item follows the registry's redirect as entities do.

### 12.5 Empty, loading and error

| State | Text |
|---|---|
| Searching | `Searching entities, organizations, vocabulary and lineage…` (`role="status"`) |
| No results | `No match in entities, organizations, vocabulary or lineage.` and a link-style `Write a definition instead`; under it muted: `Try the full name or a short form, such as “NIST”.` |
| One registry failed | The other groups still show; under them muted `Couldn't search organizations.` with `Try again`. A WARN is logged |
| All failed | `Couldn't search the registries. Write a definition instead, or try again.` with `Try again` |

### 12.6 Where a linked item lands in the reader Terms section and the Manage terms dialog

- **Terms section** (`debate-terms-section.md`): an entry linked to an **organization** is a row in **Organizations**; to an **entity**, in its entity group as before; to a **vocabulary term or a lineage category**, in **Coined terms** (the debate coined the name; the card shows what it points to). One row per linked item, as for entities.
- **Manage terms dialog**: the Definition column reads `Organization: NIST`, `Entity: METR`, `Vocabulary: standards`, `Lineage: <name>`; an unresolved target reads `<kind>: <id> (not available)`.

### 12.7 Phone (390)

The editor is the full-height sheet of section 5. The search field is 16 px and full width; each row stacks: radio and name on the first line, the badge and reason on the second, the clipped description on the third; groups keep their headings; `Show N more` is 44 px high. The preview collapses under `Show preview`. Nothing scrolls sideways.

### 12.8 Review at implementation

With a debate whose term is `National Institute of Standards and Technology` (alias `NIST`): the search finds org-014 in Organizations with `Exact match`, preselected; an entity-only term still finds its entity; a term that matches vocabulary and lineage shows those groups; the preview card for each of the four kinds; the empty, searching, one-registry-failed and all-failed states; keyboard-only pass (Down into the list, arrows across groups, Tab out); 1280 and 390 in the shell; four themes with badge and muted text contrast measured.

### 12.9 Write a definition: kind, and "Also add it to the registry" (t/1617 extension, PI; HLD section 9; D-80 = live at once)

On `Write a definition` the admin can say what kind of thing the term is and, optionally, add it to that registry so it is linked and reusable.

**The kind field.** Under the definition, a select labelled `What kind of thing is it?` with these options, default `None`:

| Option | Meaning |
|---|---|
| `None: a term only this debate uses` (default) | Today's behaviour: a debate-only glossary entry |
| `Organization` | A company, agency or institution |
| `Entity` | A person, legislation, event or artifact |
| `Vocabulary term` | A term in the shared vocabulary |
| `Intellectual lineage` | A lineage category |

For any option other than `None`, a checkbox appears under the select: **`Also add it to Organizations`** (the registry's name: `Organizations`, `Entities`, `Vocabulary`, `Intellectual lineage`). Unticked, the kind is only a label on the entry (the card shows the kind chip); ticked, Save creates a new registry entry and links the term to it.

**Fields a new entry needs.** Only what the registry requires, shown when the box is ticked, none when it is unticked:

| Kind | Extra fields |
|---|---|
| Organization | `Organization type` select (required, placeholder `Choose a type`): Corporate, Regulatory body, Advocacy group, Civil society, Research lab, Academic, Think tank, Intergovernmental, Standards body. A disclosure `More about this organization`, closed by default, holds four optional fields: `Short name` (for example NIST), `Website` (an http or https address), `Headquarters`, `Founded` (a four-digit year); an invalid website or year blocks Save with the reason under that field. Name = the Term, description = the definition |
| Entity | `Type` select (required, placeholder `Choose a type`): Person, Legislation, Event, Artifact, Institution. Under `Institution`, muted: `Companies, agencies and institutions usually belong under Organization.` |
| Vocabulary term | None (the dictionary takes one definition string: the term plus the definition) |
| Intellectual lineage | No checkbox in v1 (lineage cannot be created from here): under the select, muted: `Lineage items can't be added from here yet. Pick Link to an existing item to link one.`; the kind is a label only |

**Live at once (D-80 = (b)).** A new entry is added to the registry and linked immediately; there is no approval state, so no `Awaiting approval` chip, toast variant or Source variant exists. The words:

| Where | Text |
|---|---|
| Under the checkbox, before saving | `This adds “NIST” to Organizations and is available at once.` |
| The toast after saving | `Defined “NIST”. Added to Organizations.` |
| The reader card | The registry card for the kind (12.4); the admin's definition becomes the new entry's description |
| The Manage terms dialog | The Source column reads `Admin, added to Organizations` |

In the reader Terms section the term lands in its kind's group at once (12.6).

**Alias policy (HLD 12).** If the alias policy rejects the Term or one of the aliases, **Save is blocked** and the reason is shown **next to the offending chip** (or under the Term field for the Term): an `aria-invalid` chip with a danger-tone border and, beneath the chip row, one line per rejected name, with the reasons the alias policy defines (HLD 13.1): `“” can't be empty.`, `“the” is a common word that can't be used as a name.`, `“cloud”: single words must be a proper name or acronym (for example NIST).`, `“AIM” is also a common word, so it can't be used as a name.` (a single-token name that is also a common word, t/1620) (the name goes in the quotes, the reason follows). The reason updates as the admin edits or removes the chip; Save enables when none remain. The line is `role="alert"` when it first appears, and the chip keeps its remove button. This applies whether the box is ticked or not when the policy governs the name.

**Duplicate check.** When the box is ticked, the dialog first runs the link search (12.1) on the Term and its aliases. If an exact or alias match exists in that registry, a banner replaces the checkbox: `“NIST” is already in Organizations.` with a button `Link to it instead` that switches the radio to `Link to an existing item` with that item selected. A merely similar match shows no banner.

**When the web cannot create entries (v1: creating is desktop-only).** The kind select stays, but the checkbox is **disabled** with its reason under it in muted text: `Adding to the shared lists is available in the desktop app.`

**Save outcomes** (add to 5.3): creation and linking are one step; if the create fails, **nothing is saved** and the dialog says `Couldn't add “NIST” to Organizations: <short reason>. Nothing was saved. Untick the box to save it as a debate term only.`; the admin's text is kept. A 403 reads `You don't have permission to add to this registry.`

**Accessibility and phone.** The select and the checkbox are native controls with visible labels; the extra fields appear in DOM order directly after the checkbox, and a polite live region announces the "adds ... available at once" sentence when it appears. At 390 the select and the extra selects are full width, 44 px high, 16 px text.

**Review:** a term of each kind (lineage has no box) with the box unticked (kind chip only) and ticked (created, linked, live at once on the card, in the toast and in Manage terms); an alias the policy rejects (Save blocked, reason next to the chip); the duplicate banner on `NIST`; the disabled box on the website with its reason; a proposed item absent from another debate; a failed create.

**Card fields are an allowlist (HLD 10.3).** The registry cards in 12.4 show only: the name, the kind chip, the one definition or description, and for lineage the L1 and L2 labels (the entity card keeps the type and provenance chips it already has). Nothing else is designed for; a field outside that list is not shown.
