# Adding saved debates to the ideas' records, at publication

Saving a debate does not add it to the records of the ideas it used (update on save is off). The catch-up is a step of publishing ideas:
run `backfillDebateTested.ts` (t/3657; ruling on t/3559#43). First used for the 47 debates of ai-triad-data#232.

## When

At each publication of ideas, before the data PR is opened. Not between publications.

## 1. List the debates not yet in the records

Work in a clean checkout of data `main` (a scratch worktree, `operations/devops/New-ScratchDataWorktree.ps1`), never in the saved-debates folder's repository. Read only:

```
npx tsx lib/debate/backfillDebateTested.ts --list-unrecorded --data-root <clean checkout> --debates-from <saved debates>
```

It prints each debate's day, id, whether it finished (has a concluding turn), how many of its ideas lack an entry, and its title. The two
groups differ: a debate **in no idea's record** would become public; one **already in a record** is public and only gains entries.
Titles are for the decision below. They never go into a commit, PR or ticket.

## 2. Get the PI's yes

Publishing a debate's id and date is the PI's decision, every time. The Tech Lead adds one Decisions item naming the new debates by title
and date. D-304 and D-309 covered only the first 47.

## 3. Choose what goes in

Leave out unfinished debates and any the PI says no to. Copy the debates that go in to a new folder outside the data checkout and give
that folder to `--debates-from`. Freeze the list: each file's id and sha256, so the run can be repeated and checked. The app can rewrite
a saved debate at any time; the frozen hash records what was read.

## 4. Run

Dry run first (leave out `--write`) and post the counts on the ticket. Then:

```
npx tsx lib/debate/backfillDebateTested.ts --write --data-root <clean checkout> --debates-from <chosen folder>
```

It writes the three camp files and nothing else, never commits, and refuses a camp file with uncommitted edits. It also recalculates every
idea's tier, last-tested date and testing figures, so some ideas with no new entry can change.

## 5. Checks and reviews

Follow `/data-mutation`: a frozen record with the go (`data-mutations/<ticket>/`), and then, as for #232:

- Only `debate_tested` and `testing_figures` differ from data `main`; no entry is removed or changed.
- A second run leaves the files byte-identical.
- No debate title or text is in anything committed.
- `tests/Write-PovTaxonomyFile.Tests.ps1` passes on the written files.
- The tests that read real data (`*.aipack.test.ts` with `AI_TRIAD_AIPACK_RUN=1`, and Pester `ai-pack`) give the same result as on data `main`.
- Quality recounts from the committed files, Second Opinion reviews, and the Tech Lead approves the exact head.
