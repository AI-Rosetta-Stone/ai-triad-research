# Several topics on one site: which topic am I in, moving between topics, the unknown topic, the root page

Status: UX spec, draft 1 (t/2181, phase 6 of t/1951, D-158). Author: Design. For the Platform Architect (decision item for the root page) and the web client. Nothing here is built until the PI decides the root page (section 6).

Mockups (static HTML in `docs/ux/mocks/multi-topic/`, PNGs on t/2181, all illustrative): 01 a topic page at 1280 (01d dark), 02 the same at 390, 03 the switcher at 1280, 04 the switcher at 390, 05 and 06 the unknown-topic page, 07 root option 1, 08 and 09 root option 2, 10 and 11 root option 3.

## 1. What this takes as given, and what it assumes

Given (D-158, ADR-0004, t/2181): a topic other than AI is at `/t/<topic-id>/…`, for example `/t/energy-policy/`; every existing AI address stays as it is; the topic's name, colours and glyphs come from its pack manifest; one sign-in and one stored API key for the whole site; roles are per topic; the site has a list of topics (t/2182).

I assume, and ask the Platform Architect to confirm (section 9): every topic on the list is readable by anyone who reaches the site; a topic not on the list is not shown anywhere; a person's saved debates and notes belong to the topic they were made in; the manifest carries a one-line description and the topic's name.

This spec supersedes one line of `new-topic-flow.md` section 2: "the hosted app and a signed-out reader keep today's Home and show no chip." On a site that lists two or more topics, the pages of a topic other than AI carry the chip below. The desktop chip is unchanged.

## 2. Which topic am I in (criterion 1, mocks 01, 02)

Every page of a topic other than AI carries one **topic cue**, at every width. It is the same control everywhere; only its place changes.

- **1280 and any width of 640 px and up: the topic chip** at the right end of the location bar, before the ⧉ button: `▣ {topic name} ▾`. It is the desktop chip of `new-topic-flow.md` section 2 (a `button`, `aria-haspopup="menu"`, `aria-expanded`, accessible name `Topic: {name}. Switch topic`, name truncated at 24 characters, the full name in `title`).
- **639 px and narrower: a tile at the top of the nav rail,** above the first rail item, separated from it by a thin rule. A 34 px rounded square holding the topic glyph, and the topic name under it at the rail's label size (two lines at most, ellipsis, full name in `title`). It is the same button with the same accessible name. At 390 the bar has 278 px for back, title and share, so a chip does not fit there; the rail is always visible, so the cue never scrolls away.
- **The browser tab and history** carry the topic too: `{page} · {Topic name} · Rosetta Stone`. A topic page is never titled like an AI page.
- **Colour and glyphs inside a topic** (the camp chips, the debaters strip, the palette) come from the manifest as in `new-topic-flow.md` section 10. They are not the topic cue: the name is always written.
- **Breadcrumbs, the page content and every in-app link are unchanged.** A link inside a topic stays inside it (`/t/energy-policy/…`).
- **AI pages:** no cue in the options that leave them unchanged (section 6). A site that lists only one topic shows no chip or tile at all, so today's site is untouched until a second topic is on the list.

## 3. Moving between topics (criterion 2, mocks 03, 04)

- **Opening it:** the chip or tile opens the switcher: a popover under the chip at 640 px and up (380 px wide), a bottom sheet at 639 px and narrower (with a scrim, a grab handle, and the rows at least 44 px tall). Title: `Topics on this site`.
- **Rows:** a check on the current topic, the name (bold), the topic's one-line description, and a tag `Admin` on a row where the signed-in person holds an admin role. One row per topic on the site's list, in the list's order.
- **Footer line:** `One sign-in and one API key for every topic. Your debates and notes stay with the topic they were made in.`
- **Choosing a row** goes to that topic's Home, not to the same page in another topic (the pages differ). Browser Back returns to where the person was. Choosing the current topic closes the switcher.
- **Work in the way:** if a debate or another job is running in this tab, the switcher says so and offers `Wait` and `Stop it and switch` (the restart check of `new-topic-flow.md` section 7); a job is never stopped without an answer. Unsaved edits fall to the page's existing leave-page guard.
- **Keyboard:** Enter or Space opens it, arrows move between rows (`menuitemradio`, the open topic checked), Enter chooses, Esc closes and focus returns to the chip or tile. The sheet keeps focus inside it while open.
- **One sign-in:** moving between topics never asks to sign in again. **One key:** the stored API key is set once in Settings and is the same in every topic; there is no per-topic key screen. **Roles per topic:** admin-only items (Admin Review, community removal and the like) appear only inside a topic where the person holds the role; a person who administers one topic sees nothing admin-like in another. The `Admin` tag in the switcher is the only place a role is shown outside the pages that use it.
- **Which pages show the switcher** is the option decision in section 6: the non-AI topic pages always do; AI pages do only in option 2.

## 4. The unknown topic (criterion 4, mocks 05, 06)

An address `/t/<something>/…` that names no topic on the site's list:

