# Op-ed library: Submit to Community, and default order

Ticket: t/1741 (child of t/1182). Problem: the row button on Op-Eds > My op-eds is labelled `Share` and toasts `Share link copied`, but it submits the op-ed to the community (`POST /api/community/submit`). An admin's submission is auto-approved and never reaches the review page; nothing says so. The lists also open in store order, not newest first.

## 1. Label

`Submit to Community`, on the row button and the phone row menu. Debates and inquiries keep `Share to Community` (shipped; a follow-up ticket may unify the verb). No copy-link wording anywhere for this action.

## 2. Confirm dialog

Title `Submit to the community?`

- **Non-admin body:** `Your op-ed goes to the review queue. An admin approves it before it appears under Community.` Buttons: `Cancel` / `Submit`.
- **Admin body:** `As an admin, your op-ed is published to Community right away. It skips the review queue.` Buttons: `Cancel` / `Publish`.

Initial focus on Cancel; Esc cancels; focus returns to the row button. While the request runs the confirm button reads `Submitting…` and is disabled. Standard modal rules (focus trap, `role="dialog"`, labelled by the title). At 390 the dialog is full width with Cancel and the confirm button side by side (as built, accepted on #6489; stacking is not required).

## 3. Feedback

One toast, raised by the caller. The `Shared to community.` flash in OpEdTab is removed.

| Outcome | Toast |
|---|---|
| Non-admin, success | `Submitted for review` |
| Admin, success | `Published to the community` |
| Error | error toast with the server's reason; duplicate: `Already shared to the community.` |

## 4. Guest

The button keeps its label and gets `aria-disabled="true"` (focusable; not the `disabled` attribute), with `title="Sign in to submit"` as a mouse hint. A title is not readable by touch, so activating it raises an info toast: `Sign in to submit to the community.` In the phone menu the item stays, with a second line `Sign in to submit` and the same toast on tap.

## 5. Default order

When no column sort and no saved custom order is set, libraries list newest first:

- My op-eds: `created_at` desc. Community op-eds: `updated_at` desc.
- My chats: last activity desc. Debates and inquiries: `created_at` desc.

An explicit column sort or a saved custom order wins; clearing the sort returns to newest first. A newly created item appears at the top. Reference lists (Terms A-Z) stay alphabetical; they are not libraries.

## 6. Review evidence

Captures at 1280 and 390: the row and the phone menu; both confirm copies; the guest state; a list in default order. Design stamps on captures with Quality at the head.

## 7. As built (t/1745, t/1761, t/1764)

- Chats and Debates My-list rows use the same action, label, confirm (`chat` / `debate` for `op-ed`), toast and guest state (#6508). The in-page `Share to Community` buttons are unchanged.
- The row actions column is sized to the widest row's buttons (#6520). Below a pane width of about 1100 px (viewport minus the 64 px rail and padding) the three buttons (copy, Export, Submit to Community) are replaced by the row `...` menu with the same items; at 1180 the three buttons stay (#6524). The table never scrolls sideways.
