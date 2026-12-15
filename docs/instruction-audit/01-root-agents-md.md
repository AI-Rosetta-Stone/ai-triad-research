# Instruction audit, group 1: the root `AGENTS.md` (t/2234, Phase 1)

Author: AI Rosetta Stone. Target models: every role loads this file, and Phase 0 (t/2232) shows roles run on Opus, Sonnet, Fable and Haiku, so it is audited for current models in general. Proposal only: nothing here is applied. The diff is at the end of this file (one hunk per finding; extract it and run `git apply` against `AGENTS.md` at origin/main; it was checked with `git apply --check`). Owner of the file: AI Rosetta Stone (`resolve-owner`); the Tech Lead and DevOps confirm the rows marked "owner".

Method: each line classified by the plan's table (context; constraint with a live reason; exact script; history told as a rule; stale fact or contradiction; rule code could enforce), plus missing guidance where Phase 0 shows a failure the file does not mention. Evidence from Phase 0 is cited by comment (t/2232#N). Safety rules and decision rights are never loosened here.

Size: 1,655 words, 75 lines. The patch removes 17 lines and adds 9; words go UP by about 80, because the missing-guidance additions (F3, F8, F9) outweigh the cuts. That is the honest result: the file has little to cut and some to add.

## Findings

| # | Where | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|---|
| F1 | Overlay, skills bullet | "`manage_skill` is an Orca tool that Interweave sessions don't have." | stale fact | Names a tool no session has; the next sentence is the whole rule. | high |
| F2 | Overlay, feedback bullet | "There is no feedback-rule system under Interweave (TL ruling t/1098#3; `create_feedback_rule` and `list_feedback_rules` were Orca tools)." | history as a rule | Retired tool names and a ruling id carry no instruction; the rule is "a standing instruction is a line in the relevant AGENTS.md". Kept: the hook route and "only an observed block proves a hook works". | high |
| F3 | Shared checkout, "stays on main" bullet | (missing) | missing guidance | t/2232#8: about nine in ten hook refusals across six roles are the shared-checkout git guards, and 18 lines are the guard refusing a `cd`/`-C` target that is a shell variable. The file states the rule but not how to satisfy the guard. Added: run file-changing git only from your worktree, `cd` in the same command, spell the path out, no variable. | high |
| F4 | Shared checkout, pathspec bullet | "Never `-a` or `add -A`." | rule code enforces | A hook already refuses `git add -A`, `.`, `-u` and `git commit -a` (t/1335, seen in refusals). Say that the check exists. | high |
| F5 | Shared checkout, push bullet | "On the shared checkout, push immediately after committing. If the push is rejected, land it from a worktree." | contradiction | `main` takes changes only through a PR (branch protection refuses a direct push; skill `land-from-worktree`), and the strict worktree mode forbids the work. A commit on the shared checkout cannot be pushed. Proposed: "Do not commit on the shared checkout". **Owner: Tech Lead and DevOps confirm** the shared checkout never legitimately commits (the ff-drain, if it commits, would be the exception). | medium |
| F6 | Working rules, refactoring bullet | "Refactorer (`c6d57a8d`...) does every behaviour-preserving refactor" | stale fact | RefactorerComplex (`74fecdc3`) does the complexity-budget refactors (t/2198, the weekly intake's t/2199 to t/2201). **Owner: Tech Lead confirms** the split. | medium |
| F7 | Working rules, tokens bullet | "prefer pings to email" | stale fact (unconfirmed) | Interweave has chat, tickets and files and no email tool. Flagged, no diff: the author may mean something else. **Owner: Tech Lead.** | low |
| F8 | Landing, enqueue bullet | "Enqueue only pinned, with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N>`. ... never fall back to the raw ... mutation" | missing guidance and an ambiguity | Every real enqueue needs `--by=<id>`, a gate-file PR needs `--gate-change-review=<id>`, and it must run from a checkout of current `origin/main` ("running copy" refusal). "Never fall back" read as if the script has no fallback; it retries through its own guarded arm (TL p/7#866), and what is forbidden is an AGENT running that arm or `gh pr merge`. Proposed wording states both. | high |
| F9 | Landing, queued-PR bullet | "Never push to a queued PR." | missing guidance | An armed (`armed_waiting`) PR has the same risk, and the pre-push hook says to disarm first; `disarm-pr.mjs` is not named in the file. | high |
| F10 | Landing, UI bullet | "User-facing UI changes need `Approved (Design):`" | incomplete | `Design-exempt (Design): <reason>` also passes the gate (used on #7179). | high |
| F11 | Tail: two heading stubs | "Moved unchanged to docs/change-tiers.md; see 'Situational Rules' above. This heading stays so that existing links to it still resolve." and the Incident Response stub | history as a rule | Two sections of pure redirect text in an always-loaded file. A grep of `docs/` finds no link to either heading (`docs/change-tiers.md` names the heading in prose only). The bullets already point at both documents. Proposed: delete both. | medium |

## Kept as written (checked, no change)

- Project, Taxonomy and the data-layout notes: context only the author knows.
- Orca overlay: the `ogit` rules, never committing nested AGENTS.md, the secrets and scratch-dir rules (each has its live reason in a clause).
- One reusable worktree, the `ff` script, the shell-quoting rule, claim-before-implement, local times, `my-prs.mjs`, heavy-run lock: constraints with reasons or exact scripts.
- Decision rights, the PI-ask format and "No D-id, no ask": long but each clause is a live constraint; no incident story in them beyond ids.
- Duplicate worktree text (the "one reusable worktree" bullet and the "After your PR merges" bullet repeat each other). The audit guide says duplicated text that agrees with itself may stay; I did not merge them (low value).

## Not done, for the other groups

The eight rule documents, six role files, skills, and the rest are separate reports. Open observations that belong there: `docs/pr-landing.md` still described the enqueue script as having no guarded retry in places (fixed in #7333); the hook wrapper repeats about 700 characters in every refusal (t/2232#6), a hook-text change owned by me, proposed in the next report.

## Rollout

Owner applies F1 to F4, F8 to F11 (mine). F5, F6, F7 need the named owner's yes first. Test each in the pilot (Phase 2): F3 and F8 are the ones whose effect can be measured, as the share of shared-checkout and enqueue refusals per session.

## Proposed diff

```diff
diff --git a/AGENTS.md b/AGENTS.md
index 9b3071278..9ec7970a0 100644
--- a/AGENTS.md
+++ b/AGENTS.md
@@ -20,4 +20,4 @@ Orca config lives in the overlay repo `.orca-git/`, so it stays private while th
 - **New role or instance:** `ogit add -f <role>/AGENTS.md`, then run `sh .githooks/agent-file-owner.sh --audit` before your next commit. Never `--no-verify`. Never ogit-add a `.worktrees/<name>/AGENTS.md`.
-- **Skills change by editing the source** (t/1098): `manage_skill` is an Orca tool that Interweave sessions don't have. Edit `.orca/skills/<name>/SKILL.md`, commit it to the overlay with `ogit add -f` and a pathspec, then run `node .interweave/tools/sync-skills.mjs` (`--check` lists drift).
-- **There is no feedback-rule system under Interweave** (TL ruling t/1098#3; `create_feedback_rule` and `list_feedback_rules` were Orca tools). A standing instruction is a line in the relevant `AGENTS.md`. A rule that must be enforced mechanically is a Claude Code hook (the claude app's `settings-set`, written by the PI or AI Rosetta Stone) or a script under `.githooks/`. Only an observed block or injection proves a hook works. Ref §1.
+- **Skills change by editing the source** (t/1098): edit `.orca/skills/<name>/SKILL.md`, commit it to the overlay with `ogit add -f` and a pathspec, then run `node .interweave/tools/sync-skills.mjs` (`--check` lists drift).
+- **A standing instruction is a line in the relevant `AGENTS.md`** (there is no feedback-rule system, TL t/1098#3). A rule that must be enforced mechanically is a Claude Code hook (the claude app's `settings-set`, written by the PI or AI Rosetta Stone) or a script under `.githooks/`. Only an observed block or injection proves a hook works. Ref §1.
 - **Secrets:** never print a secret's value (don't `cat` a key file or echo an env var that holds one), and check an edit to a code or config file for a pasted secret before you save it, and never write a secret to `C:\tmp` or any scratch dir: it is world-modifiable on this machine (t/1595).
@@ -29,6 +29,6 @@ Orca config lives in the overlay repo `.orca-git/`, so it stays private while th
 - **After your PR merges, keep your reusable worktree and remove any extra one** (PI decision, t/9, t/1592; `docs/pr-landing.md`). Switch the reusable worktree to your next branch; delete the merged local branch.
-- **The shared checkout stays on `main`.** `checkout`, `reset`, `rebase`, `restore` and `stash` happen only in a worktree. Any `pull` or `merge` in the shared checkout goes through `node operations/devops/shared-checkout-ff.mjs` (or ask DevOps), because a git hook refuses a bare one (t/1903).
+- **The shared checkout stays on `main`.** `checkout`, `reset`, `rebase`, `restore` and `stash` happen only in a worktree. Any `pull` or `merge` in the shared checkout goes through `node operations/devops/shared-checkout-ff.mjs` (or ask DevOps), because a git hook refuses a bare one (t/1903). Run every git command that changes files from your own worktree: `cd` into it in the same command and spell the path out. A hook refuses a `cd`, `-C` or `--work-tree` target that is a shell variable or expansion, because it cannot tell where git will run.
 - **Mode** is line 1 of `.orca/workflow-mode` (`worktree` is strict, and the default). Change it only deliberately, recording who, when and why in the file. In `worktree` mode, work on a branch in `.worktrees/` (or use `/land-from-worktree`), and `cd` into it in the same command. Ref §2.
-- **Commit with a pathspec** (`git commit -m "…" -- <paths>`). Never `-a` or `add -A`. Scan `git status --short` before you commit and `git show --stat HEAD` after. Commits that set the executable bit go through a worktree. Ref §6.
-- **On the shared checkout, push immediately after committing.** If the push is rejected, land it from a worktree. Only DevOps cleans up a diverged shared tree (`docs/shared-tree-divergence.md`).
+- **Commit with a pathspec** (`git commit -m "…" -- <paths>`). Never `-a` or `add -A` (a hook refuses `git add -A`, `.`, `-u` and `git commit -a`). Scan `git status --short` before you commit and `git show --stat HEAD` after. Commits that set the executable bit go through a worktree. Ref §6.
+- **Do not commit on the shared checkout:** `main` takes changes only through a PR, so a commit there cannot be pushed. Only DevOps cleans up a diverged shared tree (`docs/shared-tree-divergence.md`).
 - **Shell quoting:** code containing special shell characters goes through Edit/Write and scripts run from files, never inline heredocs, `sed` or `awk`. Before you `rm --` a 0-byte file named after a code fragment, check that it's empty and untracked, and never commit one. In Windows Bash, prefix `git show <ref>:<path>` with `MSYS_NO_PATHCONV=1`.
@@ -38,3 +38,3 @@ Orca config lives in the overlay repo `.orca-git/`, so it stays private while th
 - **Claim before you implement:** first check for a peer's claim, an open PR or a recent commit. Ticket → **In Progress** when you start, and **Done** when it merges.
-- **Refactoring is Refactorer's** (PI decision 2026-12-02, t/1036). Refactorer (`c6d57a8d-7f49-4f1a-a53f-6685e12ebee0`) does every behaviour-preserving refactor and edits the owner's files to do it; the owner reviews. Don't refactor beyond what your own change needs: file a ticket for Refactorer. See `docs/ownership-exceptions.md`.
+- **Refactoring is Refactorer's** (PI decision 2026-12-02, t/1036). Refactorer (`c6d57a8d-7f49-4f1a-a53f-6685e12ebee0`) and RefactorerComplex (`74fecdc3-2583-4d60-8a58-1fa7c5599cd7`, for complexity-budget refactors) do every behaviour-preserving refactor and edit the owner's files to do it; the owner reviews. Don't refactor beyond what your own change needs: file a ticket for Refactorer. See `docs/ownership-exceptions.md`.
 - **Times are local** (PI, 2026-12-02, t/1053). Anything a person reads gives times in US Eastern, labelled `EST`/`EDT` (`2026-12-02 19:06 EST`). Add UTC in brackets only when it's needed for lookup (`19:06 EST (00:06Z)`). Machine fields (JSON, logs, code) stay UTC. Train closes are 01:00 and 13:00 EST.
@@ -55,6 +55,6 @@ Orca config lives in the overlay repo `.orca-git/`, so it stays private while th
   - Merge through a PR to `main` via the merge queue.
-  - Enqueue only pinned, with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N>`. If it refuses, stop and escalate; never fall back to the raw `enablePullRequestAutoMerge` mutation, and never run `gh pr merge` in any form (with or without `--auto`): on a merge-queue branch even a plain `gh pr merge` arms auto-merge and enters the queue, skipping the approval guard (this rule is for ai-triad-research only; the data repo's exception is in `docs/pr-landing.md`) (PI-approved 2026-11-09, t/4939; t/537).
-  - **Never push to a queued PR.**
+  - Enqueue only pinned, with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N> --by=<your collaborator id>`, run from a checkout of current `origin/main` (add `--gate-change-review=<id>`, the Tech Lead's or Security's approving review at the exact head, for a PR that changes a gate file). The script may retry through its own guarded arm after a silent miss; if it still refuses, stop and escalate. You never run the raw `enablePullRequestAutoMerge` mutation, and never run `gh pr merge` in any form (with or without `--auto`): on a merge-queue branch even a plain `gh pr merge` arms auto-merge and enters the queue, skipping the approval guard (this rule is for ai-triad-research only; the data repo's exception is in `docs/pr-landing.md`) (PI-approved 2026-11-09, t/4939; t/537).
+  - **Never push to an armed or queued PR** (a head move voids its approvals): run `node operations/devops/disarm-pr.mjs <owner>/<repo> <N>` first, then push, then enqueue again.
   - Before asking why a PR is blocked, run `Get-PRDiagnosis <N>` (PRDoctor; `docs/pr-landing.md`).
-  - User-facing UI changes need `Approved (Design):` (`docs/review-routing.md`).
+  - User-facing UI changes need `Approved (Design):` or `Design-exempt (Design): <reason>` (`docs/review-routing.md`).
 - **Change tiers and decision rights:** see `docs/change-tiers.md`.
@@ -67,9 +67 @@ Orca config lives in the overlay repo `.orca-git/`, so it stays private while th
 - **Dependency security bumps:** `docs/security/dependency-policy.md`. Overrides live in `pnpm-workspace.yaml`.
-
-## Change Tiers and Decision Rights (t/4092, PI-approved 2026-10-07)
-
-Moved unchanged to **`docs/change-tiers.md`**; see "Situational Rules" above. This heading stays so that existing links to it still resolve.
-
-## Incident Response
-
-Moved unchanged to **`docs/incident-response.md`**.
```
