# git-cochange

General tool (t/1131, Cohesion P0-1). It turns git history into ticket-grouped co-change and a hunk-to-symbol table. It has no
AITriad imports: the ticket pattern, exclusions and symbol extractors are config. It calls no model and writes nothing but its output.

## What it computes

1. **Ticket grouping.** Non-merge commits are grouped by ticket id found in the subject or body. Default pattern
   `(?<![\w/])t\/(\d+)\b` (case-insensitive), id = the lowercased match (`t/1131`). Override with `ticketRegex` and `ticketId`.
2. **Exclusions** (each excluded commit is reported with its reason, counts per reason are in the output):
   `multi_ticket` (names 2+ tickets), `too_many_files` (over `maxFiles`, default 20), `docs_only` (every file matches `isDocsFile`;
   default `.md .mdx .txt .rst` or under `docs/`), `refactorer` (the `isRefactorerCommit(commit)` predicate, default none).
   A commit naming no ticket is dropped as `no_ticket`: there is nothing to group it by.
3. **File co-change.** Per file pair: tickets touching both, tickets touching each, and the two ratios.
4. **Hunk to symbol.** `git show --unified=0` hunks map to function extents. Added and edited lines use the extents at the commit; pure
   deletions and deleted files use the extents at the parent. Lines outside any function map to `<top-level>`. Rows are
   `{ ticket, sha, file, symbol }`.
5. **Time split, 120/60.** The window is 180 days ending at `until` (default: the newest commit date, never the clock). The first
   120 days fit the signals (`[start, split)`); the last 60 are held out (`[split, until]`). Nothing from the held-out side may be read
   until thresholds are frozen. `windowDays` and `trainDays` are configurable. A ticket belongs to ONE side, chosen by its first kept
   commit; a ticket with kept commits on both sides is dropped from both and listed in `straddlers` (its commits are excluded with reason
   `straddling_ticket`), so no held-out ticket was seen while fitting. The default `until` is the newest author date across the log.

## Extractors

`extractors` is `{ '.ext': (file, text) => [{ name, startLine, endLine }] }` (sync or async). They are injected so tests can stub them.
`extractors.mjs` ships the repo's: `defaultExtractors({ measure, toolsRoot })` wraps `operations/devops/refactorer/measure.mjs`
(the caller passes the module as `measure`: TS via its `parseTs` with `symbolsFromAst`, PowerShell via `measureFile`) and `pythonExtractor()` runs `python -I py-extents.py` (stdlib `ast`).

A file with no extractor, an extractor that throws, or content git cannot read is skipped with one line on stderr:
`WARN git-cochange: skipped <file> at <sha>: <reason>`. It is never skipped silently. Pass `warn` to capture them.

## Use

```js
import { analyze } from './index.mjs';
import { defaultExtractors } from './extractors.mjs';
import * as measure from '../../../refactorer/measure.mjs';
const result = await analyze(repoPath, {
  extractors: defaultExtractors({ measure, toolsRoot: repoPath }),
  isRefactorerCommit: (c) => /^refactorer\b/i.test(c.author),
});
// result: { windows, train: {...}, heldOut: {...} } each with commits, kept, excluded, excludedCommits, tickets, cochange, symbolChanges
```

CLI: `node cli.mjs --repo . [--until ISO] [--window-days 180] [--train-days 120] [--config cfg.mjs] [--out file.json]`; the config module's
default export is the same object. Output is sorted and byte-identical on rerun for the same repo state and config.

TS symbol names are stable identities: `Class.method`, `binding` (extent widened to the whole `const f = ...` statement), `outer.inner`, no line numbers, `#2` for a repeat name.
An unparsable file is a WARN naming the file and the commit and is skipped: a parser error, python's SyntaxError, or an ActionableError with `kind === 'parse'`
(`measurePs` sets it when the .ps1 does not parse). Any other ActionableError (python or pwsh missing, no module) is an environment fault and aborts the run.

Failures throw `ActionableError` (Goal / Problem / Location / Next Steps, `err.name === 'ActionableError'`); the CLI prints it and exits 1.

## Tests and cross-check

- `node --test operations/devops/cohesion/lib/git-cochange/git-cochange.test.mjs`. A scripted temporary git repo covers grouping,
  every exclusion, the split, hunk-to-symbol for TS and PowerShell (line-based stub extractors) and Python (the real helper; skipped
  loudly without python), WARNs, and determinism.
- `node crosscheck.mjs [--since ISO]` compares file-pair counts against an independent plain-text count of `git log --name-only`.
  code-maat (a JVM tool, no ticket grouping) is not installed here, so the independent count stands in for it. Exit 1 if the total or
  any of the top 200 pairs differs by more than 5%.
