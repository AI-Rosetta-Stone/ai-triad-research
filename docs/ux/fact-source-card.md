# Facts tab: source details card

Ticket: t/1746 (PI request 2026-12-09). Problem: a fact in the node's Facts tab shows `Doc: <slug>  Period: 2026-09` and, when no snapshot resolves, `Source document not available for this fact.` The user cannot tell what the source is, or get to it.

Data (from t/1746#1): `ai-triad-sources/<slug>/metadata.json` has `title`, `authors`, `date_published`, `url` (often empty), `source_type`, `one_liner`.

## 1. Where it sits

Each fact card keeps its title, statement and `precise` chip. The `Doc:` / `Period:` line becomes a **source line**: a text button `Source: {title}` (title in place of the slug; falls back to the slug when no metadata resolves), `--text-xs`, `--accent-text`, underlined on hover and focus, with a `▾` that turns to `▴` when open (`aria-expanded`, `aria-controls`). The `Period:` text stays beside it, as today.

Pressing it opens the **source card** in place, directly under the source line, inside the fact card (not a popover: it carries buttons and must stay reachable by touch and keyboard). Only one source card is open per fact; several facts may each have one open. Press again, or Esc with focus inside, closes it and returns focus to the source line. The `Source document not available` line is removed; its job moves into §4.

## 2. The card

Plain panel inside the fact card, `--surface-sunken`, 1px `--border`, `--radius-sm`, padding `--space-3`. Contents, top to bottom:

1. **Title**: `--text-sm`, semibold, wraps (never truncated).
2. **Meta row**: `{authors} · {date} · {source type}`, `--text-xs`, `--text-secondary`. Authors: up to 3 joined with commas, then `+N more`; the full list is in the `title` attribute. Date: `YYYY-MM-DD` as the metadata gives it (or `YYYY-MM`, `YYYY`; never invented). A missing field is dropped with its separator, never shown as `unknown`.
3. **Summary**: the `one_liner`, `--text-sm`, max 3 lines at 1280 and 4 at 390, no read-more (it is a one-liner). Absent: no line, no gap.
4. **Actions row** (§3).
5. **Footer note**, only in the no-URL state (§3).

## 3. The buttons

One primary action, chosen by the data. Both are ordinary buttons (`--btn-secondary`, text label, 32px high at 1280, 44px at 390); a trailing `↗` is `aria-hidden`.

| State | Primary | Footer note |
|---|---|---|
| `url` is a valid `http(s)` URL | **`Open document ↗`** opens it through the existing external-open (desktop: system browser; web: new tab with `noopener`). | none |
| `url` empty or not `http(s)` | **`Search for it ↗`** opens a new browser tab with a web search for `"{title}" {first author}` (URL-encoded; the one engine is a config constant). | `No link is stored for this document. The search opens in your browser.` (`--text-xs`, `--text-secondary`) |
| Title missing too | **`Search for it ↗`** searches the slug with hyphens as spaces. | as above |

**As built (#6493, accepted):** there is no separate `View snapshot` button; picking a fact already opens the snapshot pane. The card shows only the one primary action.

Never both `Open document` and `Search for it`. The `javascript:` and other schemes are refused (the button falls to the no-URL state). There is **no open-failure message** (as built, TL ruling t/1746#4): the card calls the existing external-open and the bridge resolves whether or not the tab opened, so there is no failure to show. The only inline error line is `Details could not be loaded.` for a failed source fetch (§4).

## 4. States

- **Loading** (metadata fetch for the first open): the card shows the title line as a skeleton bar and the actions row `Open`/`Search` hidden; max 1 s feel. No spinner text. Announce nothing.
- **No metadata at all** (slug does not resolve): the card shows the slug as the title, no meta, no summary, and the `Search for it` button (§3 third row) with the footer note. This replaces `Source document not available for this fact.`
- **Fetch error**: same as no metadata, plus `Details could not be loaded.` under the title (`--text-xs`, `--text-error`).
- **Keyboard:** Tab order: source line, then the card's buttons. Enter and Space activate. Visible `--focus-ring`.
- **Screen readers:** the card is `role="group"` labelled by the title; the toggle announces `Source: {title}, expanded/collapsed`.

## 5. 390

Full width of the fact card, no horizontal scroll. The meta row wraps, one item per line only if it cannot fit. The primary button is full width and 44px high. The source line itself wraps to two lines at most, then cuts with an ellipsis (the full title is in the card).

## 6. Review evidence

Captures at 1280 and 390, harvard plus one of dark or bkc: card closed and open with a URL; open without a URL (note and `Search for it`); long title and 5 authors; no-metadata fallback; snapshot present. The search query shown in the opened tab (a recording or a bridge-call test is enough for the open itself).
