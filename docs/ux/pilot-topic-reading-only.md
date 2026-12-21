# A topic that offers reading only: its front page, and a tool it does not offer

**Last updated:** 2026-12-18  **Author:** Design

Status: UX spec, draft 1, 2026-12-18. Owner: Design. Ticket t/2588 (parent t/2584; client build t/2587, Rosetta Stone). Decision: D-212 (a), the PI, t/2584#7: on the hosted site the energy policy pilot offers browsing the taxonomy, opening an item with its sources, and search; debates, op-eds, chat, community sharing and editing are added later, one at a time, each by its own decision. Builds on `multi-topic-site.md` (the topic cue and switcher are unchanged).

Mockups (static HTML in `docs/ux/mocks/pilot-topic/`, all illustrative; camp names, counts and starting points stand in for the topic's own data): pt-01 the front page at 1280 (pt-01d dark), pt-02 at 390 (pt-02d dark), pt-03 a tool the topic does not offer, pt-04 hidden compared with disabled.

## 1. The rule: a tool a topic does not offer is hidden, not disabled

**Decision (Design recommendation; the TL or PI may overrule): hide it everywhere it would be offered.** Compare in pt-04.

- **Hidden:** the rail shows only what works (Rosetta Stone and Taxonomy), nothing needs a reason read aloud, and the page has no hole where a tool used to be. A tool appears later by being added to the topic's list, with no redesign.
- **Disabled with a reason:** on this topic four of six rail entries would be inert and each needs a reason, so the rail reads as broken; it invites "when?", which each later tool answers by its own decision; and a disabled control is poor for a keyboard and screen-reader user.

**One source of truth: the topic's list of offered tools.** It lives in the site's topic list (deployment configuration, like `anonymousReading`), not in the pack's manifest: the same pack offers every tool on the desktop (Platform Architect, p/484#50). The field is `tools`: either `all` or a list of tool ids from the navigation's own ids. **Reading is always offered and is not in the list**, so a reading-only topic has an empty list, and an absent field means empty. The page gets it from the client configuration before the first render. The rail, the bottom navigation and More menu, the hamburger menu, Home's sections, and every in-page entry point to a tool read the same list. The tool ids are the ones in `navConfig` (`taxonomy`, `debate`, `chat`, `opeds`, `community`, `inquiry`, edit). Adding an id to a topic's `tools` list is the whole change that makes a tool appear.

**Every other navigation entry is a tool too, including the Advanced drawer's `Other Tools`** (Edge Browser, Policy Dashboard, Vocabulary, Intellectual Lineage; Platform Architect, p/484#54). **Decision: a reading-only topic hides all four.** D-212 (a) offers exactly three things (browse the taxonomy, open an item with its sources, search) and says each further tool is a later decision; these four are further tools, even though each only reads. So the rule has no exception: **an entry is shown only if it is reading (always offered) or its id is in the topic's `tools` list.** The four entries therefore need ids in the navigation's list (`edges`, `policy-dashboard`, `vocabulary`, `lineage`, or whatever `navConfig` names them), so that a later decision can offer one by adding its id. With all four hidden, the drawer holds nothing the topic offers, so the Advanced entry is hidden too (the earlier rule). The server routes behind the four are not needed for the pilot.

**Hidden means all of these, not only the rail:**

- Rail and bottom entries; the Advanced drawer when none of its entries is offered.
- Home sections that belong to a tool: the debate hero (topic box and starter chips), community debates, featured debates, `Meet the perspectives` chat links (`Chat with this camp`).
- Entry points inside pages: `Debate this question`, `Chat about this`, share, copy to My, edit and add buttons.
- The daily AI quota banner and sign-in prompts that exist for a tool ("This debate can't be continued without signing in"). A topic that offers no AI tool shows no quota line.

**A direct address to a tool the topic does not offer** (a pasted or old link such as `/t/energy-policy/debate/…`) shows the page in pt-03, never a blank or error screen:

- Heading `{Tool} aren't available in this topic` (`Debates`, `Op-eds`, `Chats`, `Community pages`).
- One line: `{Topic name} offers {list of what it offers}.` The list is built from the topic's offered tools in words: `browsing the taxonomy, opening an item with its sources, and search`.
- Primary button `Go to {Topic name} home`; and a link `Open {Tool} in {default topic name}` only when that tool exists there. No promise, no `yet`, no `coming soon`: each later tool is its own decision.
- Page title `{Tool} · not offered here · {Topic name} · Rosetta Stone`. Focus goes to the heading; the topic cue and rail are as on any page of the topic.

## 2. The front page (pt-01, pt-02)

The topic's Home, replacing today's Home for a topic that offers reading only. Same 880 px column as Home. Top to bottom:

1. **Eyebrow and title.** `Topic` (small, upper case) and the topic's name as the one `h1`. Under it the manifest's issue, as the one description line (the same line the switcher shows; no text hard-coded per topic).
2. **Search** (the tool's own entry, a card): label `Search this topic`, a single field, a primary `Search` button (44 px), and one muted line: `Finds items in the {Topic name} taxonomy. Open one to see the sources behind it.` The field submits to the taxonomy search. At 390 the button is full width under the field.
3. **Browse by perspective.** One card per camp, three across at 1280 and stacked at 390: the camp's name in its colour with a left rule (the name is written, so colour is never the only cue), a muted line `N beliefs · N desires · N intentions` from the data, and a `Browse` link to that camp's taxonomy. Names and colours come from the manifest.
4. **Start with.** Optional: three to five of the topic's starting points (its seed items), each an ID in mono and the item's label as a link that opens it. If the topic has no starting points, the section is omitted, not shown empty.
5. **How to read an item.** Three small steps in a row (stacked at 390): `1. Pick a perspective`, `2. Open an item`, `3. Follow its sources`, each with one line. This is the only explanatory content; it is what a first-time reader needs and no more.
6. **One closing line**, muted, under a rule: `In this topic you can {what it offers}. {Not offered tools, in words} are not available here.` plus a `Switch topic` link. The sentence is generated from the topic's offered tools (section 1), so it changes by itself when a tool is added. It is the only place the page mentions what is missing; the page does not apologise or explain.

**What the page does not show:** the debate hero, community debates, featured debates, the free-tier line, the quota banner, `Chat with this camp`, any edit or share control.

**When a tool is added later,** its Home content returns under the same list rule (a topic that offers debates gets the hero above `Browse by perspective`, and so on), and the closing line's sentence changes. Nothing on this page is rebuilt.

**States:** loading shows three skeleton cards for the perspectives and no search field flash; an empty topic (no camps yet) shows the title, the search card and the line `This topic has no content yet.`; a failed load shows the topic's existing error page (`multi-topic-site.md` section 4).

## 3. Saved preferences and the quota

- **Preferences:** a person's saved preferences are not available under another topic until the user stores are per topic, so the topic starts from defaults. **Nothing on the front page says so.** The Settings dialog, in a topic that is not the default one, shows one muted line at its top: `Settings you saved in other topics don't apply here yet.` It is not a banner and not repeated anywhere else.
- **Quota and API key:** the site-level quota banner and the key prompts are tool features (section 1), so they do not appear in a topic that offers no AI tool. The key and the quota remain per person and per site in Settings, unchanged.

## 3b. Sources whose fields are missing (TL ruling t/2584#15; fields per Platform Architect, t/2584#18)

Under a pilot topic a node's sources are read from the index the pack carries, which lacks some fields. A missing field arrives as an explicit null and is **never a blank**: it gets the wording below. Two cases are told apart, because a label repeated on every row is noise: a field that is null for **every** row is said once, at the top; a field that is null for **some** rows is said on those rows.

**What is null.** The quote is always there. The **point line** is always null for now. The card's **title, address and authors** are null when the pack has no sources index or the document is not in it; the Sources tab then has only the source id.

**The Sources tab** (a node's sources list):

- When the title, address or authors are null for every row: one muted line at the top of the tab, `--text-secondary`, `--text-sm`: `This topic's sources show the quoted passage only. Titles, authors and links are not recorded.` Each row then shows the source id (mono, `--text-sm`) and the quote, and nothing else; no per-row `not recorded`.
- When the point line is null for every row (today, always): the same top line gains a second sentence: `The point each source makes is not recorded.` There is no `Point` label on any row.
- When a field is null for some rows only: that row shows `Title not recorded` (the existing wording of `DebateSourcesPanel`), `Authors not recorded` or `No link recorded` as a muted line in the place the value would be. A row with a null title still shows its id.

**The fact's source card** (and any card that opens from a source):

- **Title null:** the title line shows the source id (mono) with a muted line under it, `Title not recorded`. The existing slug fallback and its single WARN stay.
- **Authors null:** the meta line reads `Authors not recorded` in `--text-muted`, in the place of the authors, followed by the date and type when present (`Authors not recorded · 2024 · Report`).
- **Address null:** the existing `No link is stored for this document.` note stays, and the action is `Search for it` **only when the title is recorded**. With no title the id is not a search term, so no button is offered and the note reads `No title or link is recorded for this document in this topic.`
- **Point line null:** the point row is not rendered, and one muted line under the quote says `The point this passage makes is not recorded.` The quote is shown as today.
- Nothing is an error: no red, no icon, no `Details could not be loaded` for a field that is null by design. That message stays for a failed load only.

**Same on a phone.** The notes wrap at 390; the Search button, when offered, is 44px tall. All of it is text, so it is read in order by a screen reader (no tooltips, no live region).

**Evidence (Rosetta Stone, t/2587):** a Sources tab with every field missing (top note, id and quote only); a tab with some rows lacking a title; a source card with a null title, null authors and null address; one with a title but no address (the Search button and note); at 1280 and 390, light, with one in dark.

## 4. Accessibility and phone

- One `h1`, then `h2` for each section. The search field has its visible label. The perspective cards and starting points are real links with the camp's or item's name as the link text (`Browse` alone is not enough: its accessible name is `Browse {camp name}`).
- 390: every control and link is at least 44 px tall, the cards and steps stack, the rail is the 88 px rail with the topic tile (`multi-topic-site.md` section 2), no horizontal scroll.
- The closing line and the topic cue are the only places the page tells the reader what the topic offers and where it is; colour is never the only cue.
- All text meets 4.5:1 in light, dark, bkc and Harvard; the mockups show light and dark only.

## 5. Evidence for the stamp (Rosetta Stone, t/2587)

The sources evidence is listed in section 3b. For the rest: the front page at 1280 and 390, light and dark; a topic with no starting points; the pt-03 page for a pasted `/debate` address, at 1280; the rail showing only Rosetta Stone and Taxonomy; keyboard: Tab order through search, perspective links and starting points; a DOM line showing the Settings line only in the non-default topic; and a check that the default (AI) topic's Home and rail are unchanged.

## 6. Open points

- The closing line, the `Start with` section and the `Browse` card counts need the topic's data to supply the starting points and the per-camp counts. If the counts are not cheap to compute, the card shows the camp's name and `Browse` only.
- Whether the Advanced drawer is hidden or kept when it still holds an offered entry is a build detail: keep it if it holds one.
