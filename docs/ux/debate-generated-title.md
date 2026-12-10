# Debate heading: generated title, description, source link, AI-drafted chip

Status: spec for t/1857 (PI request t/1855, look accepted by TL on t/1855#2). Author: Design. Implementer: DebateWorkspace. Data: Debate Engine (p/255#96).

## 1. Problem

A debate started from a document or URL is headed by the raw address (`blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait`). A reader learns nothing from it. The engine now supplies a title and a short description; the heading shows them, and keeps the source reachable.

## 2. Data (from Debate Engine)

| Field | Meaning |
|---|---|
| `session.topic.title` | Generated or edited title |
| `session.topic.description` | 2 to 4 sentences, plain text |
| `session.topic.title_provenance` | `ai-drafted`, `human-edited`, or `fallback` |
| `session.topic.title_model` | Model that drafted it (used only in the chip's title attribute) |
| `session.topic.final` | Unchanged: the source URL or the question text |

The component reads these fields and nothing else; it never derives a title from the URL.

## 3. Layout (desktop, 1100 px and up, inside the 880 px column)

```
┌──────────────────────────────────────────────────────────┐
│ Title of the document, as generated        [AI-drafted] [More ▾]
│ Two to four sentences saying what the source argues and
│ why it is being debated. Plain text.
│ Source: blogs.microsoft.com ↗
├──────────────────────────────────────────────────────────┤  (existing rule under the heading)
```

1. **Title.** The heading element that today holds the URL (same level, same weight 600 and size as today). It wraps to at most **2 lines**, then ellipsis; the full title is in `title`. It no longer truncates on one line.
2. **AI-drafted chip.** Inline after the title text on the same line when it fits, otherwise on the line below the title, never wrapped inside the title's ellipsis. Only when `title_provenance === 'ai-drafted'`. `human-edited` and `fallback` show **no chip**. The chip is the existing provenance chip (`entity-more-info-link.md` §AI-drafted, text `AI-drafted`), with the title attribute `Title and description drafted by {title_model}; not yet reviewed` (omit `{title_model}` clause when absent: `Title and description drafted by an AI; not yet reviewed`). It is not interactive.
3. **More ▾.** Unchanged, right-aligned on the title's first line.
4. **Description.** A `<p>` directly under the heading, `--text-sm`, `--text-secondary`, at the card measure (no `ch` cap: the 880 px column is the measure, t/1854), `margin: var(--sp-1) 0 0`. Plain text only: no markdown, no term marks (it is a heading block, not debate prose). Shown in full; no clamp and no Read more (t/1813). Rendered as text, never as HTML.
5. **Source line.** One line under the description: `Source: {host} ↗`, `--text-xs`, `--text-secondary`. The whole `{host} ↗` is one link to `topic.final` (when it is an http or https URL), opens in the system browser like the More info row, `rel="noopener noreferrer"`. `{host}` is the hostname without `www.`. The link text never shows the path; the full URL is its `title` attribute. A `topic.final` that is not an http/https URL (a typed question) shows **no Source line**.
6. The existing border under the heading stays under the Source line (or under the description when there is no Source line).

## 4. States

| State | Heading shows |
|---|---|
| `title_provenance` `ai-drafted` | Title, chip, description, Source |
| `human-edited` | Title, description, Source, no chip |
| `fallback` (the engine could not generate) | Today's heading exactly: `topic.final` as the heading text, no description, no chip. The Source line is **not** added (the heading already is the URL) |
| Older debate with no `title` field | Same as `fallback` |
| Fields not yet arrived (debate just started, seconds) | Today's heading (`topic.final`). When the fields land, the text swaps in place; the heading block may grow by its new lines but the layout below it must not jump after the first paint of the report, so reserve nothing and animate nothing: swap once. No skeleton, no spinner |
| Description empty but title present | Title (and chip), Source; no empty paragraph |
| Title present, `final` is a typed question | Title and description; no Source line |

Aria: the title keeps its heading role and level. The chip is text, readable in order. The Source link's accessible name is `Source: {host} (opens in a new window)`. No live region: the swap is not announced.

## 5. 390 px (phone)

1. Same order, one column, full width of the pane (no `ch` cap).
2. Title wraps to at most 3 lines, then ellipsis; the chip drops to its own line under the title, left-aligned. More ▾ stays at the right of the title's first line, 44 px target.
3. Description at `--text-sm`, full text, wraps freely.
4. The Source link has a 44 px tall tap target (padding, not larger type).
5. Nothing scrolls sideways; a long unbroken host wraps with `overflow-wrap: anywhere`.

## 6. Themes and contrast

Tokens only: `--text-primary`, `--text-secondary`, `--border-color`; the chip uses its existing tokens. Measure description and Source contrast in all four themes (light, dark, bkc, harvard); `--text-secondary` at `--text-xs` must clear 4.5:1 or the line takes `--text-primary`.

## 7. Where else the title shows

The browser tab, the Debates list row, the breadcrumb crumb and the share card should use `title` when present and `topic.final` otherwise. Only the heading in this spec shows the description, the Source line and the chip. The breadcrumb keeps its 20-character rule (`debate-round2-breadcrumb-outline.md`), with the full title in the item's `title`.

## 8. Not in scope

Editing the title or description in the UI (no control here; `human-edited` is set elsewhere). Translating them. Showing `title_model` anywhere but the chip's title attribute.

## 9. Acceptance captures (packed, 1280 and 390, light and dark)

1. `ai-drafted` with a long title (2-line wrap) and a four-sentence description.
2. `human-edited` (no chip).
3. `fallback` and an older debate (today's look).
4. A typed-question debate with a title (no Source line).
5. The 390 layouts of 1 and 2, with the chip on its own line.
6. Keyboard: Tab reaches the Source link, ring visible; the chip is not a tab stop.
