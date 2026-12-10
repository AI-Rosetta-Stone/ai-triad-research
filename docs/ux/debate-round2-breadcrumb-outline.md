# Debate page round 2: short debate name, share and new-window icons on every breadcrumb, outline as a tree

Status: proposed, 2026-12-10 (PI request on t/1801; spec ticket t/1802). Owner: Design. Build: Rosetta Stone (t/1804: the name and the icons), DebateWorkspace (t/1803: the indent and the expanded Transcript, which needs no spec). Builds on `debate-three-views.md` (§1 outline, §7 breadcrumb) and `debate-outline-scroll-spy.md` (§2 cues). The TL's decisions on t/1801#1 stand; this file settles what they leave to Design.

## 1. A 20-character name for the debate in the breadcrumb

The title crumb shows a **short label of at most 20 characters** (the ellipsis counts), computed by one pure function, `shortLabel(title, 20)`, deterministic, no AI call. The full title stays in the tooltip (`title`) and in the crumb's accessible name (`aria-label`), so nothing is lost. Recent, search results and every list keep the full title: only the bar uses the label.

Rules, in order; the first that applies wins:

1. **Clean.** Trim; strip leading and trailing quote marks (`"`, `'`, curly), markdown marks and a trailing full stop. Collapse whitespace.
2. **Short enough.** 20 characters or fewer: use it as written.
3. **A web address as a title** (no spaces and a `.` or `/`, as in `sanders.senate.gov/wp-content/...pdf`): the host without `www.` (`sanders.senate.gov`); cut as in rule 6 if the host is over 20.
4. **A defined acronym.** The first parenthesised run of 3 to 10 capitals, digits, `&` or `-` that follows a phrase, as in `(NAIICP)`: the label is the acronym, prefixed by a jurisdiction code when the title begins with a known jurisdiction: `The United States` or `US` gives `US: `, `The European Union` or `EU` gives `EU: `, `The United Kingdom` or `UK` gives `UK: `, `The United Nations` or `UN` gives `UN: `. The prefix is dropped if the label would pass 20. Later acronyms are ignored.
5. **Strip lead-ins.** Remove, repeatedly from the start, these words (case-insensitive): `the, a, an, should, would, could, can, will, is, are, do, does, whether, how, why, what, which, when, if, in, under, that, resolved`. Stop at the first other word.
6. **Cut at a word boundary** so that the text is at most 19 characters, then add `…` (one character). Drop trailing stop words (`the, a, an, of, to, in, on, for, and, or, be, is, are, as, by, with`) and trailing punctuation before the ellipsis. If the first word alone is longer than 19 characters, cut that word at 19. Capitalise the first letter.
7. **Never empty:** if nothing is left, the label is `Debate` (`Chat`, `Op-ed`, `Inquiry` for the other item places).

The same function serves every item place's title crumb: debate, chat, op-ed headline, inquiry question.

| Title | Label |
|---|---|
| `"The United States Congress should establish a National AI Injury Compensation Program (NAIICP), modeled on ...` | `US: NAIICP` |
| `Senator Sanders ASI ban bill` | `Senator Sanders ASI…` |
| `Should frontier labs be required to hold their model weights in a public-interest escrow?` | `Frontier labs…` |
| `Under what governance conditions could a six-month pause on frontier AI development ...` | `Governance…` |
| `sanders.senate.gov/wp-content/uploads/Ban-Artificial-Superintelligence-Act-Release-Summary.pdf` | `sanders.senate.gov` |
| `AI pause` | `AI pause` |

A unit test table over the real debate titles (the scratch and staging debates) pins the function; any title whose label changes in a later edit must be a deliberate test change.

**Fit with the narrow-width rules** (`debate-three-views.md` §7): the label is the crumb's text at every width; the existing shrink and fold steps (title down to 12 characters, then the fold) still apply when the bar is narrower than the label plus the other crumbs, since the label can still be cut further by ellipsis. At 390 the bar is `← {label}` and the icons of §2.

## 2. Two icons at the end of every breadcrumb

Both icons sit at the right end of the bar, after the crumbs: **Share** (the `Share2` icon of today's `LocationBarShareButton`) and **Open in new window** (as today's ⧉ button, 'Open in new tab' on the web), in that order, 32 px square at desktop, 44 px under 640 px. They are **always shown**, on every place; what changes is whether they act. A tooltip (and `aria-label`) names the action. They never collapse into the crumbs' `…` fold: the crumbs give up width first (the fit function subtracts the two icons).

This **replaces the earlier rule 'no provider means no button'** (t/4786 point 2): the PI wants the same two icons everywhere, so an icon that cannot act is shown **disabled with the reason** rather than hidden. A disabled icon is `aria-disabled="true"` (focusable, so keyboard users reach the reason), has `aria-describedby` pointing at a one-line reason, and shows that reason as its tooltip. Because a tooltip is unreadable by touch, **activating a disabled icon raises an info toast with the same reason**.

### 2.1 Share: what each place does

