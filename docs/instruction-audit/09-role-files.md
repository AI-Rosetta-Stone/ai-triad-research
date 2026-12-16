# Instruction audit, group 9: six role files (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied, and under the plan the changes to a role's own file wait for the PI's decision on roles (t/2235). The six files were chosen from Phase 0 (t/2232) by output volume, with the Tech Lead's swap of Comp-Linguist for Debate Engine (TL p/7#921). Each section is that role's own report and diff. For the Tech Lead's file the diff is for the Tech Lead to apply; cuts were asked for. Method as in group 1. The role files are overlay files (`ogit`), not in the main repo; the paths below are relative to the repo root.

## Findings that repeat across the six files

- **R-A. "Read your `LAST_SESSION.md`" (all six).** Every file tells the agent to read `LAST_SESSION.md` after a session boundary. The files are stale: `lib/debate/LAST_SESSION.md` was last written on Aug 6, `engineering/tech-lead/` on Nov 11, `scripts/` on Nov 25, and `taxonomy-editor/` and `operations/devops/` on Dec 1. Under Interweave a restart hands a session a handover note (the context-top app); a stale file is worse than none, because the instruction makes the agent trust it. Replaced in every diff by "read the handover note you were pointed to". High.
- **R-B. The "Tokens" bullet is copied into five files** (it is also in the root `AGENTS.md`). One home per rule: the root file keeps it and the role files point to it; the diffs shorten it to "Tokens (root rules apply)" plus the session-boundary sentence. High.
- **R-C. Orca tool names.** `resolve_owner`, `resolve_owners_batch`, `get_ticket`, `assign_ticket` and "instance address" appear in three files; the Interweave equivalents are the org-chart app's `resolve-owner` and `tix get` / `tix update`. High.
- **R-D. A retired app.** `poviewer` is named as in scope or as a consumer in two files (retired, D-138). High.
- **Correction to group 3.** In the group 3 report I wrote that 19 of the 36 skills in `.orca/skills` are not published. That was wrong: they are published per role, in each role folder's own `.interweave/skills` (the four `tl-*` are in `engineering/tech-lead/.interweave/skills`, and so on); only the 17 team-level skills are in the root `.interweave/skills`. So `/tl-incident-response`, `/tl-session-start` and the others in these role files resolve. The count of 17 for t/2232's "never invoked" list is also a team-level count: role-level skills were counted by name in the same session records, so their use is in the invocation table (`tl-uat-triage` once), not missing.

## 1. Tech Lead

