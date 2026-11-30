# Debate Synthesis v2: Sponsor Briefing

**Ticket:** t/807 · **Author:** Design · **Date:** 2026-11-27
**Source:** the human's implementation spec `Synthesis.pdf` (2026-11-27, written without repo access) and its canvas mock-up. Where this document and the PDF differ, this document is the repo-checked version; §10 lists every difference and why.
**Supersedes:** the layout in `debate-synthesis.md` (t/4914). It **keeps** that spec's top-3 plus **Show N more** rule (§4 there) and the expander pattern.
**Applies to:** the synthesis (`SynthesisSections.tsx`, `ConcludingSections` in `StatementCard.tsx`), every Text tier. **Placement: at the top of the debate page (§12, human decision 2026-11-27), not at the end of the transcript.**

## 1. Goal

A debate's sponsor answers three questions in under a minute: **where did the debate come out, what can I fairly claim, what must I fix before the next round.** Verdict first, evidence after.

## 2. What the data is today

Checked against `lib/debate/synthesisPipeline.ts` (2026-11-27). The structured object is `entry.metadata.synthesis`; `content` is markdown built from it.

| Spec section | Source field | Note |
|---|---|---|
| Motion / title | `topic_resolution.restated_question` | Fallback: the session topic. |
| Bottom-line paragraph | `topic_resolution.where_it_landed` | **Exists.** No template sentence is needed except when it is absent (§4). |
| Decisive crux | `topic_resolution.what_would_resolve_it` | |
| Common ground | `areas_of_agreement[].point` | Already relevance-ordered (t/769, t/775). Drop `povers` chips here (§6). |
| Disputes | `areas_of_disagreement[]`: `point`, `positions[]`, `type?`, `bdi_layer?`, `resolvability?` | Relevance-ordered. |
| Verdicts | `preferences[]`: `conflict`, `prevails`, `criterion`, `rationale`, `what_would_change_this?` | `prevails: 'undecidable'` means Unresolved. |
| Cruxes | `cruxes[]`: `question`, `type?`, `if_yes?`, `if_no?` | |
| Open questions | `unresolved_questions: string[]` | Flat. No themes. |

**Blocker for the join:** `preferences[].conflict` is free text, not an ID or index. Joining it to a disagreement by text match is unreliable, and this panel's main promise ("each disagreement once, verdict on the same card") depends on it. **Debate Engine adds a stable `id` to each disagreement and a `disagreement_id` to each preference** (§9, child 1). For old debates without IDs, fall back to a normalised text match; an unmatched preference renders as its own card with no type chip, never dropped.

## 3. Panel structure

One scrolling column, `max-width: 760px`, readable at 680 and stacking at 360 (it lives in the concluding card, so it inherits the card's width below that). Eight sections, in this order. Every section with zero items is omitted, and so is its nav link.

1. **Header:** eyebrow **Debate synthesis**; the motion as the title (`--text-xl`, the app serif if it has one, else the sans, weight 600); debater chips (camp dot plus name, "vs" between); section nav with counts (**Common ground 15 · Disputes 4 · Cruxes 7 · Open questions 8**). Actions on the right: **Share** (secondary), **Export brief** (primary), each hidden when the app has nothing to call.
2. **Bottom line** (card): the paragraph (§4), the outcome strip (§5), and **What it takes to settle them** (one row per type present: Definitional → Clearer terms; Empirical → New evidence; Values → A judgment call).
3. **Next moves** (§7).
4. **Common ground:** intro **Points all camps accept.** First 3 in one bordered list with a check icon (`lucide-react` Check, `currentColor`, never emoji), **Show all N points** below.
5. **Disputes:** one card per disagreement (§6).
6. **Cruxes:** intro **Answer one of these and a position should move.** Numbered **C1…Cn**, type chip, text, **Debate this** button. First 3, then **Show N more cruxes**.
7. **Open questions:** intro **Nobody answered these. Expect reviewers to ask.** A checkbox plus label per question (§8).
8. **Footer:** **Synthesis of the full debate transcript.** with **Run another round** (secondary) and **Export brief** (primary).

Section order for model-produced lists is unchanged (t/769): never re-rank on camp.

## 4. Bottom line paragraph

- Primary: `where_it_landed`, shown as written, at most the first 3 sentences with a **Read more** if longer.
- Absent: a template from counts only, e.g. "The camps stated a stronger case on 2 of 4 disputes; 1 is unresolved; 1 has no verdict." **No camp is named as the "winner" in a template sentence.**
- Never write agreement claims the data doesn't carry.

## 5. Outcome strip

- One equal-width segment per dispute, labelled **D1…Dn**, in the Disputes section's order.
- A stronger-case segment is filled in that camp's colour; **Unresolved** is a light fill with a dashed border. They differ in lightness and border style, not hue alone.
- Legend under it: the count per camp and Unresolved; show camps with 0.
- The strip's heading is **Which camp made the stronger case (model's assessment)**. The verdicts are a model judgement (`preferences[].prevails`), and the label says so.
- `role="img"` with an `aria-label` spelling out every dispute's outcome, e.g. "D1: Skeptic stronger. D2: Unresolved."
- No verdicts yet (synthesis running): all segments Unresolved, label **Verdicts pending**.
- The camp colours are the existing `--color-acc`, `--color-saf`, `--color-skp` (`design-system.md` §colour). Segment text uses `-bg`/text pairs that pass 4.5:1 in all four themes; **Design measures them live** (`/design-review-workflow`).

