# Tool navigation: each tool remembers where you were

Status: spec for t/1935 (PI request, t/1934). Author: Design. Builder: Rosetta Stone (t/1936). Extends `navigation-location-bar.md` (read it first: the bar, the crumbs, Back and Forward, the phone bar).

## 1. What the PI asked

1. Clicking a tool in the rail returns to **its last state**: its collection, or the instance that was open.
2. **Double-clicking** a tool goes to its **collection** and forgets the instance.
3. The **history dropdown** (the ▾ Recent menu) is removed. The Back and Forward arrows stay until the PI's D-134 decides (default: keep).

## 2. Words

- **Tool**: one rail item: Rosetta Stone (home), Debate, Chat, Op-Ed Studies, Inquiry, Taxonomy.
- **Collection**: the tool's list page (the library with its My and Community variants; for Taxonomy, the landing of the current perspective tab with nothing selected; for Rosetta Stone, the home page).
  The list gesture lands on that landing with nothing selected (it skips the desktop first-node auto-select once). Opening a perspective tab by any other route may still select its first node on desktop (t/4640); that is unchanged.
- **Instance**: one open item in the tool (a debate, a chat, an op-ed set, a question, a taxonomy node).
- **Last state**: the most recent place the user viewed **in that tool**, nothing more. Going to the collection by any route (double-click, the tool crumb, the phone up) makes the collection the last state. There is no separate "forget" step: forgetting is the consequence of being at the collection.

## 3. What the last state includes

| Included | Notes |
|---|---|
| The place the location bar records for the tool: instance id plus its view and section | A debate remembers Report > Disputes; Brief; a transcript round; Terms; How (details) and its item. A taxonomy tool remembers the perspective tab, the selected node and its open panel. This is the same path the bar already restores for Back, Forward and Reload. |
| The collection's variant | My or Community (already kept by `lastVariant.ts`; fold it into this one store). |
| The main pane's scroll position | Restored once the content has loaded; clamped to the content height; skipped (top of page) if the place was left less than 2 seconds after it opened, so a quick pass does not trap the reader mid-page. |

