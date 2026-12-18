# Instruction audit, group 13: the other 42 AGENTS.md files, by scan (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied. Group 9 read six role files in full. The overlay tracks 48 `AGENTS.md` files in all (role folders, component folders and the app folders under `.interweave/apps`). This group covers the other 42 with a mechanical scan plus a read of the worst hits, not a line-by-line read; it says so where that matters. The scan counted nine stale-term families in every file (the script was a throwaway: a list of regexes over `git --git-dir=.orca-git ls-files`; the terms are below, so it can be rerun). Role-file changes wait on the PI's roles decision (t/2235) and each owner applies their own.

## What the scan found

34 of the 48 files hit at least one term. The families, by number of files:

| Term family | Files | What it is |
|---|---|---|
| `LAST_SESSION` | 34 (all but `agent-devops`, `agent-powershell`, `deploy/azure`, `platform-architect`, `refactorer-complex`, `lib/flags`, `lib/storage`, `lib/shared-types` and the six app folders) | "after a session boundary, read your `LAST_SESSION.md`" |
| Orca tool names (`resolve_owner`, `get_ticket`, `assign_ticket`, `list_tickets`, ...) | 7 | `management/project-manager`, `taxonomy-editor`, `taxonomy-editor/src/server`, `engineering/design`, `engineering/tech-lead`, `lib`, `lib/debate`, the debate component folder |
| `poviewer` (retired, D-138) | 5 | `taxonomy-editor`, `engineering/design`, `lib`, `lib/debate`, `operations/diagnostics` |
| `electron-mcp` (rejected, t/644#3) | 2 | the debate component folder (9 mentions), `engineering/design` |
| `Main-TL` / "route to Main" | 2 | `engineering/tech-lead`, `taxonomy-editor/src/server/security` |
| feedback rules, `manage_skill` | 1 | `operations/sage` (3 mentions) |
| `In Review`, `Backlog`, `Todo` | 1 | `management/project-manager` (3) |

Not found by the scan: `Orca` as a word, email tools, `get_instance_status` in an AGENTS.md. (Skills carry those; groups 10 to 12.)

## Findings

| # | Files | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|---|
| F-1 | 34 files | "After a session boundary, read your `LAST_SESSION.md`" | an instruction to read an empty file | I compared the 34 `LAST_SESSION.md` files that exist: 26 are the same four-line template (`**Date:** —`, `**Working on:** — (t/KEY)`, `**Status:** —`, `**Next:** —`), all written 2026-11-06 in one pass; 8 have content (`operations/devops` 149 lines, 12-01; `refactorer` 71 lines, 12-08; `taxonomy-editor` 12-01; `scripts` and `operations/devops/worker` 11-25; `engineering/tech-lead` 11-11; `debate-diagnostics` 11-10; `lib/debate` 08-06), the newest eight days old. A restart now hands a session a handover note (the context-top app). Group 9 R-A said the same for six files; this is the other 28 (26 empty, 2 with content). Replace with "read the handover note you were pointed to", or drop the sentence and let the root file's token rule stand. | high |
| F-2 | the debate component folder `AGENTS.md` | "Use the `electron-mcp` tools (screenshot / drive the app)", "electron-mcp does **not** auto-create a new session for it, so you must attach explicitly", and a 30-line `connect_to_electron_cdp({ port: 9223 })` recipe | rejected tool (group 11 G1) | The recipe attaches to a running app over a debugging port, which is exactly what `/electron-capture` refuses to do. The popout recipe has no replacement yet; the cleaner route is a capture scenario for the popout (the harness README says how). Until then the paragraph describes a procedure no fresh session can run. | high |
| F-3 | `lib/flags/AGENTS.md` (359 lines, 1,363 words), `lib/storage/AGENTS.md` (407 lines, 1,463 words), `lib/shared-types/AGENTS.md` (255 lines, 984 words) | "**Owner:** agent-feature-flags (Phase 1.2)", "agent-Storage (Phase 1.3)", "agent-ownership (Phase 1.4)"; "Last Updated: 2026-11-08" | files for something that does not exist | The three folders hold an `AGENTS.md` and nothing else: no tracked code (`git ls-files lib/flags lib/storage lib/shared-types` is empty), and the "owners" are not roles in the org chart. That is about 3,800 words in the three largest AGENTS.md files in the repo, all dated one day, written for a plan ("Phase 1.x") and never matched by code. An agent that lands in `lib/` and reads them is told to maintain a module that is not there. Delete the three files, or move the content to `docs/` as a design note if the plan is live (the Platform Architect decides). | high |
| F-4 | `operations/sage/AGENTS.md` | "recommending a root AGENTS.md rule or feedback rule", "they may be able to create a feedback rule (hook)", "whether ... a feedback rule could catch it" | gone system (root AGENTS.md, TL ruling t/1098#3) | The replacement is a line in the relevant AGENTS.md or a Claude Code hook. Rewrite the three sentences to those two. | high |
| F-5 | `management/project-manager/AGENTS.md` | `get_ticket`, `assign_ticket` (4 hits), "Backlog", "In Review", "Todo" | Orca names; nonexistent statuses | The same findings as group 12 M-1, M-2; the file is 888 words for a role with no Claude session in four weeks (t/2232#11). Whether the role is kept is the PI's decision (t/2235). | high |
| F-6 | `taxonomy-editor/AGENTS.md`, `lib/AGENTS.md`, `lib/debate/AGENTS.md`, `engineering/design/AGENTS.md`, `operations/diagnostics/AGENTS.md` | `poviewer` named as in scope or as a consumer | retired app | Group 9 R-D found it in two files; the scan finds three more (`lib/AGENTS.md`, `engineering/design`, `operations/diagnostics`). | high |
| F-7 | `taxonomy-editor/src/server/security/AGENTS.md`, `engineering/tech-lead/AGENTS.md` | "Main-TL", "route to Main" | Orca name | The Tech Lead. | high |
| F-8 | the six `.interweave/apps/*/AGENTS.md` | (the app notes) | fine | 87 to 150 words each; they say how to work in the app and where the manual is. The `ticket-nudge` one needs two lines for t/2349 (the waits task, `waits.json`), which is mine. | |

## Proposed diffs

Mechanical and the same shape in every file (F-1, F-6, F-7); each owner applies their own after the roles decision. For F-1:

```diff
-- **Tokens** (root rules apply). After a session boundary, read your `LAST_SESSION.md` and run `gh pr list --state all --search t/KEY` before touching code.
+- **Tokens** (root rules apply). After a restart, read the handover note you were pointed to, and run `gh pr list --state all --search t/KEY` before touching code.
```

For F-3, the diff is the deletion of `lib/flags/AGENTS.md`, `lib/storage/AGENTS.md` and `lib/shared-types/AGENTS.md` (overlay files, so `ogit rm` and a push to the overlay), after the Platform Architect confirms there is no live plan behind them. For F-4:

```diff
--- a/operations/sage/AGENTS.md
-1. Ping the **Technical Lead** recommending a root AGENTS.md rule or feedback rule to prevent it systemically
+1. Ping the **Technical Lead** recommending a root AGENTS.md line or a hook to prevent it systemically
-2. Ping the **Diagnostics** agent so they know what to watch for — they may be able to create a feedback rule (hook) that catches the pattern at point-of-use
+2. Ping the **Diagnostics** agent so they know what to watch for
-3. Consider whether a Zod schema, TypeScript type constraint, PowerShell validation, or feedback rule could catch it automatically
+3. Consider whether a Zod schema, TypeScript type constraint, PowerShell validation, or a hook could catch it automatically
```

## What I did not do

I did not read the 42 files line by line; the scan finds named stale terms, not wrong facts. It cannot see a file that is wrong in its own words (a stale path, a retired procedure with no Orca name). The word budgets in `docs/agent-instruction-budgets.json` cover only two files, so none of these is gated. A fuller read would start with the largest of the remainder: `research/comp-linguist` (1,318 words), `management/project-manager`, `operations/sage`, `refactorer` and `agent-devops` (751 words; `agent-devops` and `agent-powershell` are folder names that look like retired role folders, not checked). The three structural questions at the end of the plan, and the apply step, are the last items of t/2234.

## Correction (2026-12-17, t/2234#82)

F-3 says the roles behind `lib/flags`, `lib/storage` and `lib/shared-types` are not in the org chart. They are (Flags, Storage, Shared Types). The three files were replaced by a 3-line dormant-role stub (overlay commit 1df5219) instead of deleted; archiving the roles is the PI's call (D-177 decided to keep them).