## 6. Dispute card

- **Top row:** `D#` (mono), type chip, an optional "· about …" qualifier (from `bdi_layer`, §10), verdict chip on the right.
- **Question:** `<h4>`, `--text-md`, weight 600, `point` as written. **Don't rewrite it** (the PDF's "rewritten as a plain question" needs a model call; see §10).
- **Footer:** the one-line why (`Why: the <Camp>'s argument <phrase>.` from `criterion`, via one constant table; unknown codes show the raw value in plain text) and **Read both sides**, which expands `positions[]` in place (side by side at ≥640 px, stacked below).
- Each disagreement appears exactly once.
- Type chip labels: `Definitional`, `Empirical`, `Values`, never the raw tag. An unknown type shows its raw value in plain text, never a blank chip. Keep the raw value in a `data-` attribute.
- `bdi_layer` translations: belief → "about what's true", intention → "about what the plan intends", desire → "about what matters more".
- Camp chips are the no-fill style from `debate-synthesis.md` §5; text carries the name.

## 7. Next moves

Rule-generated, no model call, cheapest first. Heading **Next moves**, not "Your next moves": the app doesn't record who sponsored a debate, so nothing may say "your case".

| Present | Card |
|---|---|
| a Definitional dispute | **Define <term>**; chip "Settles D#" |
| Empirical disputes | **Find a way to measure <thing in dispute>**; chip "Bears on D#, D#" |
| a Values dispute | **Name the trade-off on <topic>**; chip "Answers D#" |

Body: one or two sentences, drawn from the dispute's `resolvability` / `what_would_change_this`. A debate with no Values dispute shows no trade-off card. `<term>` / `<thing>` / `<topic>` come from the dispute's `point`, shortened to 8 words at a word boundary.

## 8. Open questions

- Checkbox plus `<label>` per question. State is saved **with the debate** if the debate model can hold it, else in `localStorage` keyed by debate id. Debate Engine/DebateWorkspace say which in the PR; don't decide silently.
- **No keyword grouping.** The PDF's keyword map (funding/grant/budget, room/kit/bench, teacher) is specific to the physics-labs sample and would mis-group AI-policy debates. Until the model supplies themes (an optional `theme` string per question, §9 child 1), render one flat list. When themes exist, group in `fieldset` + `legend` cards, 2 columns at ≥640 px.

## 9. Work split

1. **Debate Engine (t/808):** `id` on each disagreement, `disagreement_id` on each `preference`, optional `theme` on each unresolved question; all optional, with a WARN fallback, in the style of t/700. Old debates stay readable.
2. **DebateWorkspace (t/809):** `buildSynthesisView(synthesis)`, a pure function with every join, label translation and rule (all unit-tested: all resolved, all unresolved, three debaters, unknown tag or code, empty sections, unmatched preference, old debate without IDs). Presentational components take view-model data only. Behind a flag (`synthesisV2`) that is **removed within one train after the human signs off**; no long-lived dual path.
3. **Debate Engine (t/810):** `debateExport` / `formatters` follow the panel's sections and order (Markdown brief), including verdicts on each dispute and the "(model's assessment)" label.

## 10. Differences from the PDF, with reasons

