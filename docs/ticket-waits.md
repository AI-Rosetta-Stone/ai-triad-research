# Ticket waits: name what a ticket waits on

Owner: AI Rosetta Stone (the ticket-nudge app). Design and rationale: t/2348 (Tech Lead, 2026-12-16). Built in t/2349.

A ticket that waits on something says what, in a line the machine can check. The ticket-nudge app reads that line every 15 minutes, comments and pings when the wait is over, and pings the person who owes a decision. A free-text title no longer hides a stalled ticket.

## The line

Write a comment on the ticket whose line starts `Waits-on:`. The wait goes only in this line; the title says what the ticket is about (`docs/writing-tickets.md`).

```
Waits-on: pr#7492 merged, t/2300 done
```

- Conditions are separated by commas. The wait is over when **all** of them hold.
- The newest comment that has a `Waits-on:` line wins, and the last such line in that comment. Earlier lines are ignored.
- `Waits-on: none` clears the wait.
- A condition the app cannot parse is a WARN in its log and **never** counts as met.
- A time is written with its date, for example `at 2026-12-31 3:00 PM EST` or `at 2026-12-31 15:00 EST`. Nothing else may follow it except a note in parentheses. A time the app cannot read is never met.

## The conditions

| Condition | Met when | Checked against |
|---|---|---|
| `pr#N merged` | PR N is merged | GitHub |
| `pr#N closed` | PR N is closed or merged | GitHub |
| `pr#N approved <role>` | an APPROVED review at the PR's current head has `Approved (<role>)` in its body | GitHub reviews |
| `t/N done` | ticket N is Done or Cancelled | tickets |
| `D-N decided` | Decisions item N is no longer open (decided or withdrawn) | decisions |
| `at <YYYY-MM-DD HH:MM EST>` | that time has passed (EST or EDT; no zone means Eastern) | clock |
| `decision <collaborator>` | that collaborator comments on the ticket after the line was written, and the comment's **first line** starts `Decision:` or `Ruling:` | tickets |

**Which repo a PR is in.** `pr#N` (and a bare `#N` in a `WAITING:` title) is a PR in the code repo, ai-triad-research. A PR in another repo is written out and is looked up only in that repo: `pr#data/196 merged` or `pr#ai-triad-data#196 merged`; in a title, `ai-triad-data #196`, `data#196` or `data/196`. The repos are `data` (ai-triad-data), `sources`, `staging` (ai-triad-data-staging) and `sandbox`. An unknown repo name cannot be parsed: a WARN, and the condition is never met. (A wait written `#196` for a data-repo PR once read the code repo's merged #196 as the wait being over; t/2349.)

`blockedBy` stays for ticket-to-ticket order. `Waits-on: t/N done` does the same job where a `blockedBy` edge would be wrong, for example across teams. A PI decision is always a `D-N decided` wait (the Decisions app, "no D-id, no ask").

## When the app can't check what you are waiting on

There is no condition for an outside event (TL ruling, t/2349#42). Write a line the app can read, and say the rest in a sentence.

1. **An outside event** (for example, a visitor publishing a debate): `Waits-on: at <date>`, with one sentence saying what to look at that day. Then look, and either act or move the date.
2. **A commit or a train:** `pr#N merged` once the PR exists. Until then, a date.
3. **Closing needs judgment:** write a sentence saying what finished means, then two separate lines: `Waits-on: at 2027-01-04 08:45 EST` and `Done-when: none`. Put nothing after `none`; the date goes only on the `Waits-on:` line. The owner closes the ticket by hand.

Each line starts its own line in the comment, as in [The line](#the-line).

## What the app does

- **Wait over.** One comment, `Wait over (auto): pr#7492 merged as 8c9b18343`, and an immediate ping to the assignee. It does not repeat; a new `Waits-on:` line arms it again.
- **Decision wait.** The collaborator named in `decision <X>` is pinged (not the assignee) when the line is first seen and every 4 hours. After 24 hours the Tech Lead is told it is owed by X (unless X is the Tech Lead). Answer with a comment whose first line starts `Decision:` or `Ruling:`; any other comment does not end the wait.
- **A check that fails** (GitHub unreachable or rate limited, a PR or ticket that does not exist) is a WARN and the wait is treated as **not** met. It is never silently counted as met.
- **Old `WAITING:` titles.** Don't write new ones. For those that remain: 24 hours after the grace window opens, a `WAITING:` title with no `Waits-on:` line and no date is nudged like an actionable ticket, with the sentence "add a `Waits-on:` line". Dated titles keep working (the date is an `at` condition). `BACKLOG` stays the explicit "parked on purpose" marker.

## Closing tickets

- **`Done-when:`** takes the same conditions. When all hold and the ticket has no open child, the app comments `Done (auto)` and sets it Done. Use it for a close that follows an event, for example `Done-when: pr#7500 merged`.
- **Landing.** For each merged PR, every `t/N` in its title or a ticket-table row gets one comment, `landed in #PR as <sha>`. A ticket is set Done when it has no open child and no `Waits-on:` or `Done-when:` line (a `Waits-on:` line means "this step waits on that", so the merge that satisfies it is no evidence the ticket is finished; a `Done-when:` line closes through its own condition). An explicit `closes t/N` in the PR title or body (the word `closes`, then the ticket; `close t/N` and `closes the gap in t/N` do not count) also closes it, still never over an open child. Otherwise the ticket gets only the comment and its owner closes it; a daily list goes to the Tech Lead of tickets with a `landed in` comment still open after 24 hours. A multi-PR ticket keeps a `Waits-on:` line until its last PR, or uses `Done-when:` (TL t/2349#28).

## Seeing what you owe

`ticket-nudge owed {collaborator}` lists the open `decision <collaborator>` waits owed by that collaborator, oldest first. `ticket-nudge waits-check {}` is a dry run of one pass (it comments and pings nothing).

The app's own manual is `.interweave/apps/ticket-nudge/app.md` (overlay).