| Place | Share icon | Reason shown when disabled |
|---|---|---|
| **Debate**, already public (in Community) | copies its public link at once; toast `Link copied` | |
| **Debate**, not public | opens the existing **Share with Community** step (the one from the More menu, same component and copy). Non-admin: the outcome is a submission for review (toast `Submitted for review`, no link yet). Admin: published at once, toast `Published to the community`. **As built:** after a successful submit or publish, a further click on the icon toasts `Already submitted for review` / `Already published to the community` (it never submits twice); the place becomes public (`community=1`) on the next load, and from then on the icon copies its link | |
| **Op-ed, inquiry, chat**, already shared | copies the link; toast `Link copied` | |
| **Op-ed, inquiry, chat**, not shared | the existing confirm popover (`Anyone with this link can view this {label}, without signing in.` Create link / Cancel); after Create link the link is copied and the toast says `Link created and copied` | chat has no link provider yet: `Sharing chats is not available yet.` |
| **POV node** (taxonomy `acc-`, `saf-`, `skp-`) | copies its public path at once (existing `povShareProvider`) | |
| **Other taxonomy places** (situations, policy), **tool pages** (conflicts, cruxes, summaries, validation, organizations), **Home** | web: copies this page's address when the route is open to a signed-out visitor; toast `Link copied` | `Only signed-in people can open this page.` when the route needs sign-in or an admin |
| **Libraries** (My / Community lists) | web: copies the library's address; toast `Link copied`. The recipient sees the same list for their own account, so the tooltip says `Copy a link to this list` | |
| **Any place in the desktop app, where there is no public link** | disabled | `Public links are made in the web app.` Exception: a debate keeps its Share with Community step (it publishes to the hosted community); **as built, POV nodes on desktop are disabled with the same reason** (no desktop POV link button existed before; copying the hosted address when the app knows its web origin is a possible later change, not part of this build) |
| **A private debate or item the viewer cannot publish** (not the owner, an anonymous guest) | disabled | `Sign in to share this.` |

Whether a place is public is decided by the place's **provider**, not by the icon: the registry gains the missing entries (a debate provider that delegates to Share with Community, a generic page-address provider for open routes) and a `reasonUnavailable` string per refusal. The icon asks the provider once on mount and on place change; while it answers the icon shows its normal state, never a spinner.

Toasts are the existing toast host, one line, polite. The icon's own tooltip no longer flips to `Copied!` (the toast is the confirmation); a failed copy keeps today's inline fallback field.

### 2.2 Open in new window: what each place does

| Place | Icon | Reason when disabled |
|---|---|---|
| Item places (chat, debate, op-ed, inquiry), **web** | opens the place in a new tab; the existing `openPlaceInNewWindow` rule | |
| Chat and debate, **desktop** | opens or focuses the popout window (existing) | |
| Op-ed and inquiry, **desktop** | disabled | `Op-eds open in the main window in the desktop app.` / `Inquiries open ...` |
| Every other place, **web** | opens the current address in a new tab | |
| Every other place, **desktop** | disabled | `This page opens in the main window.` |
| **Phone width** (under 640 px) | **not shown** (a second tab is not a phone workflow; the existing t/4772 rule stands); the Share icon stays | |

Sub-crumbs are ignored by both icons: the target is the place, not the current section (`t/1765#1`).

### 2.3 Keyboard, order and fit

- Tab order: back, crumbs, Share, Open in new window. Enter and Space activate. Visible focus ring (`--focus-ring`).
- The two icons keep a 24 px minimum hit area, 8 px apart.
- With the icons present the five-crumb bar fits as before: the fit function reserves their width first (about 72 px at desktop, 88 px at 44 px targets), then shrinks the title, then the group, then folds (`debate-three-views.md` §7).

## 3. The outline as a tree

Today the section rows (Opening statement, Cross examination, Fact check, Terms) sit at the same indent as the view rows (Report, Brief, Transcript), and the rounds are the only indented level, so it reads as two levels. Three levels, each step 16 px:

```
▸ REPORT                      level 1: views; caret at 0, label at 16
▸ BRIEF
▾ TRANSCRIPT
  │ Opening statement         level 2: label at 32
  │ Cross examination
  │   │ Round 1               level 3: label at 48
  │   │ Round 2
  │ Fact check
  │   │ Fact check 1
  │ Terms (38)
```

- **Level 1** (views): uppercase, weight 700 as today, the caret at the left edge, the label at 16 px.
- **Level 2** (sections, and the Report's sections): **sentence case** (not uppercase), weight 500, label at 32 px. Sentence case also stops the truncation seen on `OPENING STATE…` and `CROSS EXAMINA…` in the 1280 rail.
- **Level 3** (rounds, fact checks): weight 400, label at 48 px.
- **Guide lines:** a 1 px `--border-color` vertical line at the x of the parent's label minus 8 px (x = 8 for level 2's children of a view, x = 24 for level 3), running the height of that parent's children. It tells the eye which rows belong to which parent.
- The **scroll-spy cues stay as in `debate-outline-scroll-spy.md` §2**: the current item keeps its weight 700 and **3 px `--focus-ring` bar at the rail's left edge** (the bar spans the full row, it is not indented), its group heading the neutral 3 px bar. The 1 px guide is lighter and thinner than that bar, so the two never read as one.
- **At 390** (the Outline disclosure, `debate-three-views.md` §2): the same three levels and the same 16 px steps; rows are 44 px high; the guide lines are kept.
- Truncation: a row that still cannot fit ends in an ellipsis with its full name in `title`. Rows are never wrapped.
- A view that is not active shows its row only (no children, as built).

## 4. Not in this spec

- The Transcript view showing statements full and expanded (t/1803, the TL's decision (4); `Collapse earlier turns` stays a user choice).
- A revoke control for a shared link, or replacing a link, from the icon (the existing popover keeps those where they exist).
- Short labels for library or tool pages (their crumbs are already short).

## 5. Review

Captures at 1280 and 390, harvard plus one of dark or bkc: the debate bar with a `US: NAIICP` style label and the full title in the tooltip; a 5-crumb Transcript bar with both icons; the Share icon on a public debate (toast), on a not-public debate (Share with Community step), disabled with each reason (guest, desktop, chat); the new-window icon enabled and disabled; the outline with three indented levels in Report, Brief and Transcript; the scroll-spy current item on a level-3 row. Plus the unit table of §1 and a keyboard pass on the icons.