| PDF | This spec | Why |
|---|---|---|
| `--syn-*` hex palette (#FAF8F3 etc.) | The app's theme tokens; new ones only for type chips and verdict fills, each defined per theme | Hard-coded light hex breaks dark, bkc and harvard. The app has four themes. |
| Inter / Source Serif 4 | The app's fonts | No new font files. |
| "Safe to build your case on"; "Your next moves" | "Points all camps accept"; "Next moves" | The panel can't certify safety, and the app doesn't record a sponsor. |
| "Who made the stronger case" | Same strip, labelled "(model's assessment)" | Verdicts are a model judgement; the reader should know. |
| Keyword-map grouping of open questions | Flat list until a model `theme` exists | The map is domain-specific. |
| Question "rewritten as a plain question" | `point` as written | Needs a model call the PDF rules out. |
| Template bottom line | `where_it_landed` first | The field exists. |
| Join "by disagreement ID" | IDs added by Debate Engine (§2) | There is no ID today. |
| Fixture "physics-labs debate" | Any saved debate with verdicts; the human's `e81f79f2` for a real case | Use real data in the repo's scratch root. |

## 11. States, accessibility, acceptance

- **Empty/partial:** section absent when zero items (and its link); long text wraps, never ellipsised; "couldn't be read" (t/774) shows **Agreements couldn't be read for this synthesis.** in place of that section.
- **Accessibility:** real `<button>`, `<a href>`, `<input type="checkbox">` with `<label>`; `aria-expanded` + `aria-controls` on every expander; nav links scroll the panel and move focus to the section heading, honouring `prefers-reduced-motion`; full keyboard path in visual order; visible focus ring; buttons ≥40 px tall (44 px when alone).
- **Acceptance:**
  1. Bottom line, outcome strip and dispute types visible without scrolling at 680–900 px.
  2. Each disagreement appears once with its verdict; no raw tags (`[EMPIRICAL]`, `{belief}`, `D2-skeptic`) anywhere.
  3. Strip counts equal the verdicts per camp plus Unresolved; nav counts match the sections.
  4. Next moves come from the rule table only.
  5. 4.5:1 text contrast in light, dark, bkc and harvard, **measured live by Design**; no horizontal scroll at 360 px.
  6. Order of lists is the engine's (t/769); a label-swap test shows no camp-dependent sort.
  7. Export order matches the panel.
  8. Screenshots at 360, 680 and 1024 px, harvard and dark; every control hidden for lack of a backing action is listed in the PR.
  9. Design approves through the reviewer App; the human signs off before the flag is removed.

## 12. Placement: top of the debate page (human decision, 2026-11-27)

The synthesis panel sits at the **top of the debate page**, directly under the debate header and toolbar and above the transcript. The panel is the same content as §3; only where it lives changes.

- **Only when a synthesis exists.** While the debate runs, or if the synthesis failed, nothing is reserved at the top (no empty box, no skeleton). It appears when the concluding entry lands.
- **The transcript keeps its chronology.** The concluding entry stays in the transcript's last position as a **one-line row**: **Synthesis · shown at the top of this page** with a **Back to top** link. It doesn't repeat the content. Exports are unchanged (the export carries the synthesis once, in the §9 order).
- **Collapse.** The panel has a **Collapse synthesis ▴ / Expand synthesis ▾** button in its header (`aria-expanded`, `aria-controls`). Default **expanded** when the debate is opened. Collapsed state shows the header, the title and the bottom-line paragraph only, and is remembered per debate (localStorage, like the §8 checkboxes). Because the panel can be long, **Skip to transcript** is the first link in the section nav, moving focus to the first transcript entry.
- **Scrolling.** The panel scrolls with the page (not sticky), so it never covers the transcript on a short window. Section nav links scroll the page, not an inner box, and the panel loses its inner scroll area; this replaces the PDF's "scrolls the panel".
- **Width.** It uses the page's content column (still `max-width: 760px` for the panel's own content at wide windows) so it lines up with the transcript below.
- **Find, Why and How.** In-debate find searches the synthesis text too, with matches in the panel highlighted like in the transcript. The Why and How toolbar modes don't apply to the panel.
- **The transcript's collapse rule (t/783)** counts debater statements only, so the synthesis row doesn't use an 'open' slot; it's always the one-line row.
- **Acceptance (adds to §11):** the panel is the first thing under the toolbar once a synthesis exists; nothing is rendered there before; the transcript's last row is the one-line pointer with a working **Back to top**; collapse persists per debate and is keyboard operable; **Skip to transcript** works; find reaches panel text; no duplicated synthesis content in the page.

