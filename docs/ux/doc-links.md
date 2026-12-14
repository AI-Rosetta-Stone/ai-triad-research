# Doc links: one text-link form, where it goes, and Simple view

Status: UX spec, draft 1 (t/2152, under t/2151). Author: Design. Request: the PI, 2026-12-14 (screenshot on t/2151). Builder: t/2153.

Mockups (static HTML in `docs/ux/mocks/doc-links/`, PNGs on t/2152): 01 the Debates page at 1280 (and 01d dark), 02 the Debates page at 390, 03 and 04 the three placement patterns at 1280 and 390, 05 link states and the accessible name.

## 1. What changes, in five lines

1. The open-book glyph is retired. Every doc link becomes a **text link**: a visible label and a small `↗` after it.
2. The Debates page link reads **`Debate system overview ↗`** and sits on its own line **under the page title, above the intro card** (section 3).
3. Every other doc link follows the same form, and each goes in one of three places (section 5): a line under a page or panel's intro, the first line of a collapsible section (never inside its summary), or once above a table of repeated rows.
4. Doc links show in **Simple view**. The global "Simple view hides all doc links" gate (t/2867) is removed. Visibility follows the surface the link sits on (section 7).
5. Every link's accessible name is its visible label, then where it goes, then that it leaves the app.

## 2. Why the glyph fails

From the PI's screenshot (Debates page): the glyph floats beside the nav rail, above the page title and left of the content edge, with no words. A reader cannot tell what it opens, where it goes, or that it leaves the app. The `↗` badge on the glyph is about 5 px. A person using voice control cannot say it (no visible name). A person with low vision sees a smudge. A text link fixes all of these and costs one line of height.

## 3. The Debates page (mocks 01, 01d, 02)

- **Where:** the first child of the page's intro slot (`LibraryListPage` `intro`), directly under the title row ("Debates", Edit, + New debate) and above the "Argue it out across three perspectives" card. Left edge on the content column (the same x as the title and the card), not beside the rail.
- **Why there and not inside the card:** the card collapses ("Hide examples") and the choice is remembered; a link inside it would vanish for exactly the readers who have seen the card before. A link in the card's paragraph also makes a long paragraph longer. Outside the card it is always there.
- **Content:** `Debate system overview` then the `↗` cue (section 4). Nothing else on the row. Do not add an intro sentence; the label already says what it is.
- **Spacing:** 4 px under the title row, 6 px above the card. Text size `--text-sm`, colour `--text-primary`, underlined (offset 2 px), the same link look as the app's other text links (`.how-link`, `.glossary-link`).
- **Size of the target:** 24 px tall at 640 px and wider (WCAG 2.5.8 minimum); **44 px tall at 639 px and narrower** (the row link grows, the text stays the same size). At 390 with the 88 px rail the row is 278 px wide; the link is about 190 px, one line, no wrapping.
- **The old strip:** the `debate-lib-accessory-strip` keeps only the collapse chevron. When there is no chevron (`fullWidth`, the table layout) the strip is not rendered at all, so no empty bar is left above the title.
- **Does not change:** the card, its chips, the tabs, the table.

## 4. The one form (anatomy, states, accessible name)

```
Label text ↗
```

