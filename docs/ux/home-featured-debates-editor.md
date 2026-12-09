# Home: admins choose the Featured debates

Status: proposed, 2026-12-09 (PI request, screenshot `c:\tmp\t11.png`, ticket t/1708). Owner: Design. Build: Rosetta Stone (`components/home/HomeSections.tsx`, `homeFeatured.ts`, the featured config).
Problem: the three cards under FEATURED DEBATES on Home are set in configuration. An admin can't change them without editing config. The PI wants an Edit button there, opening a picker of all community debates with the featured ones ticked, at most three.

## 1. The Edit button (admins only)

```
FEATURED DEBATES                                              [ Edit ]
[ Siloed Training ... ]  [ Music Licensing ... ]  [ Harms Court ... ]
Browse all community debates
```

- A secondary button labelled **`Edit`** on the right of the FEATURED DEBATES heading row, same baseline as the heading. `--text-sm`, standard secondary button style, accessible name `Edit featured debates`.
- **Admins only.** Anyone else sees the section exactly as today: no button, no disabled button, no hint. The check is the existing admin gate the Terms `Manage terms` button uses; the server also refuses a save from a non-admin (not Design's, but named so the build tests it).
- At 390 the button stays on the heading row (the heading is short) with a 44 px target; if the heading plus button can't fit on one line, the button drops under the heading at its left edge, never overlapping.
- **How Home chooses today** (`homeFeatured.ts`, corrected 2026-12-09 after RS's note): `home.featuredDebateIds` is a **pool** of up to 50 ids, and each visit shows **three drawn at random from the pool**, skipping ids that are not community debates. With an **empty pool**, three are drawn at random from the community debates that pass the replay rules (closed, 10+ turns, all three camps). With fewer than one available the section is hidden. So the picker sets the pool: one or two ticked means Home shows only those one or two (no backfill); three ticked means those three, in a random order each visit; none ticked means the automatic selection, and the section is **not** hidden.
- An admin sees the section's heading and the Edit button even when Home would hide it for lack of debates (`No featured debates available. Use Edit to choose up to three.`); for everyone else the section is hidden, as today.

## 2. The dialog

A modal dialog, `role="dialog"`, `aria-modal="true"`, labelled by its title **`Featured debates`**. Opens centered at 1280 (about 36rem wide, max 80 % of the viewport height); a full-screen sheet at 390.

```
Featured debates                                          [ Close x ]
Choose up to 3 community debates to show on Home.
[ Search debates                                  ]
2 of 3 selected                                  (live status)

[x] Siloed Training Datasets
    3 camps · 13 turns · Jun 22, 2026
[x] Music Licensing Settlements
    3 camps · 12 turns · Dec 6, 2026
[ ] Harms Court for AI
    3 camps · 11 turns · Sep 22, 2026
...  (scrolls)

                                          [ Cancel ]   [ Save ]
```

- **List:** every community debate, newest first by the date shown. Each row is a checkbox (native input, 44 px row height) with the debate's title and the same meta line the Home card uses (`{n} camps · {n} turns · {date}`; a debate with no usable title is not listed, as Home skips it). The whole row is the click target; the checkbox has the title as its label.
- **Pre-checked:** the debates currently featured. They are ticked on open, and they also stay at the top of the list in their Home order so the admin sees what is live before scrolling; unticking one does not move it.
- **Search:** one text field above the list, filters by title as you type (case-insensitive, matches anywhere in the title); the status line shows `N of M debates` while a filter is active. Ticks persist while filtering, including for rows hidden by the filter. Empty result: `No debates match "{text}".`
- **Selection status:** a line under the search, `2 of 3 selected`, as a polite live region (`role="status"`).

## 3. The three-maximum state

- At three ticked, every **unticked** row is disabled (native `disabled`, dimmed to `--text-disabled`, not just visually) and each is described by one line the first time it is focused, shared through `aria-describedby`: `You can feature up to 3. Untick one to choose another.`
- The status line then reads `3 of 3 selected. Untick one to choose another.` (text, not colour alone).
- Unticking any row re-enables all. The ticked rows are never disabled.
- Fewer than three is fine. With **one or two** ticked, Home shows only those; the status line says `2 of 3 selected. Home shows just these.` With **zero** ticked, Home picks three community debates automatically; the status line says `None selected. Home picks 3 debates automatically.` (this is a valid save only when the stored pool is three or fewer; see §4a).

## 3a. Over-3 pool (the stored pool has more than three ids)

The pool may hold up to 50 ids (set before this editor existed). The dialog can't show 40 ticked rows under a limit of three, and saving must not clear a pool by accident.

- The dialog opens with **nothing ticked** and a note above the list: `Home currently rotates through {N} debates. Choose up to 3 to replace the rotation.` (`role="note"`).
- **Save stays disabled until one to three are ticked.** Zero ticked is not a valid save in this case, so a pool of 40 can't be wiped to "automatic" by pressing Save on an untouched dialog.
- After Save, the stored pool is exactly the ticked ids; the rotation is gone. The note is the only warning; there is no confirm step, because the admin was told first and the action is the point of the dialog.
- The `Cancel` path leaves the pool untouched.

## 4. Debates that no longer exist (missing ids)

- If a configured featured id is not among the community debates (deleted, unpublished, renamed id), it is shown as a row at the top, ticked, with the text `This debate is no longer available` in muted text instead of a meta line, and a warning mark (text, not colour alone: the words are the cue).
- It counts toward the three while it is ticked, because that is what is configured. The admin can untick it; Save then drops it. Saving with it ticked keeps it (it still counts, and Home skips it as it does today, so Home shows fewer cards).
- Under the list header a one-line note appears only when at least one missing row exists: `Debates marked as no longer available are removed from Home when you untick them.`

## 5. Save and Cancel

- **Save** is disabled until the selection differs from what was featured on open. It saves the ordered list (order below).
- While saving: the button reads `Saving…` and is disabled, the list is disabled, Cancel stays active (it closes the dialog; a save in flight completes and Home updates when it does).
- **Success:** the dialog closes, focus returns to the Edit button, Home's cards update in place, and a polite status announces `Featured debates saved`.
- **Failure:** the dialog stays open with the selection kept and an error line above the footer, `Couldn't save the featured debates. Try again.` (`role="alert"`), and Save re-enabled. If the server refused (not an admin), the line says `You don't have permission to change the featured debates.`
- **Cancel, the close button and Esc** all close without saving. There is no confirm step: the choice is three ticks, easy to redo. A click on the backdrop does not close a modal.
- **Order:** Home draws the three at random each visit, so the picker has no order to set and offers no reordering. In the dialog, ticked debates stay at the top of the list in the stored order, then the rest newest first.
- **Concurrent edit (amended 2026-12-09, Quality on #6442 and the TL's ruling, p/10#885):** `PUT /api/admin/config` writes the **whole** config, and GET returns `lastModified` but PUT takes no expected version, so a stale read could overwrite another admin's change to **other** settings. **Version one therefore checks before it writes, on the client**: opening the dialog does a GET and remembers `lastModified`; on **Save** the dialog re-reads the config (GET) right before the write and compares `lastModified`. If it has moved, Save **refuses and writes nothing**: the dialog stays open, the selection is kept, and the error line (`role="alert"`) reads exactly `Settings changed since you opened this; reopen and try again`. If it has not moved, Save sends the PUT with only `home.featuredDebateIds` changed (built from the fresh read, so every other setting is carried through unchanged).
  - There is no `Reload` button in this version: the admin closes the dialog and reopens it (the message says so).
  - A small window remains between the second GET and the PUT; the client check narrows it and doesn't close it. The real fix is a compare-and-set on the route (`expectedLastModified`, answered with a 409), owned by TaxonomyServer, a T2 server-train change and a follow-up outside this build.
- Focus: opens with focus in the search field; Tab order is search, list rows, Cancel, Save; focus is trapped in the dialog and returns to the Edit button on close.

## 6. Loading, empty and error

- **Loading the debate list:** the dialog opens at once with `Loading debates…` (`role="status"`) in the list area; Save is disabled; Cancel works.
- **Empty list** (no community debates): `There are no community debates yet.`; Save disabled.
- **Failed to load:** `Couldn't load the debates.` with a `Retry` button; Save disabled.
- A very long title wraps to two lines at most, then ellipsis, with the full title in `title`.

## 7. 390 px

- The dialog is a full-screen sheet with a sticky header (title and Close) and a **sticky footer** with `Cancel` and `Save` (each at least 44 px high, side by side at equal width); the search sits under the header and scrolls with the list (not sticky, to leave room for the keyboard).
- Rows are full width, 44 px high or more with the two-line meta wrapping under the title. No horizontal overflow.
- The on-screen keyboard must not cover the footer: the sheet uses the visual viewport height so the footer stays above it.

## 7a. Where the button exists (decided: web only, PI D-95, 2026-12-09)

The featured setting lives in the **runtime config, which the hosted web build uses and the Electron desktop skips**, and the editor writes through the admin config API with an admin session. The PI's screenshot is of the desktop app. **The PI decided (D-95): the Edit button is built for the hosted web build only; the desktop hides it**, since the desktop has no admin session on the hosted API. The PI changes the featured debates on the website. If the button is ever wanted on the desktop, the config route has to be reachable there first, which is a larger change than this spec and a new request.

## 8. Not in this spec

- Reordering (Home draws at random), or featuring more than three.
- Editing a debate's title or description.
- Featuring on any page except Home.

## 9. Review

Design reviews with 1280 and 390 captures, light plus one of dark or bkc: Home as an admin (Edit button on the heading row) and as a non-admin (no button); the dialog open with two ticked; the three-maximum state with the disabled rows and its status line; a search with a filter active; a missing-id row; the failure line; the footer at 390 with the keyboard open (a viewport emulation is enough).