## 13. Round 2 (human feedback on the live panel, 2026-11-27)

Five changes, each a child of t/807.

### 13.1 Strip boxes explain themselves

The outcome strip's **D1…Dn** labels mean nothing until the reader scrolls to the Disputes section.
- Each segment is a link (`<a href="#dispute-D1">`) that scrolls to its dispute card and moves focus to the card's heading. It keeps its filled or dashed look; the link is not underlined, and it gets the standard focus ring.
- Hover and focus show a tooltip with the dispute's question (the full `point`, wrapped, not truncated). Keyboard focus shows it too; the tooltip is also the link's `aria-describedby` text. The strip's `aria-label` already spells out each outcome and stays.
- The `(D2)` references in **What it takes to settle them** and the `D#` chips on Next moves cards become the same links.
- Touch: a tap follows the link; the tooltip isn't needed there because the card is one tap away.

### 13.2 A button to start a new debate on a question

- Each **open question** and each **crux** gets a **Debate this question** button (`btn-ghost btn-xs`, right-aligned under a question on narrow widths). It replaces the hidden **Debate this** from §6.
- It opens the existing New Debate dialog with the question text prefilled as the topic. The reader still chooses the settings; nothing starts on its own.
- It must not leave the current debate's state behind: opening the dialog is the only action. If a debate is already running, the dialog is the same one the toolbar's **New debate** opens, with its usual guards.
- If the app has no way to open the dialog with a prefilled topic from the panel, the DebateWorkspace owner asks the dialog's owner for one prop (`initialTopic`) and hides the button until it exists. Never start a debate directly from the button.
- Anonymous visitors see the dialog's own anonymous limits (t/725); the button needs no extra copy.

### 13.3 Strongest arguments panel

A new section, **Strongest arguments**, shows each camp's best-engaged arguments.

**Data.** `debate.argument_network` (`nodes[]`: `id`, `text`, `speaker`, `source_entry_id`, `computed_strength`; `edges[]`: `source`, `target`, `type: supports | attacks`). Exclude `speaker: system`. Don't use the `argument_map` in the synthesis (it holds the model's own claim list, not the network).

**Rule (the same for every camp).**
1. **Engaged:** a node counts only with at least one edge, as source or target. A node with 0 edges is never shown.
2. Rank a camp's engaged nodes by `computed_strength` descending; ties by total edge count, then by earlier `turn_number`.
3. Show the **top 3 per camp**. Camps are listed in the fixed order Accelerationist, Safetyist, Skeptic. A camp with no engaged node shows **No argument from <Camp> was supported or challenged by another.**, never a blank.
4. No sort key depends on which camp it is. Add a label-swap test.

**Where.** After **Disputes** and before **Cruxes** (it supplies the evidence for the disputes before the open ends). Nav link **Strongest arguments** with a count of the camps that have any (e.g. 3). Hidden entirely, with its link, if the debate has no `argument_network`, or no camp has an engaged node.