- **Label:** visible text, sentence case, section 6 for how to write it. Underlined. `--text-sm` by default; `--text-xs` in a dense table or diagnostics panel (the `compact` variant).
- **Cue:** the `↗` arrow after the label, 11 px, `currentColor` at the secondary text colour, `aria-hidden`. It is the only icon. It always shows (it is not hover-only).
- **Hover:** the link colour of the theme (`--accent`). **Focus (keyboard):** a 2 px `--focus-ring` outline with 2 px offset, radius 3 px; never removed. **Forced colours:** the underline stays, the arrow takes `LinkText`.
- **Accessible name:** the visible label first, then visually hidden text: `Debate system overview, opens on GitHub in your browser`. Build it as the label plus a visually-hidden span (the app's `.sr-only`), not as an `aria-label` that replaces the visible text, so voice control ("click Debate system overview") and the Label-in-Name rule (WCAG 2.5.3) both hold. Set `title="Opens on GitHub in your browser"` as the hover hint.
- **Behaviour:** unchanged. It opens the doc through `api.openExternal` (system browser in the desktop app, a new tab on the web). The `data-theory-link` attribute stays on the element so the F1 hotkey still finds the nearest link.
- **Colour and contrast:** text and underline at 4.5:1 or better on every theme surface it sits on (it uses `--text-primary`); the arrow at 3:1.

Component API, for the builder: the link needs a required `text` (the visible label), the existing `docPath` and `anchor` (or `url`), an optional `compact`, and an optional `audience` (section 7). The old `label`, `tooltip`, `size` and `force` props go. A link without `text` must fail a test and log, not render a blank link.

## 5. Where each link goes (mock 03, 04)

Three patterns, applied by what the link sits in. A builder never has to decide a fourth.

**A. A page or panel: a line under its intro.** The link is its own line directly under the title and one-line description of the page or panel, left-aligned. This is the Debates page, and also Conflicts, Cruxes, Situations, Organizations, Entities and Vocabulary (today each has a glyph beside the title).

**B. A collapsible section: the first line of the body, never inside the summary.** A control inside a `<summary>` or a heading is announced as part of the heading, makes a second action in the toggle's hit area, and is why `TaxonomyRefs` carries the `suppressDetailsToggleForHelp` workaround. Move the link to the first line inside the section body and delete that workaround. This is BRIEF and PLAN (`TaxonomyRefs`), the `Topic Scope` heading in the diagnostics overview, and the four `ExclusionGuardTab` steps.

**C. Repeated rows: one link for the whole table.** When the same doc would repeat on every row of a table or list (claim strength in the claims table and in the diagnostics node rows), show it **once, above the table**, in the table's heading line. The rows lose their icon. Never put a labelled link in every row.

A link that is not in a heading, a summary or a repeated row (for example a metric with one explanation) goes at the end of the line it explains, as an inline text link, `--text-sm`, with a 24 px minimum target (inline links inside running text are exempt from the 24 px rule but keep the 44 px rule at 639 px and narrower when they stand on their own line).

## 6. Writing the label

- Name what the reader **gets**, not the file. Prefer the doc's own title when it reads as plain words: `Debate system overview`, `Artifact guide`, `Taxonomy ontology guide`.
- For a research or theory-of-success doc, `About {subject}` (`About conflicts`). For a process doc, `How {thing} works` (`How fact checks work`). For a method doc, `How {thing} is {done}` (`How claim strength is scored`).
- An anchor into a doc names the section: `Signal glossary`, `Node types`, not the whole doc's name.
- Sentence case, four words or fewer when possible, no trailing period, no `Help:`, `Theory of success:` or `Open ... in GitHub` prefixes (the arrow and the hidden text already say it opens outside).
- Two links on one screen must not share a label unless they go to the same place.

Proposed labels for every current link are in section 8; the builder checks each against the doc's first heading and uses the heading when it is better.

## 7. Simple view: what shows, and what stays Advanced

**Decision (PI, t/2151): doc links show in Simple view.** Remove the `viewMode` read and the `force` prop from the shared link component. After that, **a link shows wherever the surface it sits on shows**. No *surface* becomes Advanced-only because of this change: the diagnostics tabs, the node-detail Advanced tabs and the graph panels were already Advanced-only, and their links stay with them.

**Recommendation (for the Tech Lead to confirm; default if unanswered is the PI's rule applied literally, so both links below show in Simple view):** keep two *links*, not surfaces, Advanced-only, because their target is an engineering document and their host surface shows in Simple view:

| Link | Host | Target | Why |
|---|---|---|---|
| `Architecture overview` | the Save bar, beside the primary Save button | `docs/architecture-overview.md` | the Save bar is a user action bar; an engineering doc next to the main action competes with it and is not written for that reader |
| `Citation diagnostics design` | beside the Caveats control in the debate's references | `docs/citation-diagnostics-design.md` | a design document for the diagnostics, in a reader's view of a debate |

Implement this with the `audience` prop: `reader` (default) shows in both views, `engineering` shows only in Advanced view. It replaces the old global gate with an explicit, visible, per-link choice. If the Tech Lead or the PI prefers the literal rule, drop the prop and show both; nothing else in this spec changes.

## 8. Inventory and proposed labels

Pattern letter from section 5. "Both" = shows in Simple and Advanced. "Adv host" = the host surface is already Advanced-only, so the link stays with it.

| Where | Target | Label | Pattern | View |
|---|---|---|---|---|
| Debates page (`DebateTab`) | debate-system-overview | `Debate system overview` | A (section 3) | Both |
| Debate page header (`DebateHeader`) | debate-system-overview | `Debate system overview` | on the subtitle line after the source link, not on the slim bar; its own line at 390 | Both |
| `ConflictsTab` | theory-of-success-conflicts | `About conflicts` | A | Both |
| `CruxesTab` | theory-of-success-cruxes | `About cruxes` | A | Both |
| `SituationsTab` | theory-of-success-situations | `About situations` | A | Both |
| `OrganizationsTab` | theory-of-success-organizations | `About organizations` | A | Both |
| `EntityBrowserPanel` | theory-of-success-entities | `About entities` | A | Both |
| `VocabularyPanel` | theory-of-success-vocabulary | `About vocabulary` | A | Both |
| `ClaimsView` (every row) | debate-claim-scoring | `How claim strength is scored` | C, once above the table | Both |
| `ClaimStrengthLine` | debate-claim-scoring | `How claim strength is scored` | end of line | Both |
| `StatementCard` fact-check card | fact-check-process #what-the-card-shows-you | `How fact checks work` | end of the card's explanation | Both |
| `TaxonomyRefs` BRIEF, PLAN | artifact-guide | `Artifact guide` | B | Both |
| `TaxonomyRefs` Caveats | citation-diagnostics-design | `Citation diagnostics design` | end of line | **Advanced** (`audience=engineering`) |
| `ReflectionsPanel` modal | debate-reflections | `How Post-Debate Reflections work` | A (under the modal title) | Both |
| `NodeDetail` Advanced tab | taxonomy-ontology-guide | `Taxonomy ontology guide` | A | Adv host |
| `NodeDetail` Advanced tab | soul-documents-analysis | `Soul documents analysis` | A | Adv host |
| `PovTab` (two sites, one visible at a time) | epistemic-infrastructure-framing | `Epistemic infrastructure framing` | A | Both |
| `GraphAttributesPanel` | bdi-scales | `How the BDI scales work` | A | Adv host |
| `EdgeDetailPanel` label row | pov-edges #weight-and-confidence | `How weight and confidence work` | end of line | Adv host |
| `RelatedEdgesPanel` | pov-edges | `About POV edges` | A | Adv host |
| `PhrasesPanel` | synthetic-phrases-theory-of-success | `How synthetic phrases work` | end of the stats line | Adv host |
| `SaveBar` | architecture-overview | `Architecture overview` | beside Save | **Advanced** (`audience=engineering`) |
| Diagnostics panel and window (Adv host): `DiagnosticsPanel`, `WhatIfSection`, `DiagnosticsWindow` | why-not-just-prompt-a-debate; mid-debate-gap-analysis-design; debate-diagnostics-field-guide | `Why not just prompt a debate?`; `Mid-debate gap analysis`; `Diagnostics field guide` | A | Adv host |
| Diagnostics overview tabs (Adv host): `OverviewTabRouter` (two), `AdaptiveStagingTab` (two), `ArgumentNetworkTab` (two), `EmotionalRegisterTab`, `ReflectionsTab`, `UtilityTab` | topic-scope; topic-scope-theory-of-success; adaptive-staging-signals (+ #signal-glossary); reading-the-argument-network #node-types; aif-debate-tool-analysis; emotional-registers; debate-system-overview #reflections; utility-function-and-lookahead | `Topic scope`; `Topic scope: theory of success`; `Adaptive staging signals`; `Signal glossary`; `Node types`; `AIF tool analysis`; `Emotional registers`; `How reflections work`; `Utility and lookahead` | B for the `Topic Scope` heading, A elsewhere | Adv host |
| Diagnostics entry tabs (Adv host): `CitationsTab`, `ExclusionGuardTab` (four), `LookaheadTab` | citation-resolution-design; scope-enforcement #claim-extraction-guard, #draft-scope-check, #taxonomy-context-injection-demotion, #situation-injection-filtering; utility-function-and-lookahead #how-the-lookahead-gate-works | `Citation resolution`; `Claim extraction guard`; `Draft scope check`; `Taxonomy context injection`; `Situation injection filtering`; `How the lookahead gate works` | B for the four steps, A elsewhere | Adv host |
| `INodeRow` (two) | bdi-sub-score-calibration; debate-claim-scoring | `How BDI sub-scores are calibrated`; `How claim strength is scored` | C (once per table) | Adv host |

I built this table from the call sites and doc names, not from rendered screens, and I did not read each target doc: the labels are proposals. The builder confirms each against the doc's heading and tells me of any link that does not fit a pattern.

## 9. Accessibility checks

- Keyboard: every link is reachable by Tab in reading order, shows the focus ring, and activates with Enter. Pattern B links sit inside the section body, so a collapsed section hides its link from the tab order.
- Screen reader: each link is announced as `{label}, opens on GitHub in your browser, link`. The arrow is not read. Two links on a screen never read identically unless they go to the same place.
- Voice control: saying the visible label works.
- Zoom and reflow: at 200 % and at 320 px wide the link wraps or sits on its own line; nothing is cut off and nothing needs sideways scroll.
- Touch: 44 px tall at 639 px and narrower for any link standing on its own line.
- Print: a printed page shows the label, not the URL; no change.

## 10. What needs `Approved (Design):` at build time (t/2153)

User-facing; captures from the real app (not a harness) at 1280 and 390 with the nav rail, light and dark:

1. The Debates page with the link under the title, the card expanded **and** collapsed, and the keyboard-focused link, with the measured rects (x aligned with the title, row height 24 px at 1280 and 44 px at 390, scrollWidth equal to the viewport).
2. One surface for each pattern, in **Simple view**: A (Conflicts or Cruxes), B (a BRIEF section, link as the first line in the body, the toggle still works and the link does not toggle it), C (the claims table, one link above, none in the rows).
3. A Simple to Advanced toggle on one surface, showing the link in both; and, if the `audience` prop is kept, the Save bar in Simple view without the architecture link and in Advanced view with it.
4. The accessible name of three links, read from the accessibility tree.
5. A search of the renderer showing no remaining `viewMode` read in the link component, no `force` prop and no icon-only doc link.

## 11. Not decided here

Whether the PI wants the two engineering links hidden (section 7: the Tech Lead decides; default is show). Whether the doc pages themselves read well for a non-technical reader once they are one click from Simple view (the docs are the Documentation role's; I did not read them).