Not included: open dialogs, popovers and pinned term cards, text selection, the Find box, unsent composer text (the tool's own draft handling is unchanged), expanded or collapsed rows, and the Advanced toggle (global).

A running job (a debate generating, an op-ed being written) is part of its tool's last state: clicking the tool returns to the running instance, as the running dot already promises. Double-clicking leaves the job running and the dot stays on the rail item.

## 4. Click rules (all three surfaces use one function: `activateTool(tool, 'last' | 'collection')`)

| Gesture | Tool not active | Tool active, on an instance | Tool active, on its collection |
|---|---|---|---|
| Click, Enter or Space | Go to the tool's last state (its collection when it has none) | Nothing (you are there) | Nothing |
| **Double-click** (mouse, trackpad) | Go to the tool's collection | Go to the collection | Nothing |
| **Shift+Enter or Shift+Space** (a focused tool) | Go to the collection | Go to the collection | Nothing |
| **Context menu** (right-click, the Menu key, Shift+F10) | Menu with one item: **Go to {Tool} list** | same | the item is disabled |
| **Tap on the already active tool**, when the pointer is coarse (touch) | n/a | Go to the collection | Nothing |

Notes:

- A double-click is "go to the last state" followed at once by "go to the collection". It must count as **one** navigation: Back after it returns to where the user was before the click, not to the transitional instance. Navigate immediately on the first click (no waiting for a second click, so single clicks stay instant) and let the double-click replace the history entry the first click made.
- The keyboard needs no timing: Shift+Enter is the explicit form of the double-click. Pressing Enter twice quickly is also a double-activation and does the same, for people who try it, but it is not the documented path.
- A tool with nothing remembered and a tool at its collection behave the same under every gesture: they stay put and give no feedback.

## 5. The three surfaces behave the same

| Surface | Click | The way to the collection |
|---|---|---|
| Rail (desktop and tablet) | Rules of section 4 | Double-click, Shift+Enter, context menu; coarse pointer: tap the active tool |
| Bottom nav (phone) | Tap an inactive tool: last state | Tap the **active** tool: its collection (the touch equivalent) |
| More menu (hamburger) | Tap a tool row: last state, the menu closes | A small **List** button at the right end of each tool row (44 px high, `aria-label="{Tool} list"`): the collection, the menu closes |

In the More menu, a tool that has a remembered instance shows its title as a muted second line under the tool name (one line, ellipsis), so the reader sees what a tap returns to. A tool without one shows no second line and no List button.

The tool's own **breadcrumb crumb** (section 8) is the fourth way, and the only one that needs no gesture knowledge.

## 6. Telling people

- **Tooltip** (`title`) on a rail item that has a remembered instance and is not active: `{Tool}: back to {instance title}. Double-click for the list.` On the active tool when on an instance: `{Tool}. Double-click for the list.` Otherwise the plain tool name. Titles truncated at 60 characters with an ellipsis.
- **Screen readers:** the item keeps its name (the tool name). An `aria-describedby` text, visually hidden, says `Returns to {instance title}. Press Shift+Enter for the list.` (not active, instance remembered) or `Press Shift+Enter for the list.` (active, on an instance). With nothing remembered, no description. `aria-keyshortcuts="Shift+Enter"` on those items. Double-click is never the only path, so it is not announced as one.
- **After a jump** the existing hidden live region says `{label}` for a return to an instance and `{Tool} list` for the collection (see Announcements in `navigation-location-bar.md`). Focus stays on the control that was used.
- Add the two gestures to the Help > keyboard shortcuts list: `Shift+Enter on a tool: its list`, and mention the double-click in the first-open hint only if that hint already has room (do not add a new hint).

## 7. Persistence

- **Per window, per session.** The remembered states live in `sessionStorage` (web build) and in the window's memory (desktop). They survive switching tools, Reload and the web build's browser Back and Forward. They do **not** survive closing the window or restarting the app: the app opens at its normal start place.
- A **new window** (⧉ or Open in new window) starts with empty memory, except for the instance it was opened on, which is the state of its own tool.
- **Cleared** on sign-out, on switching the signed-in user, and on switching the data root.
- Not shared between windows and not written to data files or the server.
- **Stale state.** If the remembered instance no longer exists or the viewer may no longer see it (deleted, unshared, signed out of a community item), the click lands on the collection and the app shows one line through the existing notice (`navNotice`): `That {debate} is no longer available. Showing your list.` The stale memory is dropped. If the state's view is gone (an older place from before a rename), land on the instance's default view.
- A remembered place that is still loading shows the existing loading state; it never shows a blank page.

## 8. The tool crumb and the bar

- The **tool crumb** (the first crumb, the tool name with its icon) on an instance is a button that goes to the collection, as an ancestor crumb does today (`navigation-location-bar.md`, Clickable breadcrumb). It is a single click. The same rule on the phone's up button.
- At the collection the tool crumb has no action and is plain text (current crumb, t/1852).
- **Recent menu: removed.** Delete the ▾ button, its menu, its keyboard handling, the "Recent" entry of the running work text, the Recent rows of the acceptance list, and the `Recent locations` aria text. In `navigation-location-bar.md` move the "▾ Recent locations menu" section to Retired controls, and take ▾ out of the Contents table. The `NavHistory` labels (shadow array) stay: Back and Forward tooltips still use them. `go(delta)` can stay unused or be removed by the builder's call.
- **Back and Forward** stay as they are. Back and Forward walk the history stack; the remembered state is separate and is never changed by Back or Forward except that arriving at a place makes it that tool's last state (Section 2).
- If D-134 removes the arrows, the bar starts with the breadcrumb at the left edge and keeps no empty space; Alt+Left and Alt+Right and the browser's own Back keep working on web. Do not build this until D-134 says so.

## 9. Examples

1. The user reads Debate > "Pause on frontier AI" > Report > Disputes, clicks Chat, then clicks Debate: the same debate opens on Report > Disputes at the same scroll position.
2. From Chat, they double-click Debate: the Debate list opens (My, or Community if that was its last variant). Back returns to Chat.
3. In Debate on an open debate, they press Shift+Enter on the focused Debate item: the list opens.
4. On the phone, in an open debate, they tap Debate in the bottom nav: the Debate list opens. Tapping Chat then Debate again returns them to the **list** (it is now Debate's last state).
5. They delete the debate in another window, then click Debate: the list opens with the "no longer available" line.

## 10. Acceptance

1. A click on each tool returns to its last place, including view, section and scroll, for Debate, Chat, Op-Ed Studies, Inquiry and Taxonomy; Rosetta Stone goes home.
2. Double-click, Shift+Enter, the context menu item and a coarse-pointer tap on the active tool go to the collection, and a double-click is one history entry.
3. Rail, bottom nav and More menu apply the same rules, with the List button in the More menu.
4. The remembered state survives Reload and tool switching, not a window close; a new window is empty; it is cleared on sign-out.
5. A deleted or no-longer-visible instance falls back to the list with the notice.
6. The ▾ Recent control, menu and its tests and text are gone; Back and Forward are unchanged.
7. Tooltips, descriptions, `aria-keyshortcuts` and the live region text are as in section 6.
8. Captures (packed, light and dark, 1280 and 390): the rail with a remembered instance (tooltip), the context menu, the More menu with an instance line and List buttons, the bottom nav, the bar without ▾, and the stale-instance notice. Design stamps on those.

## 11. Open points for the TL

- **D-134 (Back and Forward):** unaffected; the spec keeps them.
- A **per-tool remembered state across restarts** (not recommended: it reopens old work unasked and can hold community items the user has since lost access to). Raise it only if the PI asks.
