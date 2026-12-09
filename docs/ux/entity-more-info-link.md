# Entity card: "More info" link and AI-drafted marking

Status: proposed, 2026-12-09 (PI feature t/1692, build ticket t/1695, TL brief on t/1695#1). Owner: Design. Build: Rosetta Stone (`shared/DebateTerm.tsx` `EntityBody`, `shared/EntityDetail.tsx`), after Shared Lib's `moreInfoRef(entity)` (t/1693).
Problem: most entities had no description and none showed a link for more information. The data now carries `external_refs: [{label, url}]` (a Wikipedia link where one could be verified) and an AI-drafted description for the ones that had none. The card has to show the link, and has to say honestly when the description was written by an AI.

## 1. The link on the hover card (`DebateTerm` entity card)

Card order, top to bottom (the new rows are marked *new*):

1. Title (entity name), then the chips `{type}` and the provenance chip (`AI-drafted`, `Human-edited` or `Human-authored`, as today).
2. `Merged from …` line, when it applies.
3. Description, clamped at 220 characters with `Show more`, as today.
4. *new:* **AI note**, only for an AI-drafted description (§3).
5. *new:* **More info link row** (below).
6. `Linked from this debate as "…"` line, `From turns …` line, as today.
7. Actions: `Open entity`, `Edit` (admin), `Close`.

```
NIST  [organization] [AI-drafted]
The US National Institute of Standards and Technology, which publishes the AI Risk
Management Framework. ...                                              Show more
Written by an AI and not yet reviewed.
More info: Wikipedia ↗
From turns S26, S36
                          Open entity    Edit    Close
```

- **Row:** one link whose visible text is `More info: {label} ↗`, where `{label}` is the ref's own label verbatim (`Wikipedia`, `Wikidata`, or whatever the registry gives). The whole phrase is the link, so the target is the full phrase, not just the label. `--text-sm`, `--accent-text` (the link token as built; not `--link-text`, not `--focus-ring`), underlined. The `↗` is a decorative glyph (`aria-hidden`) in the same colour.
- **Which ref:** exactly one, the one `moreInfoRef(entity)` returns. The card never lists several; the full list is in the entity detail (§2).
- **Nothing to show:** if `moreInfoRef` returns nothing (no refs, or none with a valid http or https url), the row is not rendered: no placeholder, no empty line, no gap. The card is as today.
- **Label rule:** the label is shown as stored. A label longer than 28 characters is cut with an ellipsis on screen (`text-overflow` on an inline-block, the full text in the accessible name); a missing label can't happen (the validator requires one) but if it does, the row shows `More info ↗` with the hostname in the accessible name.
- **Placement:** its own line, `margin-top: --sp-2`, not in the actions row. The actions are things the app does; this leaves the app, so it reads as content.
- **Tab order:** after `Show more`, before `Open entity`. Opening the link does not close the card.

### External-link affordance and accessibility

- Accessible name: `More info: Wikipedia, opens in your browser` on desktop and `…, opens in a new tab` on the web build (the visible text `More info: Wikipedia` is contained in it). `title` carries the hostname (`Opens en.wikipedia.org`); it is supplementary, never the only cue.
- Desktop opens through the existing safe external-open bridge (a scheme-checked `shell.openExternal`), never a renderer navigation; web is `<a target="_blank" rel="noopener noreferrer">` (TL brief). A `javascript:` or other non-http(s) url never renders a link.
- Focus ring `--focus-ring`; hit target at least 44 px high at 390 (padding on the row, not extra text).

## 2. The link in the entity detail (`EntityDetail`)

- The same single link row sits **directly under the description** (the hero), above the existing References section.
- The **References** section keeps listing every `external_refs` entry (favicon, label, domain, `↗`, via `ExternalLinkRow`), including the one the More info link shows. The duplication is deliberate: the link under the description is the quick path, References is the full list.
- No References section and no link when there are no refs (as today).
- The provenance chip and the AI note (§3) show in the detail too (as built, accepted t/1695): the chip sits beside the status pill, and the AI note sits directly under the description. Today the detail shows the description with no provenance cue.

## 3. Marking an AI-drafted description

- The provenance chip stays on the card header as it is (`AI-drafted`, text not colour alone, neutral chip style).
- **New:** for an AI-drafted description, a muted line directly under the description: `Written by an AI and not yet reviewed.` (`--text-xs`, `--text-secondary`). It is on screen, not in a tooltip, because a `title` can't be read by touch (390) or screen reader users. The existing chip `title` stays as a mouse tooltip.
- `Human-edited` and `Human-authored` show the chip only, no line. An absent provenance is treated as human-authored (grandfathered), as today.
- The line sits above the More info link, so a reader sees what the text is before the link that lets them check it.
- When the AI note and the More info link are both present, no extra wording ties them together; the order does it.

## 4. 390 px

- The card is full width (the term popover already is). Description, AI note and the More info row stack in the order of §1.
- The row wraps under the AI note, never beside it. A long label is cut at 28 characters (§1), so the row stays on one line at 390.
- Chips wrap as today. Row height at least 44 px. No horizontal overflow.

## 5. Edge cases

- Redirected (merged) entity: shows the target's description and link; the `Merged from` line stays.
- A ref whose host is unreachable: nothing in the card knows that; the link is a link.
- An entity with several refs and no Wikipedia one: the card shows whichever `moreInfoRef` returns (Shared Lib's rule, not Design's); only one is shown.
- Loading, error and not-found states are unchanged and show no link.
- The anonymous and community views show the link the same way (it is public data).

## 6. Not in this spec

- The editing workflow for adding URLs (t/1692 D) and the data backfill (t/1692 A and B).
- Showing favicons or previews on the card.
- A "report a wrong link" control.

## 7. Review

Design reviews with 1280 and 390 captures, light plus one of dark or bkc: a card with description, AI note and More info link; a human-edited card (chip, no AI note, link); a card with no refs (no row, no gap); the entity detail with the link under the description and the References list; a long label cut at 390; the link click opening the browser (a recording or a bridge-call test is enough for the open itself).
