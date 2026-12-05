# git-cochange

General tool (t/1131, Cohesion P0-1). It turns git history into ticket-grouped co-change and a hunk-to-symbol table. It has no
AITriad imports: the ticket pattern, exclusions and symbol extractors are config. It calls no model and writes nothing but its output.

## What it computes

1. **Ticket grouping.** Non-merge commits are grouped by the ticket id found in the subject or body. `ticketRegex` is required (there is no
   default); `ticketId(match)` normalises a match (default: the lowercased match).
2. **Exclusions** (each excluded commit is reported with its reason, counts per reason are in the output):
   `multi_ticket` (names 2+ tickets), `too_many_files` (over `maxFiles`; default: no limit), `docs_only` (every file matches `isDocsFile`;
   default: nothing is docs), `refactorer` (the `isRefactorerCommit(commit)` predicate, default none; commit is `{ sha, author, email, subject, body, files }`).
   A commit naming no ticket is dropped as `no_ticket`: there is nothing to group it by.
3. **File co-change.** Per file pair: tickets touching both, tickets touching each, and the two ratios.
4. **Hunk to symbol.** `git show --unified=0` hunks map to function extents. Added and edited lines use the extents at the commit; pure
   deletions and deleted files use the extents at the parent. Lines outside any function map to `<top-level>`. Rows are
   `{ ticket, sha, file, symbol }`.
5. **Time split** (`windowDays` and `trainDays` are required; the spec uses 180 and 120, i.e. 120/60). The window is `windowDays` ending at `until` (default: the newest commit date, never the clock). The first
   `trainDays` fit the signals (`[start, split)`); the rest are held out (`[split, until]`). Nothing from the held-out side may be read
   until thresholds are frozen. `windowDays` and `trainDays` are configurable. A ticket with kept commits on both sides of the split
   (a straddler) is DROPPED from both sides, not assigned to one: it is listed in `straddlers` (ticket, first commit, commits per side) and its
   commits are excluded with reason `straddling_ticket`, so no ticket is both fitted and replayed. (`assignTickets` also records each ticket's
   first commit, but the first commit does not decide a side.) The default `until` is the newest author date across the log.

## Pre-squash history (t/1145)

A squash merge hides the PR's own commits: their ticket ids, author dates and per-ticket file sets (a multi-ticket train would be dropped whole by
`multi_ticket`). `pre-squash.mjs` replaces the squash commit by the PR's own commits, read from a local ref namespace:

- `squashCandidates(commits, prRegex)` (pure): commits whose subject yields a PR number (one capture group, e.g. `/\(#(\d+)\)\s*$/`).
- `selectByHeadRef(candidates, headRefs, headRefRegex)` (pure): keeps the PRs whose head branch matches (e.g. `/^train\//`); `headRefs` is prNumber -> branch for MERGED PRs.
  The caller supplies it (collect.mjs uses `gh pr list --state merged`). Both rules are config; the lib knows no repository.
- `fetchPrRefs(repo, { remote, refspec })` (the only network call): `git fetch origin '+refs/pull/*/head:refs/pr/*'`. Never called by the pure
  functions; failure is an ActionableError (collect.mjs downgrades it to a WARN and uses the refs already local). Refresh the refs by running it
  again; do not prune: `refs/pr/*` is shared by every worktree of the clone.
- `backfillPreSquash(repo, commits, prs, { namespace, since, until, warn })`: the PR's own commits are `git log refs/pr/N --not <squash>^`
  (the squash's first parent is the base on main), no merges. Dates are AUTHOR dates. Dedupe: a commit already in `commits` (same sha) or
  patch-identical (`git patch-id --stable`) to one already counted (main's own commits first, then PRs oldest number first) counts once. A PR whose ref
  is missing keeps its squash and logs a WARN naming the PR. Returns `{ commits, summary: { prs, replaced, recovered, duplicates, missingRef, warnings,
  replacedPrs, missingPrs } }`. Recovered commits carry `viaPr`. The exclusions then apply to each recovered commit through the same `filterCommits`.
- `analyze(repo, { history: { prs, namespace } })` applies it and returns `history` (the summary). collect.mjs: `--backfill` / `--fetch`,
  summary in `signals.json` under `history`; rules in `config/aitriad.json` `prHistory`.

## Extractors

`extractors` is `{ '.ext': (file, text) => [{ name, startLine, endLine }] }` (sync or async). They are injected so tests can stub them.
`extractors.mjs` ships the repo's: `defaultExtractors({ measure, toolsRoot })` wraps `operations/devops/refactorer/measure.mjs`
(the caller passes the module as `measure`: TS via its `parseTs` with `symbolsFromAst`, PowerShell via `measureFile`) and `pythonExtractor()` runs `python -I py-extents.py` (stdlib `ast`; `{ python }` names the interpreter, default `python`).

A file with no extractor, an extractor that throws, or content git cannot read is skipped with one line on stderr:
`WARN git-cochange: skipped <file> at <sha>: <reason>`. It is never skipped silently. Pass `warn` to capture them.

## Use

```js
import { analyze } from './index.mjs';
import { defaultExtractors } from './extractors.mjs';
import * as measure from '../../../refactorer/measure.mjs';
// Example config. Every repo-specific value is passed in; the tool has no defaults for them.
const result = await analyze(repoPath, {
  ticketRegex: /(?<![\w/])t\/(\d+)\b/gi, windowDays: 180, trainDays: 120, maxFiles: 20,
  isDocsFile: (p) => /\.(md|mdx|txt|rst)$/i.test(p) || /^docs\//i.test(p),
  extractors: defaultExtractors({ measure, toolsRoot: repoPath }),
  isRefactorerCommit: (c) => /Co-authored-by:\s*Refactorer/i.test(c.body),
});
// result: { windows, train: {...}, heldOut: {...} } each with commits, kept, excluded, excludedCommits, tickets, cochange, symbolChanges
```

CLI: `node cli.mjs --repo . [--until ISO] --window-days N --train-days N [--config cfg.mjs] [--out file.json]`; the config module's
default export is the same object. Output is sorted and byte-identical on rerun for the same repo state and config.

TS symbol names are stable identities: `Class.method`, `binding` (extent widened to the whole `const f = ...` statement), `outer.inner`, no line numbers, `#2` for a repeat name.
An unparsable file is a WARN naming the file and the commit and is skipped: a parser error, python's SyntaxError, or an ActionableError with `kind === 'parse'`
(`measurePs` sets it when the .ps1 does not parse). Any other ActionableError (python or pwsh missing, no module) is an environment fault and aborts the run.

Failures throw `ActionableError` (Goal / Problem / Location / Next Steps, `err.name === 'ActionableError'`); the CLI prints it and exits 1.

## Tests and cross-check

- `node --test operations/devops/cohesion/lib/git-cochange/git-cochange.test.mjs`. A scripted temporary git repo covers grouping,
  every exclusion, the split, hunk-to-symbol for TS and PowerShell (line-based stub extractors) and Python (the real helper; skipped
  loudly without python), WARNs, and determinism.
- `node crosscheck.mjs --ticket-regex RE [--since ISO]` (plus `--ticket-regex`, `--max-files`, `--docs-regex`) compares file-pair counts against an independent plain-text count of `git log --name-only`.
  code-maat (a JVM tool, no ticket grouping) is not installed here, so the independent count stands in for it. Exit 1 if the total or
  any of the top 200 pairs differs by more than 5%.
