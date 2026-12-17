# Debate: "sources offered / cited" line and the Sources panel

Ticket: t/2333 (child of t/2328, human request: make better use of source facts in debates). Status: DRAFT for Approved (Design). Owner: DebateWorkspace. Not built.

Problem: a reader cannot tell what evidence the debaters were given, or which of it they cited. Today the debate shows inline citation links, fact-check cards, the node Facts tab (`FactSourceCard`, `docs/ux/fact-source-card.md`) and a diagnostics Evidence tab. Nothing on the statement or the debate says "these documents were on the table; these were cited".

## 0. What the data lets us say (checked in code and on the local corpus, not in the app)

- The offered evidence is saved with the debate: the evidence stage's `work_product` (`facts`, `keyPoints`, `nodesCovered`) is stored as `stage_diagnostics` on the entry's diagnostics. Hosted anonymous saves keep it (D-26, t/1331). Shared links and community debates strip it, so there the line and the offered counts do not exist.
- A document's title comes from `session.doc_meta` (doc id to title, URL, provenance label). Only 57 of 353 local debates have it (31% of the 184 with an evidence stage). The fallback is the quoted title on each item's attribution line in the evidence stage's `raw_response`: on the 127 evidence debates without `doc_meta`, 91.1% of 4,686 items have a real title, 8.0% an id-like title, 0.7% none (Comp-Linguist, p/186#19; a title counts as id-like when it equals the document id after normalising, or is a short humanised id with a long number in it; an id-like title that is not a prefix of its id is missed, so 91% is an upper bound by a small margin).
- Whether a statement CITES a document: the engine records it on every one of the 1,542 evidence-stage entries sampled (`work_product.evidence_utilization.cited_docs`, matched by markdown link, id, slug, full title, or a four-word title start; Comp-Linguist, p/186#19; the content was not audited). That record is a FLOOR: a statement that names a paper by its main title ('Frontier AI Auditing' for 'Frontier AI Auditing: Toward Rigorous Third-Party Assessment ...') is recorded as citing nothing (debate 220842bf), though the text plainly names it. So a document counts as cited when the engine's record lists it OR its title appears in the statement text (case-insensitive, whole-word, markdown link syntax stripped). A title appears as the full title or as the main title before a subtitle colon, and the main title counts only when it would itself be linkable bare (two words or 12 characters). Paraphrase without the title is not counted. Two documents with the same title cannot be told apart and both count.
- Counting is per DOCUMENT, never per fact: one document supplies many offered facts, so we cannot say which fact a statement used.

Wording follows from this: **offered** and **cited**, never "used". The line says what was on the table and what was named; it does not claim the argument relied on the rest.

## 1. The statement line

Under a statement's claim, one muted line: `Sources: 5 offered, 2 cited` (`--text-xs`, `--text-secondary`). Pressing it opens a list directly under it (disclosure: `aria-expanded`, `aria-controls`; Esc with focus inside closes and returns focus).

- The list has one row per offered document: title, then a `Cited` chip (`--accent-text` on `--bg-tertiary`, the neutral chip surface of t/2261; the word carries the meaning, not the colour; contrast of `--accent-text` on `--bg-tertiary` is checked at AA in all four themes before the build, and the chip falls back to `--text-primary` on any theme that fails) on cited ones. Cited rows first, then the rest in offered order. Title falls back to the document id when no title is known; the row then reads `{id}` with the muted note `title not recorded`.
- Each row's title is a button that opens the existing source card (`FactSourceCard`, one card open at a time per statement), so title, authors, one-liner and the open or search action are the ones Design already approved.
- The line shows on a statement only when the debate has an evidence stage for that statement. No evidence stage (an old debate, a shared link, a statement with no retrieval): no line, no gap, no "0 offered".
- `0 cited`: `Sources: 5 offered, none cited` (muted, same style).
- Collapsed cards (Brief view): the line is NOT added; the line belongs to the expanded body, under the claim. The collapsed View-mode lines (t/2157) are untouched.
- Placement in the expanded card: under the claim text, above the Statement | Why | How tabs' body, so it reads in every mode.

## 2. The debate-level Sources panel

In the debate header, a button `Sources (n)` beside the existing header controls; n = distinct documents CITED anywhere in the debate (all camps). It opens the right-hand sheet pattern the debate already uses for the synthesis sources drawer (sheet under 768 px, resizable from 768 px, `useDrawerWidth`); it is a different list from "What this argument drew on" (that one lists taxonomy nodes), so the title is `Sources cited in this debate`, and the two never share a heading.

Each row: title; year (from the metadata date, omitted when unknown, never invented); the one-liner (3 lines max at 1280, 4 at 390, no read-more); the camps that cited it, as the camp's name chips (`campKeys` from the topic, never a hard-coded list); the fact-check verdict of the statements citing it, as VISIBLE text in the row (Design, t/2384, p/14#640): `Fact-checks on statements citing it: DISPUTED (worst of 3)`, singular `Fact-check on the statement citing it: DISPUTED` for one card, because a bare pill beside a title reads as 'this source is DISPUTED' and a card covers a claim of a statement, not the source. Shown when a fact-check card covers a claim of a statement that cites it, in the card's own words from `FACT_PILL_TEXT` via `pillTextOf` in `factCheckView.ts` (SUPPORTED, PARTIALLY ACCURATE, DISPUTED, FALSE, UNVERIFIABLE, and CHECKING… while pending), never a second vocabulary; none shown when there is no card. When several cards cover one document the row shows the worst verdict by the order false, disputed, partially accurate, unverifiable, supported (a pending card never hides a finished one), and the row's `title` names how many cards it summarises (`Worst of 3 fact-checks`); and the `FactSourceCard` actions. Sorted by number of statements citing it, then title.

States:
- Debate with offered data and cited documents: the panel as above, plus a muted first line `{n} cited of {m} offered`.
- Debate with citations but no offered data (no diagnostics): the panel lists the cited sources only; no `of {m} offered`. A cited title is recovered from the statement's markdown links (a markdown link to a URL), the only source left; a plain-text citation with no link cannot be listed (stated in the panel: `Sources named without a link are not listed here.`).
- Known limits of the links-only list (t/2384; Quality, p/19#145; seen in the packed app): a markdown link is cut at its first `)`, so a URL containing a parenthesis is listed truncated; every external link in a statement counts as a source (not only documents), so a link a debater adds for another reason is listed; the same title can appear twice when two links carry different URLs, and a title can carry the provenance label the generation-time linker appended, such as `(arXiv:2512.10169v1)`. None is hidden or fixed here; the panel states only that sources named without a link are not listed.
- No citations at all: the button reads `Sources (0)` with `aria-disabled="true"`, stays focusable and does nothing when pressed; the reason `No sources are cited in this debate` is visible muted text beside it (`--text-xs`, `--text-secondary`) and is also its `aria-describedby`. A native `disabled` is not used: it is not focusable and its title is not read by keyboard or touch. The button is not hidden, so the reader learns the feature exists.
- Metadata fetch failed for a row: the row keeps its title, with `Details could not be loaded.` and a Retry button (the `FactSourceCard` rule); never shown as "no source".

## 2b. A cited title in the text is a link (PI request, 2026-12-16; debate 220842bf)

Problem: today a title becomes a link only when the statement is generated, and only if the debate had a document-title map with a URL. A debate without one (69% of the evidence debates sampled) shows the cited title as plain text, as in a statement that names a paper in single quotes with no way to open it.

Rule, at display time, on every statement body that shows model text (statement, brief points, claim): a title of a document in this debate's offered or cited set (section 0) that appears in the text is rendered as a link-like button, in `--accent-text` with a PERSISTENT solid underline (colour is never the only cue, and nothing hovers on a phone; the glossary mark is dotted, so the two stay distinguishable); focus ring as the global `a:focus-visible`. It opens that document's source card (the `FactSourceCard` actions: **Open document** when a URL is stored, **Search for it** when not, with the footer note). The text itself is unchanged: the quotes and the words stay as written, only the title span becomes the button.

- Matching (the tests pin these): case-insensitive, whole-word (a word boundary at both ends; "Frontier AI Auditing" does not match inside a longer word). A title is eligible when it has at least two words or at least 12 characters; a shorter or one-word title (for example "Safety", "Governance") is linked ONLY when the text has it in quotes, as in the single-quoted case that prompted this. First match per document PER TEXT BLOCK (the claim, each brief point and the body are separate blocks, so each reads on its own; the same document can be a button once in each block). A span the text already links (a markdown link to a URL) is left alone; the existing link wins.
- Where: expanded bodies only. NOT in the collapsed one-line summaries (the Statement, Why and How lines of t/2157), where a button inside a truncated line is a nested control and a cut title leaves half a link; the collapsed lines show plain text.
- The URL comes from the document's metadata as the source card already resolves it (`ai-triad-sources` metadata, often empty). No URL is invented. With no URL the button still opens the card, whose action is the search; the title is therefore never a dead word.
- Only titles we hold are linked. An id-like title (section 0) is not linked in running text: a document id is not a phrase a reader would recognise. A phrase the model paraphrased is not linked.
- Glossary term marks keep their own look (dotted underline). If a title is also a glossary term, the glossary mark yields and the source button shows; the term stays reachable in the Terms section.
- Not applied to shared or community debates when no document set exists for them (section 0): there nothing is linked, as today.
- 390 px: the button is inline text, so its tap area is the text line height; to meet 44 px the card it opens is reachable from the statement's Sources line (section 1), which is the 44 px path. Keyboard: Tab reaches each title button in reading order; Enter or Space opens the card; Esc closes it and returns focus to the title.
- Accessible name: the title text itself, a button with `aria-expanded` and `aria-controls` naming the source card it opens (a disclosure under the text block, as the Facts tab does; not a dialog, so no `aria-haspopup`).

Build note: one pure function (`linkTitlesInText`, in `sourcesOfferedCited.ts`'s family) returns the text split into plain spans and title spans from the offered documents; the statement renderer maps it. Tests: quotes kept; case-insensitive; whole-word (no match inside a longer word); one-word short title linked only in quotes, two-word or 12-character title linked bare; once per block, not once per statement; metacharacters in a title; collapsed line renders plain text; existing markdown link untouched; id-like title not linked; same title twice links the first only; glossary overlap; no document set returns the text unchanged.

## 3. Audience rule

For the `general_public` audience:
- `Source: {title} ({year})` is a link-like button (`--accent-text`, underline on hover and focus) that opens the source card on demand. A cited document whose title is id-like (the title normalised equals or is a prefix of its id, the 30% case in section 0) is OMITTED from this line rather than showing an id to a general reader; if every cited document is id-like, no line. The Sources panel still lists it with the id and the note `title not recorded`.
- The statement line is replaced by one short line `Source: {title} ({year})` per CITED document (up to 2, then `+N more` which opens the same list), with the card on demand; the `offered` count is not shown (it is a research view). No cited document: no line.
- The Sources panel keeps the `Sources (n)` button and rows but shows title, year and one-liner only; camps and verdict chips are shown only in other audiences.
- Other audiences get sections 1 and 2 as written.

## 4. 390 px

- The statement line wraps and has `min-height: 44px` as a tap target (it is a 12 px muted button on desktop); the disclosure list is full width, each row at least 44 px high, the title button the full row. The statement line is reachable without the header button.
- Header: the 390 header is already crowded (title, ID, More, View, DEBATERS). Below 640 px `Sources (n)` is NOT a header button: it is an item inside the More menu, its count in the label (`Sources (3)`), with the same `aria-disabled` rule and reason line when 0. From 640 px up it is a header button beside the existing controls.
- The Sources panel is the sheet (full width under 768 px, 44 px close button, as t/2166); rows stack: title, year and camps on one wrapping line, one-liner, verdict chip, actions.
- No horizontal scroll at 390; titles wrap and are never truncated (the full title is also the accessible name).

## 5. Accessibility

- The line is a real button (name: `Sources: 5 offered, 2 cited`; `aria-expanded` says open or closed, the name does not repeat it); the list is a plain list; `Cited` is text, not colour only.
- Under 768 px the panel is a modal dialog (`aria-modal`, focus trapped, Esc closes) with the labelled heading `Sources cited in this debate`. From 768 px up it is a non-modal labelled region (`role="region"`, `aria-labelledby` the heading) beside the content like the existing synthesis drawer: no focus trap, Esc closes it when focus is inside. In both, focus moves in on open and returns to the opening control on close.
- No live region on open. Counts are not announced as they change (they only change when new statements arrive during a live debate; the button name updates silently).

## 6. Not in this ticket

- Per-fact "used" claims; paraphrase detection (a model call, and a spend decision).
- Changing what the debater is offered (t/2329 to t/2332 are other owners').
- The synthesis crux fact card (t/2334, waits on Debate Engine's t/2332).

## 7. Build notes (for the implementation, not Design)

- One pure module (`sourcesOfferedCited.ts`) computes, from an entry's diagnostics and the session `doc_meta`, the offered documents (doc_meta title, else the raw_response attribution line, else the id) and the cited set by title match; the statement line, the panel and the audience variant all read it, so the counts cannot disagree. Tests: title with regex metacharacters, markdown-link stripped, case-insensitive, same title twice, doc with no title, no evidence stage, doc_meta absent, share-stripped debate.
- `FactSourceCard` takes `nodeId` and `docId` (it fetches node sources); a debate-level row has no single node, so the row passes the first target node that lists the document, or a node-less variant is needed (check with the owner of `components/analysis/FactSourceCard.tsx` before building).
- Camp chips and any camp text come from `useTopic().campKeys`.

## 8. Review evidence (to attach)

Mock or real shots at 1280 and 390 (add: a cited title in running text as a button, with and without a stored URL): the statement line closed and open; a document with no title; the Sources panel with fact-check verdicts; the no-offered-data state; the `general_public` variant; light and one other theme. Design stamps the doc first; shots come with the build.