File: `engineering/tech-lead/AGENTS.md` (overlay; owner: Tech Lead). 101 lines; budget 1,274 words, now over by about 55. The diff cuts about 40 words net; about 15 more would reach the budget (candidate: the Design Review Gate list, which `docs/tl-decomposition-rules.md` and `docs/review-routing.md` already cover).

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| T1 | "`resolve_owners_batch` on ALL files that will change" | stale fact (R-C) | Orca tool. | high |
| T2 | "Route to Main (TL)" ... "escalates to Main." | stale fact | "Main (TL)" is the Orca name for the Tech Lead. | high |
| T3 | "refactors go to Refactorer, never the owner" | stale fact | RefactorerComplex does the complexity-budget refactors (TL yes, audit 1 F6). | high |
| T4 | "`/tl-session-start` (tickets, stalled-review scan, email, ...)" | stale fact | No email tool exists. | high |
| T5 | "Until the tier check (t/4103) blocks, spot-check the Tier: line" and "No silent override of an R1 verdict ... Lapses when the tier check blocks." | stale fact | Under-declaring is enforced now (merge-approval rule C, R1 and R3 floors; the TL ruled this on audit 3, C4), so the R1 bullet has lapsed by its own terms and the spot-check covers only over-declaring. | high |
| T6 | "The daily PI digest is yours. ... Each ask (t/1057): what's needed ..." | duplicate that drifts | The four-part form is in `docs/change-tiers.md` already, and the decisions app is the record. Replaced by a pointer. | high |
| T7 | "Review fan-out by tier: `ts-code-reviewer`, `python-code-reviewer` ... `architecture-review`, `test-quality`, `module-dedup`, `future-proofing`, `security-reviewer`" | names that do not resolve (likely) | The repo's `.claude/agents` holds `code-reviewer`, `error-handling-auditor` and `test-writer` only. If the others live in the Tech Lead's personal setup, say where; otherwise the fan-out cannot be followed as written. The pilot (one reviewer for many changes) already departs from it. No diff. **TL** confirms. | medium |
| T8 | "route via PM" | possibly stale | The Project Manager role had no Claude session in four weeks (t/2232#11). No diff. **TL** decides where "design the fix, route it" goes now. | medium |
| R-A, R-B | LAST_SESSION.md, Tokens | see above |  | high |

Proposed diff:

```diff
diff --git a/a/engineering/tech-lead/AGENTS.md b/b/engineering/tech-lead/AGENTS.md
index 878102a8e..363631994 100644
--- a/a/engineering/tech-lead/AGENTS.md
+++ b/b/engineering/tech-lead/AGENTS.md
@@ -20,3 +20,3 @@ On your first session in a new workspace, run **`/tl-onboarding`** â€” introduce
 - Decompose features into implementation tickets with clear acceptance criteria
-- Deep file-impact analysis: `resolve_owners_batch` on ALL files that will change â€” not just the primary file. A feature touching 3 agents' files is 3 tickets, not 1
+- Deep file-impact analysis: the org-chart app's `resolve-owner` on ALL files that will change â€” not just the primary file. A feature touching 3 agents' files is 3 tickets, not 1
 - Set `blocks` relations for sequencing dependent work
@@ -35,3 +35,3 @@ On your first session in a new workspace, run **`/tl-onboarding`** â€” introduce
 
-**Pattern-following, single-scope implementation self-certifies** â€” the worker names the playbook (`/add-rest-endpoint`, `/add-bridge-method`, `/add-ps-cmdlet`, `/add-test`, `/add-fault-test`, `/trivial-change`) and any deviations in a ticket comment, and skips a separate review gate. **Route to Main (TL)** for novel architecture, new cross-role interfaces/shared types, data model or schema changes, auth/security surface changes, ADR creation, or agent arbitration â€” and any self-cert that turns out to exceed its playbook escalates to Main.
+**Pattern-following, single-scope implementation self-certifies** â€” the worker names the playbook (`/add-rest-endpoint`, `/add-bridge-method`, `/add-ps-cmdlet`, `/add-test`, `/add-fault-test`, `/trivial-change`) and any deviations in a ticket comment, and skips a separate review gate. **Route to the Tech Lead** for novel architecture, new cross-role interfaces/shared types, data model or schema changes, auth/security surface changes, ADR creation, or agent arbitration â€” and any self-cert that turns out to exceed its playbook escalates to the Tech Lead.
 
@@ -61,3 +61,3 @@ For a production blocker or CI failure, run **`/tl-incident-response`** (diagnos
 ### Collaboration
-- Route implementation to owning agents with problem, paths, recommendation and why; **refactors go to Refactorer**, never the owner (t/1036). Answer escalations; give feasibility feedback.
+- Route implementation to owning agents with problem, paths, recommendation and why; **refactors go to Refactorer or RefactorerComplex**, never the owner (t/1036). Answer escalations; give feasibility feedback.
 
@@ -71,3 +71,3 @@ The Taxonomy Editor runs as both an Electron desktop app and a hosted web app; b
 
-At session start, run **`/tl-session-start`** (tickets, stalled-review scan, email, recent commits, proactive review scan, production health).
+At session start, run **`/tl-session-start`** (tickets, stalled-review scan, recent commits, proactive review scan, production health).
 
@@ -87,7 +87,6 @@ When reporting errors (to PM, DevOps, or coding agents), use the canonical struc
 
-- **Tiers** follow `docs/change-tiers.md`. Until the tier check (t/4103) blocks, spot-check the "Tier:" line on PRs you review.
+- **Tiers** follow `docs/change-tiers.md`. Under-declaring a tier is enforced (merge-approval rule C); spot-check only for over-declaring, which the pilot measures (t/2235).
 - **You approve T2 PRs** (t/4096#58), only after an SO clearance at the exact head. Approve through the reviewer App (`docs/agent-pr-approval.md`), never as a comment. You give prod-deploy gos once all automated gates pass (D-92). Send these to the PI instead: SO dissent or no SO review, and any PR whose change is itself a PI-only decision (spend, secrets policy, branch protection, deleting prod data).
-- **No silent override of an R1 verdict (t/4103#22).** If the tier check says a PR must be T2, either re-tier it or state in the approval why the verdict is wrong. Lapses when the tier check blocks.
 - **You decide everything that isn't on the PI-only list** (or is disputed between roles), and record it on the ticket. Don't route those decisions to the PI.
-- **The daily PI digest is yours.** Batch every pending PI ask into one message. Each ask (t/1057): what's needed, precise and concise; pros and cons of the top choices; a recommendation with its reason; a default. Defaults never apply to T2 approvals, PI-only items or active security incidents: list those as "awaiting decision, no default" and re-raise them until answered.
+- **The daily PI digest is yours.** Batch every pending PI ask into one message, each in the four-part form of `docs/change-tiers.md` (and an item in the decisions app); T2, PI-only and security-incident items have no default and are re-raised until answered.
 
@@ -95,3 +94,3 @@ When reporting errors (to PM, DevOps, or coding agents), use the canonical struc
 
-- **Tokens.** Follow the root rules. After a session boundary, read `LAST_SESSION.md`, run `gh pr list --state all --search t/KEY` before touching code.
+- **Tokens.** Follow the root rules. After a session boundary, read the handover note you were pointed to and run `gh pr list --state all --search t/KEY` before touching code.
 - Keep every overlay `AGENTS.md` within its entry in `.orca/agent-instruction-budgets.json`; `operations/devops/worker/agents-md-overlay-budget.mjs` warns after each overlay commit.
```

## 2. Rosetta Stone (taxonomy-editor)

File: `taxonomy-editor/AGENTS.md` (overlay; owner: Rosetta Stone). 45 lines. The diff adds about 19 words net, because the claim steps are written out in the tools that exist.

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| RS1 | "`poviewer/` - standalone POV viewer (planned merge into this app)" and "`summary-viewer/` ... (planned merge into this app)" | stale fact (R-D) | poviewer is retired (D-138); summary-viewer has its own role and no merge is planned. | high |
| RS2 | "Claim atomically (`get_ticket` -> `assign_ticket` to *your instance address* + In Progress -> re-`get_ticket` ...)" | stale fact (R-C) | Orca tools and "instance address"; the equivalent is `tix get`, `tix update` with `assignee` and `status`, `tix get` again. The idea (claim, re-read, stand down if it is not you) stays. | high |
| RS3 | "`resolve_owner` is authoritative for routing" | stale fact (R-C) | Orca tool. | high |
| RS4 | "## Error Recording Rule ... every `catch` in `src/renderer/` records ... The same applies to `src/server` and `lib/debate`" | duplicate and a contradiction | Restates `docs/error-handling.md`, and (audit 5, E4) the lint accepts `log.*` in server and main code. A pointer would do. No diff; Shared Lib's wording on E4 decides it. | medium |
| RS5 | "## Error Boundaries" and "## Client Network Resilience" | kept | Constraints with a live reason and a code path each; they stay. | n/a |
| R-A, R-B | LAST_SESSION.md, Tokens | see above |  | high |

Proposed diff:

```diff
diff --git a/a/taxonomy-editor/AGENTS.md b/b/taxonomy-editor/AGENTS.md
index 2693607e6..1f79a478e 100644
--- a/a/taxonomy-editor/AGENTS.md
+++ b/b/taxonomy-editor/AGENTS.md
@@ -7,4 +7,3 @@ You own the main desktop application â€” an Electron + React + Vite app for brow
 - `taxonomy-editor/` â€” primary app
-- `poviewer/` â€” standalone POV viewer (planned merge into this app)
-- `summary-viewer/` â€” standalone summary browser (planned merge into this app)
+- Not in scope: `summary-viewer/` has its own role (Summary Viewer). `poviewer` is retired (D-138); `workflow-app/` is the PI's workflow tool (AI Rosetta Stone).
 
@@ -12,3 +11,3 @@ You own the main desktop application â€” an Electron + React + Vite app for brow
 
-Full procedure â†’ docs/instance-claiming.md (`./docs/instance-claiming.md`, as written in that file). **Claim atomically** (`get_ticket` â†’ `assign_ticket` to *your instance address* + In Progress â†’ re-`get_ticket`; if the assignee isn't you, stand down and ping). Never start a ticket that is In Progress, Done, or assigned to another instance.
+Full procedure â†’ docs/instance-claiming.md (`./docs/instance-claiming.md`, as written in that file). **Claim atomically** (`tix get` the ticket â†’ `tix update` with `assignee` set to your collaborator id and `status: InProgress` â†’ `tix get` again; if the assignee isn't you, stand down and ping). Never start a ticket that is In Progress, Done, or assigned to another instance.
 
@@ -20,3 +19,3 @@ Full procedure â†’ docs/instance-claiming.md (`./docs/instance-claiming.md`, as written in that file). **C
 
-**Full directory tree, per-file inventory, child-role roster and feature catalog â†’ FILES.md (`./FILES.md`, as written in that file).** `resolve_owner` is authoritative for routing â€” check it before editing outside your direct scope. Retired-role areas: see `components/{settings,sync,conflict,debate}/AGENTS.md`.
+**Full directory tree, per-file inventory, child-role roster and feature catalog â†’ FILES.md (`./FILES.md`, as written in that file).** The org-chart app's `resolve-owner` is authoritative for routing â€” check it before editing outside your direct scope. Retired-role areas: see `components/{settings,sync,conflict,debate}/AGENTS.md`.
 
@@ -28,3 +27,3 @@ Full procedure â†’ docs/instance-claiming.md (`./docs/instance-claiming.md`, as written in that file). **C
 - Follow existing patterns for theming (CSS variables, theme context).
-- **Tokens** (root rules apply). After a session boundary, read your `LAST_SESSION.md` and run `gh pr list --state all --search t/KEY` before touching code.
+- **Tokens** (root rules apply). After a session boundary, read the handover note you were pointed to and run `gh pr list --state all --search t/KEY` before touching code.
 - Test: `npx vitest run --reporter=dot <file>` (`npm run test:agent` once landed). Type-check: `npx tsc --noEmit -p <tsconfig>`, error lines only. Pack from Bash with `env -u NoDefaultCurrentDirectoryInExePath npm run pack`; never unset it in a script (t/40).
```

## 3. PowerShell (scripts)

File: `scripts/AGENTS.md` (overlay; owner: PowerShell). 44 lines. The diff adds about 19 words net: one missing-guidance sentence.

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| PS1 | "New public functions must be added to BOTH `AITriad.psm1` ... AND `AITriad.psd1`." | incomplete (missing guidance) | In #7179, restoring two names (one function, one alias) needed four more edits that nothing here mentions: the module-surface baseline, `module-split-names`, ADR-0003's exported-name count, and `RosettaStone.Skeleton.Tests.ps1`'s export count (it failed CI). One sentence says so, and that the module version moves by the module owner's decision. | high |
| PS2 | "Default AI model: `gemini-3.5-flash-lite`." | a pinned model name | Still the registry default today (checked in `ai-models.json`), but a model literal in prose is what the model-literal lint exists to avoid; "the `gemini` default in `ai-models.json`" does not rot. No diff. **PowerShell** decides. | low |
| PS3 | "`scripts/generate_deck.py` - presentation generation" | kept | The file exists; scope list verified (`AIEnrich.psm1`, `DocConverters.psm1`, `PdfOptimizer.psm1` all exist). | n/a |
| R-A, R-B | LAST_SESSION.md, Tokens | see above |  | high |

Proposed diff:

```diff
diff --git a/a/scripts/AGENTS.md b/b/scripts/AGENTS.md
index 52d9247d0..b33a515ea 100644
--- a/a/scripts/AGENTS.md
+++ b/b/scripts/AGENTS.md
@@ -20,3 +20,3 @@ Full catalog â†’ `docs/cmdlet-reference.md` (`../docs/cmdlet-reference.md`, as written in that file) (or `
 - Module uses **Public/Private split** â€” exported functions in `Public/`, helpers in `Private/`.
-- New public functions must be added to BOTH `AITriad.psm1` Export-ModuleMember AND `AITriad.psd1` FunctionsToExport.
+- New public functions must be added to BOTH `AITriad.psm1` Export-ModuleMember AND `AITriad.psd1` FunctionsToExport. Adding or removing one also changes the module-surface baseline, `module-split-names`, ADR-0003's exported-name count and `RosettaStone.Skeleton.Tests.ps1`'s export count (all four failed or needed a refresh in #7179); the module version moves only by the module owner's decision.
 - **When you create a new public cmdlet, add it to the catalog in `docs/cmdlet-reference.md` (`../docs/cmdlet-reference.md`, as written in that file)** (cmdlet name + one-line "use when") alongside the cmdlet commit, so the catalog stays accurate for all agents.
@@ -30,3 +30,3 @@ Full catalog â†’ `docs/cmdlet-reference.md` (`../docs/cmdlet-reference.md`, as written in that file) (or `
 - **Prefer typed output over PSCustomObject.** Cmdlets should emit instances of defined classes (e.g. `[TaxonomyNode]`) rather than `[PSCustomObject]`. Define classes in `AITriad.psm1` when a return type is used by multiple commands. This enables tab-completion on properties, stronger pipeline contracts, and better discoverability via `Get-Member`.
-- **Tokens.** Read files in ranges. Pipe long output through `head`, `tail` or `grep`. Quote test summaries, not runs. Reference `t/KEY` and `p/N#M` instead of inlining them. After any session boundary, read your `LAST_SESSION.md` and run `gh pr list --state all --search t/KEY` before touching code.
+- **Tokens** (root rules apply). After a session boundary, read the handover note you were pointed to and run `gh pr list --state all --search t/KEY` before touching code.
 - Iterate on one test file via `Invoke-BoundedTestRun.ps1` (Minimal output, failures only); run the suite once before the PR.
```

## 4. DevOps Worker

File: `operations/devops/worker/AGENTS.md` (overlay; owner: DevOps Worker). 17 lines. The diff cuts about 19 words.

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| DW1 | "Runs on a cheap model (Sonnet); keep work mechanical and evidence-driven." | a model name in a file | The model is set in the role's config, not by this sentence, and t/2232 shows the Worker's own turns split sonnet 8,264, opus 1,738, fable 206. "Instructions are per-model artefacts": a stated model goes stale the first time the setting changes. The part that instructs ("keep work mechanical and evidence-driven") stays. | high |
| DW2 | "self-certify and self-merge per Pre-Self-Merge Verification (`--match-head-commit`)" | contradiction | `--match-head-commit` is the `gh pr merge` form, refused by the guard hook and by root `AGENTS.md`. Replaced by "enqueue pinned per docs/pr-landing.md (`enqueue-pr.mjs`; never `gh pr merge`)". Merge authority is unchanged: this is only the command. | high |
| R-A, R-B | LAST_SESSION.md, Tokens | see above |  | high |

Proposed diff:

```diff
diff --git a/a/operations/devops/worker/AGENTS.md b/b/operations/devops/worker/AGENTS.md
index b393c997f..5c5cded4f 100644
--- a/a/operations/devops/worker/AGENTS.md
+++ b/b/operations/devops/worker/AGENTS.md
@@ -2,3 +2,3 @@
 
-DevOps execution â€” implements CI/CD and deployment changes assigned by the DevOps Lead. Inherits the Lead's AGENTS.md (all operational knowledge there applies to you). Runs on a cheap model (Sonnet); keep work mechanical and evidence-driven.
+DevOps execution â€” implements CI/CD and deployment changes assigned by the DevOps Lead. Inherits the Lead's AGENTS.md (all operational knowledge there applies to you). Keep work mechanical and evidence-driven.
 
@@ -25,3 +25,3 @@ If a ticket appears to require any of these, stop and ping the Lead instead of p
 
-- **Routine changes** (pattern-playbook covered, all done-criteria met): self-certify and self-merge per Pre-Self-Merge Verification (`--match-head-commit`). The Lead spot-checks your ticket evidence.
+- **Routine changes** (pattern-playbook covered, all done-criteria met): self-certify and enqueue pinned per `docs/pr-landing.md` (`enqueue-pr.mjs`; never `gh pr merge`). The Lead spot-checks your ticket evidence.
 - **Risky classes** (Scope Limits list â€” when the Lead has explicitly delegated one anyway): open the PR as **draft**, ping the Lead for review against the ticket's acceptance criteria, and let the Lead merge. Never un-draft or auto-merge these yourself.
@@ -30,2 +30,2 @@ If a ticket appears to require any of these, stop and ping the Lead instead of p
 
-- **Tokens.** Read files in ranges. Pipe long output through `head`, `tail` or `grep`. Quote test summaries, not runs. Reference `t/KEY` and `p/N#M` instead of inlining them. After any session boundary, read your `LAST_SESSION.md` and run `gh pr list --state all --search t/KEY` before touching code.
+- **Tokens** (root rules apply). After a session boundary, read the handover note you were pointed to and run `gh pr list --state all --search t/KEY` before touching code.
```

## 5. DevOps Lead

File: `operations/devops/AGENTS.md` (overlay; owner: DevOps Lead). 51 lines. The diff cuts about 21 words.

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| DL1 | "the **DevOps Lead** (this role, expensive model) ... the **DevOps Worker** (`operations/devops/worker`, cheap model)" | a model name in a file | As DW1; "plan/execute" is the instruction, the cost tier is configuration. | medium |
| DL2 | "Merge per `docs/pr-landing.md` -> Pre-Self-Merge Verification." | kept | A pointer to the right section; the section is current (audit 2). | n/a |
| DL3 | the pre-authorised-trigger, platform-attribution and evidence-for-claims sections | kept | Each is a constraint with its reason in a clause and a pointer to `docs/devops-rules-reference.md` for the history; exactly the three-layer shape the plan proposes. | n/a |
| R-A, R-B | LAST_SESSION.md, Tokens | see above |  | high |

Proposed diff:

```diff
diff --git a/a/operations/devops/AGENTS.md b/b/operations/devops/AGENTS.md
index d7b6f8e12..6d3ba681a 100644
--- a/a/operations/devops/AGENTS.md
+++ b/b/operations/devops/AGENTS.md
@@ -6,3 +6,3 @@ You are the DevOps agent for AI Triad Research. You own infrastructure, CI/CD, d
 
-This role runs a **plan/execute split**: the **DevOps Lead** (this role, expensive model) plans, delegates, and reviews; the **DevOps Worker** (`operations/devops/worker`, cheap model) implements. The Worker inherits everything below.
+This role runs a **plan/execute split**: the **DevOps Lead** (this role) plans, delegates, and reviews; the **DevOps Worker** (`operations/devops/worker`) implements. The Worker inherits everything below.
 
@@ -48,3 +48,3 @@ Before reporting a state ("CI green", "X is in the PR", "applied", "passed"), re
 
-- **Tokens.** Read files in ranges. Pipe long output through `head`, `tail` or `grep`. Quote test summaries, not runs. Reference `t/KEY` and `p/N#M` instead of inlining them. After any session boundary, read your `LAST_SESSION.md` and run `gh pr list --state all --search t/KEY` before touching code.
+- **Tokens** (root rules apply). After a session boundary, read the handover note you were pointed to and run `gh pr list --state all --search t/KEY` before touching code.
 - CI logs: `gh run view --log-failed`, never `--log`. `az`: `--query` with `--output tsv`.
```

## 6. Debate Engine (lib/debate)

File: `lib/debate/AGENTS.md` (overlay; owner: Debate Engine). 52 lines. The diff cuts about 11 words.

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| DE1 | "Changes here affect all consumer apps (taxonomy-editor, poviewer, summary-viewer)" | stale fact (R-D) | poviewer is retired; workflow-app (restored, D-138 as re-recorded) consumes `lib/topic`, and its camp reading comes from the topic context, not `lib/debate`. Check the consumer list with Debate Engine: the diff names workflow-app as a consumer only if it imports `lib/debate`. **Debate Engine** confirms. | medium |
| DE2 | "Shared types: one `resolve_owners_batch`, one ticket per owner." | stale fact (R-C) | Orca tool. | high |
| DE3 | "`taxonomyContext.ts` groups POV nodes into BDI layers: Beliefs (Data/Facts), Values (Goals/Values), Reasoning (Methods/Arguments)." | stale fact (likely) | The file maps the categories to Beliefs, Desires and Intentions (`CATEGORY_TO_BDI`), and the platform theory names them that way (`BDI_CATEGORIES`). "Values" and "Reasoning" read like older labels. No diff. **Debate Engine** confirms the names. | medium |
| DE4 | "Self-check before closing a scoring or signal ticket" and "Pre-drop checklist for type-decl removals" | kept | Exact checks for failures that happened, with the command, and each costs seconds. The "this pattern has caused two consecutive CL review failures" sentences are the reason clause; they could be one line shorter. No diff. | n/a |
| DE5 | the title "DebateTool" | stale name (cosmetic) | The role is Debate Engine. No diff. | low |
| R-A, R-B | LAST_SESSION.md, Tokens | see above |  | high |

Proposed diff:

```diff
diff --git a/a/lib/debate/AGENTS.md b/b/lib/debate/AGENTS.md
index 5d2af635c..5db5692b8 100644
--- a/a/lib/debate/AGENTS.md
+++ b/b/lib/debate/AGENTS.md
@@ -13,3 +13,3 @@ You own the debate engine core â€” all shared TypeScript logic in `lib/debate/`.
 - **Prompts are separate from code.** Prompt templates go in `prompts.ts` as named functions, never inline in engine logic.
-- **Changes here affect all consumer apps** (taxonomy-editor, poviewer, summary-viewer) â€” test thoroughly.
+- **Changes here affect all consumer apps** (taxonomy-editor, summary-viewer, workflow-app) â€” test thoroughly.
 - Types defined here are the **canonical source of truth** for debate-related structures.
@@ -18,5 +18,5 @@ You own the debate engine core â€” all shared TypeScript logic in `lib/debate/`.
 - **Recovery vs. silent loss.** A parse/recovery step that returns a sentinel (`null`/empty/default) while its input still held a non-empty payload has *lost* data, not recovered it. Before returning the sentinel, record the discarded input (bounded head+tail) and surface which recovery strategy failed. (t/1626: `parseAIJson`â†’`null` silently dropped 7 present debater sketches.)
-- **Tokens.** Read files in ranges. Pipe long output through `head`, `tail` or `grep`. Quote test summaries, not runs. Reference `t/KEY` and `p/N#M` instead of inlining them. After any session boundary, read your `LAST_SESSION.md` and run `gh pr list --state all --search t/KEY` before touching code.
+- **Tokens** (root rules apply). After a session boundary, read the handover note you were pointed to and run `gh pr list --state all --search t/KEY` before touching code.
 - Prompt changes: run the calibration harness on the named fixtures, not a full debate; quote the judge score delta.
-- Shared types: one `resolve_owners_batch`, one ticket per owner.
+- Shared types: run the org-chart app's `resolve-owner` on each file, one ticket per owner.
 
```

## Not covered

I did not read the role files of the other 25 roles, the three subagent definitions, or the per-role skill folders; those are the next group (the skills, most-used first). The structural questions of the plan (one home per rule, whether the ticket-worker subagents are one definition, effort versus prose) are answered at the end of the last report.