**Layout.**
- A heading, **Strongest arguments**, and the intro **The best-engaged arguments from each camp. Strength is the model's estimate.**
- One card per camp, stacked in a single column; a 3-up grid at ≥1024 px container width. The card header is the camp chip (no-fill style, name in text).
- Each argument is a row: the claim `text` as written, then a muted line **Supported by N · Challenged by M** (omit a zero part; if both zero it isn't shown), then a **Show in transcript** link that scrolls to and highlights `source_entry_id`'s statement.
- Don't show the numeric strength. Rank order is the signal; the intro says it is an estimate.
- Plain text; long claims wrap, no ellipsis.
- **Accessibility:** each camp card is a labelled `<section>`; the list is a `<ol>` (rank order carries meaning); the link text includes the claim's first words in its `aria-label`.
- Included in in-debate find, and in the Markdown export after the Disputes section, in the same order (Debate Engine follows in t/810's builder).

### 13.4 Outline: Synthesis at the top

The debate page's left Outline lists **Synthesis** near the bottom, after the rounds. The panel is now the first thing under the toolbar, so the Outline's **Synthesis** entry moves to the **first position**, above Opening statements. It scrolls to the panel's top (as built in t/809). When there is no synthesis, there is no entry.

### 13.5 On by default

The panel is on for everyone once 13.1 to 13.4 are in, and the `synthesisV2` flag and the old rendering are removed in the same PR (§9). Conditions already met: the verdict join fix (t/816) and the export (t/810). The next prod deploy must include t/816; the human has asked for the panel to be on without any switch.

### 13.6 Acceptance for round 2

1. Each strip segment and each D# reference jumps to its dispute card and shows the dispute's question in a tooltip on hover and keyboard focus.
2. Every open question and crux has **Debate this question**, which opens the New Debate dialog with that question as the topic, and starts nothing by itself.
3. Strongest arguments follows the §13.3 rule: no node with 0 edges, the top 3 per camp, a camp with none says so, no sort depends on the camp (label-swap test), nothing shown when there is no `argument_network`.
4. Outline: Synthesis is first, and absent when there is no synthesis.
5. Default on; no flag; Design measures contrast live in all four themes and reviews the running-app shots (harvard and dark, 1280 and 360).

### 13.7 Crux details: what changes if it resolves

Each crux row gets an expandable **Details** that shows how positions would move, depending on how the crux resolves (human request, 2026-11-27).

**Data.** The crux already carries `if_yes` and `if_no` (prose that names the camps, e.g. 'The safetyist position weakens, …'). The view-model builder (`lib/debate/synthesisView.ts`) doesn't pass them through today; it adds `ifYes` and `ifNo` (strings, optional) to each crux.

**UI.**
- After the crux text, a **Details ▸ / ▴** button (`btn-ghost btn-xs`, `aria-expanded`, `aria-controls`). It sits on the same row as **Debate this question** (§13.2); the two buttons don't merge.
- Expanded: two labelled lines, in this order, under the crux text:
  - **If yes:** `ifYes`
  - **If no:** `ifNo`
  Each as written by the model, plain text. The yes/no labels are bold; the text is `--text-secondary` at full opacity (no opacity dimming), at 4.5:1 in all four themes.
- **Which answer is 'yes':** the crux question is a yes/no, so the labels are literal. If a crux's question isn't phrased as yes/no, the labels stay as **If yes / If no** (we don't rewrite model text).
- Show only the lines that exist. If neither field exists the Details button is **not shown** (no empty expander, no disabled button).
- Camp names inside the text are already coloured by the existing camp-name treatment where the panel has one; don't add chips here.
- The expansion state is per crux, in memory only, and reset by **Show fewer**. A find match inside a collapsed Details opens it, like the other expanders (§12).
- **Export:** the Markdown brief prints the same two lines under each crux (Debate Engine, with the builder change).
- **Acceptance:** a crux with both fields shows Details and the two lines in order; with one field shows one line; with neither shows no Details button; keyboard: Enter or Space toggles, `aria-expanded` is correct; no raw tags; export prints the lines.

### 13.8 Camp names are always in the camp's colour (human request, 2026-11-30)

Wherever the panel names a camp, the name is in that camp's colour. On prod today 13 of 32 camp-name mentions in one real synthesis are plain text: the Why line ("the Skeptic's argument was more specific"), the Read both sides stance text, the Bottom line paragraph, the Decisive crux, a Next-moves body, the legend's names, and (once t/829 shows) the crux's **If yes / If no** lines.

**Rule.**
- **One helper for all free text in the panel** (the `Hl` text helper that every panel string already goes through, so find highlighting keeps working): wrap each camp name in `<span class="pov-name pov-acc|pov-saf|pov-skp">`. These classes and their colours already exist (`utils/colorizePov.css`: `--color-acc`, `--color-saf`, `--color-skp`, weight 500). **No new tokens.**
- **Matching:** whole words only, case-insensitive, with the original casing kept: Accelerationist, Safetyist, Skeptic, plus their plurals and possessives (`Skeptic's`, `skeptics`, `Accelerationists`). **Not** `Skeptical`, `skepticism` or other words that merely start with a camp name. (The shared transcript plugin `remarkColorizePov` has no word boundary and colours the 'Skeptic' in 'Skeptical'; the panel helper must not copy that, and the shared plugin should be fixed separately.)
- **Everywhere:** the Bottom line paragraph and Decisive crux, Next-moves context and body, Common ground items, dispute questions, the Why line, Read both sides stances, cruxes and their If yes / If no lines, Strongest arguments text and the empty-camp line ('No argument from <Camp> …'), Open questions, the legend's camp names, and the strip's tooltip text where it passes the contrast check below.
- **Not in the Markdown export** (plain text there), and **not** in `aria-label`s.
- **Colour is never the only signal:** the name is still text.
- **Find** highlights inside the span (the existing highlight wraps the match). **Inside a find match, the match's own text colour wins over the camp colour**, and the camp colour comes back when find ends. The camp colours fall to about 1:1 on the orange current-match mark (1.18:1 in bkc), and while the reader is searching, find is the task. Find numbering doesn't change. (Decided on t/846#3.)

**Where it must not be used: chips and buttons on the third surface.** Contrast of the camp colours, measured live on prod on the panel's three surfaces (page, card, tinted chip/button):

| Theme | Page surface (acc / saf / skp) | Card surface (acc / saf / skp) | Tinted surface (acc / saf / skp) |
|---|---|---|---|
| light | 5.08 / 6.28 / 5.98 | 4.85 / 6.00 / 5.72 | 4.47 / 5.54 / 5.27 |
| harvard | 5.33 / 7.06 / 6.75 | 4.97 / 6.58 / 6.29 | **4.30** / 5.69 / 5.45 |
| dark | 7.42 / 6.83 / 7.26 | 6.14 / 5.65 / 6.01 | 5.18 / 4.77 / 5.07 |
| bkc | 5.21 / 5.23 / 5.97 | 5.04 / 5.06 / 5.77 | **4.08** / **4.10** / 4.68 |

All camp names in free text sit on the page or card surface, and every value there is at least 4.85:1. On the tinted surface (chips, buttons) Accelerationist in light, harvard and bkc and Safetyist in bkc fall below 4.5, so **camp-coloured text is not used inside a tinted chip or button**; those keep the neutral text colour.

**Acceptance.** (1) Every camp name in the panel's free text is in the right colour: scan the rendered panel for camp names and assert each one's computed colour is its camp token (the same scan I ran on prod: 13 wrong of 32 today, 0 expected). (2) 'Skeptical' and 'skepticism' stay plain. (3) Find still highlights a camp name, in the match's text colour. (4) Unit test for the helper: plural, possessive, lower case, a name inside a longer word, two names in one sentence. (5) Contrast measured live in all four themes. (6) Shots (harvard and dark, 1280): the Bottom line, a dispute with Read both sides open, and a crux with Details open.

### 13.9 Each side of a dispute links to the statement where it was said (human request, 2026-11-30)

In **Read both sides**, each camp's stance gets a **Show in transcript** link to the statement where that camp said it.

**Data gap.** `areas_of_disagreement[].positions[]` is `{ pover, stance }` only: it doesn't say where the camp said it. Matching the stance text to an argument-network node by wording would sometimes link the wrong statement, the same research-integrity risk as the verdict join (t/816). So the link comes from the model, not from a guess:
- **Debate Engine:** each position gets an optional `entry_id`, the stored id of the transcript statement the stance comes from. **The synthesis prompt does not show the model statement ids today, and the transcript's 'S12' is a position label (index + 1 over the full transcript), not a stored id.** So the synthesis transcript is given `[S12]` labels, the model cites one per position, and the engine maps the label to that entry's real id and **validates it**: it must be a statement by that camp in this debate; otherwise the id is dropped with a WARN naming the dispute and camp. (On the desktop path the transcript must reach the synthesis step; that is a one-line change in the synthesis slice, Rosetta Stone's, as a child ticket.) Optional, backward compatible, like t/808.
- **Old debates** have no `entry_id` and show **no link**. Never infer one.

**UI (DebateWorkspace).**
- Under each camp's stance text, a muted **Show in transcript** link, the same control and behaviour as in Strongest arguments (§13.3): scrolls to the statement, outlines it, and its `aria-label` starts with the stance's first words. It is a real `<button>` or `<a href>`.
- Shown only when the position has a valid `entry_id` that exists in the loaded debate.
- If the statement is collapsed (t/783 collapse rule), the link opens it first.
- The link is also on the stance in the Markdown brief as `(statement S12)`, using the same position label the transcript shows (Debate Engine, with the builder).
- No link text change per camp; the camp name stays in its colour (§13.8).

**Acceptance.** (1) A position with a valid `entry_id` shows the link and it lands on that statement, expanding it if collapsed; (2) a position without one shows no link; (3) the engine drops an id that points at another camp's statement or an unknown one, with a WARN, and a test covers it; (4) a before/after on one real synthesis from Debate Engine (after TL spend approval) shows every position linked correctly, which I check by reading the statement each link lands on; (5) keyboard operable; (6) export prints the statement id.
