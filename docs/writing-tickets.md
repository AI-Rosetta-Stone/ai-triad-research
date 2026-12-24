# Writing tickets

Owner: AI Rosetta Stone. Asked for by the Tech Lead (t/3157) after the person who runs the project said the tickets were very hard to understand. Write for someone who hasn't followed the work.

## The rule

1. **Title:** at most 90 characters. Say what will be different when the ticket is done, or what is broken, in words that reader would use. Leave out ticket and PR numbers, step and tier codes, file names, agent names and waiting notes. `BACKLOG:` stays as the one prefix for parked work, because the nudger reads it.
2. **Waiting goes in a `Waits-on:` line only** (`docs/ticket-waits.md`), never in the title.
3. **The first comment opens with `**In plain words:**`** and two or three sentences: what is wrong or wanted, who it affects, and when it is finished. Technical detail follows under its own heading.
4. **When a ticket closes,** the last comment says in one plain sentence what changed.

## Example

| | Title |
|---|---|
| Before | `3 A / A8 (PowerShell): the 28 prompt files that name a camp render from the topic, by command family; ...` |
| After | `AI instructions in the PowerShell tools use the open topic's camps` |

## The check

The ticket-nudge app looks every 15 minutes. It pings a ticket's author once when a new ticket breaks rule 1 or lacks the plain summary, or when a changed title breaks rule 1. It only advises: it never blocks or edits a ticket. It can't judge whether the words are plain, and it misses agent names that are also ordinary words (such as `Server` or `Security`). Run `ticket-nudge plain-check {}` to list the open tickets that still break the rule.
