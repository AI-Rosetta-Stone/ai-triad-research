# Several topics on one site: which topic am I in, moving between topics, the unknown topic, the root page

Status: UX spec, draft 1 (t/2181, phase 6 of t/1951, D-158). Author: Design. For the Platform Architect (decision item for the root page) and the web client. The PI decided the root page on 2026-12-14 (D-160, section 6): option 1.

Mockups (static HTML in `docs/ux/mocks/multi-topic/`, PNGs on t/2181, all illustrative): 01 a topic page at 1280 (01d dark), 02 the same at 390, 03 the switcher at 1280, 04 the switcher at 390, 05 and 06 the unknown-topic page with the topic list, 05b and 06b without it, 07 root option 1, 08 and 09 root option 2, 10 and 11 root option 3, 12 and 13 a topic that needs sign-in to read.

Draft 2 (2026-12-14) folds in the Platform Architect's answers (p/484#34) and two corrections from ADR-0004 section 5; the root page is D-160. Draft 3 (2026-12-14) applies the PI's decision: option 1, the root stays the AI topic.

## 1. What this takes as given

Given (D-158, ADR-0004, t/2181, and the Platform Architect's answers, p/484#34):

- A topic other than AI is at `/t/<topic-id>/…`; every existing AI address stays as it is. The AI topic's own id is `ai-policy`, so every listed topic, the default one included, is reachable under its own prefix.
- A topic's name (up to 80 characters), its issue (up to 300) and its camps' colours and glyphs come from its manifest. **The manifest has no description and no glyph for the topic itself.** This spec uses the name, the issue as the one description line, and the camp glyphs where a card shows them. If the issue reads badly as a description, the Platform Architect proposes an optional summary field; this spec does not assume one. **Known weakness (Platform Architect, p/484#36):** the AI topic's issue, `The rapid development and deployment of advanced AI`, is acceptable but reads as a subject, not as what a visitor will find. The mocks show it as it would appear. When phase 3 (t/1945) moves each topic's intro copy into its pack, the switcher and the cards take their one line from that copy instead, and the field is raised with Shared Lib then. **No description is hard-coded per topic.**
- One sign-in and one stored API key for the whole site (the key belongs to the person). The **daily AI quota is per site**: the banner shows the same figure in every topic and a switch never changes it. Roles are per topic.
- A person's saved debates and notes belong to the topic they were made in.
- A person sees the topics they may read. **A closed topic (D-211) is read only by named readers and admins, and to anyone else it answers exactly as an unknown id does, page included** (t/2792; #8190, #8199). So no list, row, card, tag or page names a closed topic to a person who may not read it, and there is no `Sign in to read` tag and no page `{Topic name} needs you to sign in` (both of the earlier drafts are withdrawn: each would have revealed that the topic exists). A topic not on the list, and a closed topic the visitor may not read, get the one unknown-topic page of section 4.

This spec supersedes one line of `new-topic-flow.md` section 2: "the hosted app and a signed-out reader keep today's Home and show no chip." On a site that lists two or more topics, the pages of a topic other than AI carry the chip below. The desktop chip is unchanged.

## 2. Which topic am I in (criterion 1, mocks 01, 02)

Every page of a topic other than AI carries one **topic cue**, at every width. It is the same control everywhere; only its place changes.

- **1280 and any width of 640 px and up: the topic chip** at the right end of the location bar, before the ⧉ button: `▣ {topic name} ▾` (the `▣` is a generic mark, the same on every topic). It is the desktop chip of `new-topic-flow.md` section 2 (a `button`, `aria-haspopup="menu"`, `aria-expanded`, accessible name `Topic: {name}. Switch topic`, name truncated at 24 characters, the full name in `title`).
- **639 px and narrower: a tile at the top of the nav rail,** above the first rail item, separated from it by a thin rule. A 34 px rounded square holding the topic's **initials** (the first letters of its first two words, upper case, derived from the name because the manifest gives the topic no glyph) and the topic name under it at the rail's label size (two lines at most, ellipsis, full name in `title`). It is the same button with the same accessible name. At 390 the bar has 278 px for back, title and share, so a chip does not fit there; the rail is always visible, so the cue never scrolls away.
- **The browser tab and history** carry the topic too: `{page} · {Topic name} · Rosetta Stone`. A topic page is never titled like an AI page.
- **Colour and glyphs inside a topic** (the camp chips, the debaters strip, the palette) come from the manifest as in `new-topic-flow.md` section 10. They are not the topic cue: the name is always written.
- **Breadcrumbs, the page content and every in-app link are unchanged.** A link inside a topic stays inside it (`/t/energy-policy/…`).
- **AI pages:** no cue in the options that leave them unchanged (section 6). A site that lists only one topic shows no chip or tile at all, so today's site is untouched until a second topic is on the list.

## 2b. One canonical address per topic (TL, p/471#156; t/2160#4)

The AI topic has two valid addresses: the unprefixed one and `/t/ai-policy/`. **Every link the site generates uses exactly one of them.** For AI it is the unprefixed address while option 1 or 3 of D-160 holds, and the `/t/ai-policy/` prefix for every topic under option 2. Every other topic uses its prefix. So the switcher's AI row, the topic cards, the `Go to the home page` link and shared links go to `/` under options 1 and 3 and to `/t/ai-policy/` under option 2. The page title, the share button and the copy-link action use the same rule. A visitor who arrives by the other valid address sees the same page; the site does not rewrite what they typed.

## 3. Moving between topics (criterion 2, mocks 03, 04)

- **Opening it:** the chip or tile opens the switcher: a popover under the chip at 640 px and up (380 px wide), a bottom sheet at 639 px and narrower (with a scrim, a grab handle, and the rows at least 44 px tall). Title: `Topics on this site`.
- **Rows:** a check on the current topic, the name (bold), the topic's issue as its one-line description (two lines at most, then an ellipsis; see the note below), a tag `Admin` on a row where the signed-in person holds an admin role, and a muted tag `Closed` on a closed topic, shown only to a signed-in person who may read it (a person who may not never receives the row at all). One row per topic the person may read, in the list's order.
- **Footer line:** `One sign-in and one API key for every topic. Your debates and notes stay with the topic they were made in.`
- **Choosing a row** goes to that topic's Home, not to the same page in another topic (the pages differ). Browser Back returns to where the person was. Choosing the current topic closes the switcher.
- **Work in the way:** if a debate or another job is running in this tab, the switcher says so and offers `Wait` and `Stop it and switch` (the restart check of `new-topic-flow.md` section 7); a job is never stopped without an answer. Unsaved edits fall to the page's existing leave-page guard.
- **Keyboard:** Enter or Space opens it, arrows move between rows (`menuitemradio`, the open topic checked), Enter chooses, Esc closes and focus returns to the chip or tile. The sheet keeps focus inside it while open.
- **One sign-in:** moving between topics never asks to sign in again, and the daily AI quota banner shows the same figure in every topic (the quota is per site). **One key:** the stored API key is set once in Settings and is the same in every topic; there is no per-topic key screen. **Roles per topic:** admin-only items (Admin Review, community removal and the like) appear only inside a topic where the person holds the role; a person who administers one topic sees nothing admin-like in another. The `Admin` tag in the switcher is the only place a role is shown outside the pages that use it.
- **Which pages show the switcher** is the option decision in section 6: the non-AI topic pages always do; AI pages do only in option 2.

## 4. The unknown topic, which is also what a closed topic shows (criterion 4, mocks 05, 05b, 06, 06b; mocks 12 and 13 withdrawn, t/2792)

An address `/t/<something>/…` that names no topic the visitor may read:

- **The address is checked first.** It must match the topic-id pattern (lower case, as the manifest defines it) before any lookup. **There is no case redirect**: `/t/Energy-Policy/` is an unknown topic, not a redirect.
- **Status and page:** HTTP 404, `noindex`, title `Topic not found · Rosetta Stone`. The normal rail shows (no topic tile, since no topic is known) and the location bar shows `Not found`.
- **Content (as built, #8097: the client's own page; the older wording of this spec is `That topic isn't on this site`):** heading `This topic does not exist`, the line `Check the topic id in the address, or go back to the default topic.` and the button `Back to the default topic`, served by the server's document with status 404 (#8184). (Earlier draft: heading `That topic isn't on this site`.) If the typed id passes the pattern: `There is no topic called "{id}" here. The address may be mistyped, or the topic has not been added yet.` **If it does not pass, the page shows nothing the visitor typed:** `There is no such topic here. The address may be mistyped, or the topic has not been added yet.` (Heading, title and status are the same.)
- **Whether the page lists the site's topics follows the root decision (D-160).** Under option 2 or 3 the root page already shows the topics, so this page shows the list too (`Topics on this site`: one card per listed topic with its name as a link and its issue line; only topics the visitor may read; mocks 05, 06). Under option 1 the PI may not want the pilot advertised, so the page shows no list, only `Go to the home page` (mocks 05b, 06b).
- **No retry, no redirect to a guess:** the page never offers `did you mean`.
- **`/t/` with no id:** an empty id is malformed, so it gets the unknown-topic page as a 404, never the default topic (ADR-0004 section 5 rule 1; t/2160; Security's table has `/t//x` as a 404, t/2155#4). Under option 1 that is the page without the topic list, with `Go to the home page` (mocks 05b, 06b); the visitor is one click from the root.
- **A topic that exists but is unavailable** (its data cannot be read): title `{Topic name} isn't available right now`, HTTP 503, the sentence `The other topics are not affected.`, and, by the same rule as above, the topic list or `Go to the home page`. It does not show the half-working topic and does not affect the other topics' pages.
- **A closed topic, visited by anyone who may not read it: the unknown-topic page, nothing else** (t/2792, replacing the earlier page `{Topic name} needs you to sign in` and its mocks 12 and 13, which are withdrawn). Same status, title, text and layout as an unknown id, for every visitor who may not read it, whether signed out or signed in without access; it names no topic and carries no tag.
  **What a listed reader who is signed out sees:** the same page, with **one added muted line that is shown on every unknown-topic page to a signed-out visitor, whatever the id**: `If you were given access to this topic, sign in and open the address again.` with the two sign-in buttons (GitHub, Google, 44 px tall). Because every signed-out visitor to any unknown address sees that line, it tells no one that a topic exists; a signed-out visitor to a closed topic and to a mistyped id get byte-identical pages. **Security agreed (t/2792, p/560#2) on four conditions:** (1) the line depends only on the visitor's sign-in state, never on the topic: the page is identical for a closed, an unlisted and a mistyped id, and a signed-in person who may not read it sees no line on any of them; (2) the buttons go to the plain, unprefixed fresh-login; (3) **there is no return to the typed address.** The sign-in is the site's own (a sign-in request under a closed or unknown address is refused like everything else there) and it lands on `/` (the Platform Architect's reading with Security's rule for #8217, which returns `/` for an unknown prefix); the line already says `open the address again`, so the page stays true, and a listed reader then opens the address themselves and gets the topic, anyone else gets the unknown-topic page again, now without the sign-in line because they are signed in; (4) byte-equality tests for the closed and the unknown page. It is built after the fix in #8217 merges.
- **An unknown page inside a known topic** keeps the topic cue and the site's existing not-found page.

## 5. Accessibility, in one place

The cue is a button with the name `Topic: {name}. Switch topic`. The switcher is a menu (popover) or a dialog (sheet) with a heading, `aria-labelledby`, Esc to close and focus return. Rows are at least 44 px at 639 px and narrower, 32 px above. Text and the check meet 4.5:1 and the tile's outline 3:1 in all four themes; nothing relies on colour alone (the name is written; the current topic has a check and a filled row). A move to another topic updates the page title and moves focus to the new page's main heading; a polite message `Opened {Topic name}` is announced once. At 200 % zoom the chip truncates, never wraps onto the title, and the tile's name wraps at two lines.

## 6. The root page: three options (criterion 3; decided: option 1)

**Decided (PI, D-160, t/2181#4, 2026-12-14): option 1.** The front page stays the AI topic, exactly as today, while energy policy is a pilot. Move to option 3 when the pilot should be shown to AI visitors, and to option 2 when there are about four topics; each later step is a new decision of the PI. **What this fixes for the build:** the root and `/` are the AI Home with no AI screen changed; the AI topic's canonical address is the unprefixed one; AI pages show no chip, tile or switcher; non-AI topic pages always do; the unknown-topic and unavailable pages show no topic list, only `Go to the home page` (mocks 05b, 06b); `/t/` with no id gets the unknown-topic page (404), as for any malformed id. Options 2 and 3 below stay as the record and the path for later moves; mock 07 is the one that applies.

The question: what does a visitor see at the site's own address, `/`? Until the PI decided, the root showed the AI topic, as today. The facts that mattered for the decision are in each option.

### Option 1: the root stays the AI topic (mock 07)

- **What a visitor sees:** exactly today's Home. Other topics are reached by their own address or a link; once inside one, the chip's switcher lists every topic, including AI.
- **AI screens that change:** none.
- **For:** nothing changes for current readers; every link and bookmark to `/` keeps working; the least to build.
- **Against:** a new visitor to `/` cannot discover another topic. From an AI page there is no way to another topic except a link given to the person; the switcher exists only after arriving elsewhere.

### Option 2: the root is a list of topics (mocks 08, 09)

- **What a visitor sees at `/`:** the site's name (`Rosetta Stone`), one line (`Choose a topic to explore.`), and one card per topic the visitor may read (name as a link, the issue line and camp glyphs). Choosing one goes to that topic's Home.
- **AI screens that change:** more than one. `/` stops being the AI Home, which is an existing AI address, so every link and bookmark to it now lands on the list. The AI Home needs a new address, **`/t/ai-policy/`** (the AI topic's id; every listed topic is reachable under its own prefix, the default one included), with the old AI addresses other than `/` unchanged. The front page stops being the AI Home, which only the PI can accept. The AI pages gain the chip or tile, because without it a reader of an AI page has no way to another topic except going back to `/`.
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

User-facing; captures from the real app at 1280 and 390 with the rail, light and dark: a non-AI topic page with the chip (1280) and the tile (390); the switcher open at both widths, with the Admin tag on a row and the running-job state; the unknown-topic page (with and without the topic list, and with a typed id that fails the pattern), the unavailable-topic page and the sign-in-required page; the page title of a topic page; keyboard focus on the chip, the tile and a row; whichever root option the PI picks, plus, for option 2, an AI page with the chip. Documents and tests are not stamped.

## 8. Not decided here

The root page (section 6). Whether the topic list grows a search or a grouping when there are many topics. A topic-specific accent colour for the chrome (the manifest has camp colours only, as far as I know).

## 9. Answered by the Platform Architect (p/484#34)

1. The daily AI quota is **per site** (TL ruling, t/2155#7; ADR-0004 section 4, condition 3): the same figure in every topic, unchanged by a switch.
2. Saved debates and notes **belong to the topic**; the stored API key belongs to the person. The switcher footer is right.
3. Every listed topic is shown; there is **no unlisted state**; a topic may **require sign-in to read**. *Superseded by D-211 (t/2792): a closed topic is read only by named readers and admins and answers exactly like an unknown id; sections 1, 3 and 4 say what a person sees.*
4. The manifest has **no topic description and no glyph**: the name, the issue and the camp glyphs are used (section 1). The tile uses initials.
5. Under option 2 the AI Home takes **`/t/ai-policy/`**.

Corrections applied from ADR-0004 section 5 (TL, t/2155#7; Security, t/2155#4): no case redirect; the unknown-topic page shows the typed id only when it passes the pattern; whether that page lists the topics follows D-160.