- **Status and page:** HTTP 404, `noindex`, title `Topic not found · Rosetta Stone`. The normal rail shows (no topic tile, since no topic is known) and the location bar shows `Not found`.
- **Content:** heading `That topic isn't on this site`; one sentence, `There is no topic called "{the address, escaped, cut at 40 characters}" here. The address may be mistyped, or the topic has not been added yet.`; then `Topics on this site`: one card per listed topic with its name as a link and its description. A site that lists only AI shows one card.
- **No retry, no redirect to a guess:** the page never offers `did you mean`.
- **Case:** topic ids are lower case; `/t/Energy-Policy/` redirects (301) to the lower-case address rather than showing this page.
- **`/t/` with no id:** goes to the root page, whatever option is chosen.
- **A topic that exists but is unavailable** (its data cannot be read): title `{Topic name} isn't available right now`, HTTP 503, the sentence `The other topics are not affected.`, and the same topic list under it. It does not show the half-working topic and does not affect the other topics' pages.
- **An unknown page inside a known topic** keeps the topic cue and the site's existing not-found page.

## 5. Accessibility, in one place

The cue is a button with the name `Topic: {name}. Switch topic`. The switcher is a menu (popover) or a dialog (sheet) with a heading, `aria-labelledby`, Esc to close and focus return. Rows are at least 44 px at 639 px and narrower, 32 px above. Text and the check meet 4.5:1 and the tile's outline 3:1 in all four themes; nothing relies on colour alone (the name is written; the current topic has a check and a filled row). A move to another topic updates the page title and moves focus to the new page's main heading; a polite message `Opened {Topic name}` is announced once. At 200 % zoom the chip truncates, never wraps onto the title, and the tile's name wraps at two lines.

## 6. The root page: three options (criterion 3; the PI decides)

The question: what does a visitor see at the site's own address, `/`? Until the PI decides, the root shows the AI topic, as today. **I recommend none of these;** the facts that matter for the decision are in each option and below them.

### Option 1: the root stays the AI topic (mock 07)

- **What a visitor sees:** exactly today's Home. Other topics are reached by their own address or a link; once inside one, the chip's switcher lists every topic, including AI.
- **AI screens that change:** none.
- **For:** nothing changes for current readers; every link and bookmark to `/` keeps working; the least to build.
- **Against:** a new visitor to `/` cannot discover another topic. From an AI page there is no way to another topic except a link given to the person; the switcher exists only after arriving elsewhere.

### Option 2: the root is a list of topics (mocks 08, 09)

- **What a visitor sees at `/`:** the site's name (`Rosetta Stone`), one line (`Choose a topic to explore.`), and one card per listed topic (name as a link, description, camp glyphs). Choosing one goes to that topic's Home.
- **AI screens that change:** more than one. `/` stops being the AI Home, which is an existing AI address, so every link and bookmark to it now lands on the list. The AI Home needs a new address (for example `/t/ai/`), with the old AI addresses other than `/` unchanged. The AI pages gain the chip or tile, because without it a reader of an AI page has no way to another topic except going back to `/`.
- **For:** every topic is a peer and discoverable in one place; scales to many topics; the AI topic is no longer special at the site level.
- **Against:** one more click for every AI reader; breaks `/` for the AI topic; changes every AI page (the chip); with two topics a chooser is heavy for what it does.

### Option 3: the root stays the AI topic and Home gains an `Other topics on this site` section (mocks 10, 11)

- **What a visitor sees:** today's Home, plus a section at its foot headed `Other topics on this site` with one card per other listed topic. The section is absent when no other topic is listed. Once inside another topic, the chip's switcher lists every topic including AI, so there is a way back.
- **AI screens that change:** the Home gains the one section. No other AI page changes (no chip on AI pages).
- **For:** discoverable from the front page the site already has; `/` keeps working; the rest of the AI topic is untouched.
- **Against:** the AI topic stays the site's main character and the others read as extras; the section grows with every topic (above about four it needs a `See all topics` link, which is a list page, so the list of option 2 is built after all); a reader on an AI page other than Home still has no switcher.

### What the options do not decide, and one I rejected

Not decided here: the name shown on the AI topic's Home (`AI Triad` or `Rosetta Stone`), and whether the Home rail item (labelled `Rosetta Stone` today) should be relabelled once a site has several topics. Rejected: a root that redirects to the person's last topic. The same address would show different pages to the same person, a shared link to `/` would land people on different topics, and a first visit would still need one of the three options.

## 7. What needs `Approved (Design):` at build time

User-facing; captures from the real app at 1280 and 390 with the rail, light and dark: a non-AI topic page with the chip (1280) and the tile (390); the switcher open at both widths, with the Admin tag on a row and the running-job state; the unknown-topic page and the unavailable-topic page; the page title of a topic page; keyboard focus on the chip, the tile and a row; whichever root option the PI picks, plus, for option 2, an AI page with the chip. Documents and tests are not stamped.

## 8. Not decided here

The root page (section 6). Whether the topic list grows a search or a grouping when there are many topics. A topic-specific accent colour for the chrome (the manifest has camp colours only, as far as I know).

## 9. Questions for the Platform Architect

1. Is the daily AI quota (`You've used 50% of your daily AI quota`) per topic or per site? The banner appears on every page today, and the answer decides whether a topic switch can change it.
2. Do a person's saved debates and notes belong to a topic (as I assumed in the switcher footer), or to the person across topics?
3. Is every topic on the site's list public for reading? Is an unlisted topic possible, and does it get the unknown-topic page?
4. Does the manifest carry a one-line description and a glyph for the topic itself, besides the camps? The switcher and cards use them.
5. Under option 2, can the AI Home take a new address, or must `/` keep serving it?
