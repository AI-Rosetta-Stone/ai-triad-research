# AGENTS.md

Always-relevant rules for agents in this repository. Situational rules live in the docs each pointer names: **read the named doc before doing that kind of work. It is binding.** Rationale and incident history: `docs/agent-rules-reference.md` (Ref §N).

## Project

AI Triad Research: a multi-perspective research platform for AI policy and safety literature. Code lives here; data lives in `../ai-triad-data`. `.aitriad.json` maps paths to the data dirs. Override with `$env:AI_TRIAD_DATA_ROOT`; the env var beats `.aitriad.json`, which beats the monorepo fallback. Build and test commands are in each subtree's `AGENTS.md`.

**Taxonomy:**
- Four POV camps, with BDI categories.
- Node IDs are `{pov}-{category}-{NNN}` (`acc`/`saf`/`skp`/`cc`); policy actions are `pol-*` in `policy_actions.json`.
- Embeddings: all-MiniLM-L6-v2, 384-dim, in `embeddings.json`, under `data['nodes']`.
- Data JSON is nested, so inspect a sample before you assume a schema. Enriched fields live under `node.graph_attributes.*`. Field types vary (list vs dict).

## Orca Overlay Repo

Orca config lives in the overlay repo `.orca-git/`, so it stays private while this repo is public. `ogit` is `git --git-dir=.orca-git --work-tree=.`, run from the repo root.
- **Never `git add` or `git commit`** `.orca.yaml`, `.orca/`, `.orca-gitignore` or any **nested** `AGENTS.md`. Only this file and `operations/devops/azure/AGENTS.md` belong to the main repo. If unsure, run `sh .githooks/agent-file-owner.sh --path <file>`.
- **Interweave apps and config are overlay-only** (PI rule, 2026-11-11). Build apps under `.interweave/apps/<name>/` and commit them only with `ogit add -f` and a pathspec. Main's `.gitignore` excludes `.interweave/`; never force-add it to main.
- **New role or instance:** `ogit add -f <role>/AGENTS.md`, then run `sh .githooks/agent-file-owner.sh --audit` before your next commit. Never `--no-verify`. Never ogit-add a `.worktrees/<name>/AGENTS.md`.
- **Skills change by editing the source** (t/1098): `manage_skill` is an Orca tool that Interweave sessions don't have. Edit `.orca/skills/<name>/SKILL.md`, commit it to the overlay with `ogit add -f` and a pathspec, then run `node .interweave/tools/sync-skills.mjs` (`--check` lists drift).
- **There is no feedback-rule system under Interweave** (TL ruling t/1098#3; `create_feedback_rule` and `list_feedback_rules` were Orca tools). A standing instruction is a line in the relevant `AGENTS.md`. A rule that must be enforced mechanically is a Claude Code hook (the claude app's `settings-set`, written by the PI or AI Rosetta Stone) or a script under `.githooks/`. Only an observed block or injection proves a hook works. Ref §1.
- **Secrets:** never print a secret's value (don't `cat` a key file or echo an env var that holds one), and check an edit to a code or config file for a pasted secret before you save it, and never write a secret to `C:\tmp` or any scratch dir: it is world-modifiable on this machine (t/1595).
- **No executables from scratch dirs:** never execute a script or binary from `C:\tmp` or any world-modifiable scratch dir; keep executables in the repo, a worktree or your own folder (t/1595). Anyone on the machine can rewrite a file there between runs.

## Shared Checkout and Git Hygiene

- **One reusable worktree per agent** (PI, t/1592): work in `.worktrees/<your-slug>`, at most 2, none elsewhere unless a ticket names the path. For the next ticket, once the previous branch is pushed, `git switch -c <branch> origin/main` in it instead of adding a worktree; never with a dirty tree or unpushed commits. Details: docs/pr-landing.md.
- **After your PR merges, keep your reusable worktree and remove any extra one** (PI decision, t/9, t/1592; `docs/pr-landing.md`). Switch the reusable worktree to your next branch; delete the merged local branch.
- **The shared checkout stays on `main`.** `checkout`, `reset`, `rebase`, `restore` and `stash` happen only in a worktree. Any `pull` or `merge` in the shared checkout goes through `node operations/devops/shared-checkout-ff.mjs` (or ask DevOps), because a git hook refuses a bare one (t/1903).
- **Mode** is line 1 of `.orca/workflow-mode` (`worktree` is strict, and the default). Change it only deliberately, recording who, when and why in the file. In `worktree` mode, work on a branch in `.worktrees/` (or use `/land-from-worktree`), and `cd` into it in the same command. Ref §2.
- **Commit with a pathspec** (`git commit -m "…" -- <paths>`). Never `-a` or `add -A`. Scan `git status --short` before you commit and `git show --stat HEAD` after. Commits that set the executable bit go through a worktree. Ref §6.
- **On the shared checkout, push immediately after committing.** If the push is rejected, land it from a worktree. Only DevOps cleans up a diverged shared tree (`docs/shared-tree-divergence.md`).
- **Shell quoting:** code containing special shell characters goes through Edit/Write and scripts run from files, never inline heredocs, `sed` or `awk`. Before you `rm --` a 0-byte file named after a code fragment, check that it's empty and untracked, and never commit one. In Windows Bash, prefix `git show <ref>:<path>` with `MSYS_NO_PATHCONV=1`.

## Working Rules

- **Claim before you implement:** first check for a peer's claim, an open PR or a recent commit. Ticket → **In Progress** when you start, and **Done** when it merges.
- **Refactoring is Refactorer's** (PI decision 2026-12-02, t/1036). Refactorer (`c6d57a8d-7f49-4f1a-a53f-6685e12ebee0`) does every behaviour-preserving refactor and edits the owner's files to do it; the owner reviews. Don't refactor beyond what your own change needs: file a ticket for Refactorer. See `docs/ownership-exceptions.md`.
- **Times are local** (PI, 2026-12-02, t/1053). Anything a person reads gives times in US Eastern, labelled `EST`/`EDT` (`2026-12-02 19:06 EST`). Add UTC in brackets only when it's needed for lookup (`19:06 EST (00:06Z)`). Machine fields (JSON, logs, code) stay UTC. Train closes are 01:00 and 13:00 EST.
- **Find your PRs** with `node operations/devops/my-prs.mjs --agent <your collaborator id>`. Every PR's GitHub author is the one shared login, so `gh pr list --author @me` lists everyone's.
- **Verify against the authoritative source:** `origin/main` (not the shared checkout), the cloud API (not the workflow YAML), and the failing arm of a gate. A file that *configures* Y is not evidence that Y happens.
- **Errors:** use `New-ActionableError` / `ActionableError` (Goal / Problem / Location / Next Steps), never a bare `throw`. **Log every fallback with a `WARN`** saying it was taken and why. See `docs/error-handling.md`.
- **Heavy runs:** full test suites, mutation runs and tsc run through `node operations/devops/heavy-lock.mjs run -- <command>` (one heavy run machine-wide; it waits, clears a stale lock and releases for you). Never hold `C:/tmp/c/locks/heavy-run` by hand. Single-file and related-file runs don't need it (t/1495, t/1896).
- **Tokens:** prefer pings to email, reference entities (`t/KEY`) instead of inlining them, read files in ranges, pipe long output through head/tail/grep, quote test summaries not runs, and read CI with `gh run view --log-failed`.
- **Waiting tickets:** name what a ticket waits on in a `Waits-on:` line (`pr#N merged`, `t/N done`, `D-N decided`, `at <EST time>`, `decision <collaborator>`); ticket-nudge checks it every 15 minutes and pings when it's over, or pings the decider. Answer a decision with a comment starting `Decision:` or `Ruling:`. A free-text `WAITING:` title with no such line is nudged. Details: `docs/ticket-waits.md`.
- **Tickets:** read and write tickets through the `tix` app (lean replies; author defaults to you and a mismatch is refused); use `tickets` only for what `tix` lacks (create, hover, a whole thread). `tix cheatsheet {app}` lists any app's commands.
- **Playbooks:** `/name` in these docs is the skill `interweave:name` that Claude and Copilot sessions load (t/366). Either name means the same playbook.
- **Browser checks:** every session has the `chrome-devtools` MCP server (headless Chrome, isolated profile, pinned 1.14.0; t/523). Use it to verify UI and hosted behaviour (navigate, snapshot, console, network) instead of ad-hoc Playwright. For the desktop app, use `/electron-capture` (t/644), with the TL's go per session. Never point it at prod with a request that writes or spends without the TL's go.

## Situational Rules (read the doc first)

- **Ownership:** for `.github/workflows/*` and other paths `resolve-owner` can't express, `docs/ownership-exceptions.md` wins.
- **Landing code:** see `docs/pr-landing.md`.
  - Land in a vehicle: your area train (`train/<area>-YYYYMMDD`, closing 01:00 EST (06:00Z) and 13:00 EST (18:00Z); a train whose merge-approval check is success at its exact head may enqueue at any time, t/2057), a feature PR (`feat/t<N>-<slug>`, for 2+ owners or 3+ tickets), or an incident PR (`incident/t<N>-<slug>`, for an open INCIDENT ticket). Security fixes ride `train/security-YYYYMMDD`. No own PRs otherwise. The PR count is monitored, not gated (`docs/pr-landing.md`).
  - Merge through a PR to `main` via the merge queue.
  - Enqueue only pinned, with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N>`. If it refuses, stop and escalate; never fall back to the raw `enablePullRequestAutoMerge` mutation, and never run `gh pr merge` in any form (with or without `--auto`): on a merge-queue branch even a plain `gh pr merge` arms auto-merge and enters the queue, skipping the approval guard (this rule is for ai-triad-research only; the data repo's exception is in `docs/pr-landing.md`) (PI-approved 2026-11-09, t/4939; t/537).
  - **Never push to a queued PR.**
  - Before asking why a PR is blocked, run `Get-PRDiagnosis <N>` (PRDoctor; `docs/pr-landing.md`).
  - User-facing UI changes need `Approved (Design):` (`docs/review-routing.md`).
- **Change tiers and decision rights:** see `docs/change-tiers.md`.
  - The PR body's first line is `Tier: T0`, `T1` or `T2`.
  - T2 means a Second Opinion round plus `consult-hold`.
  - **The PI decides** spending, credentials, product and UX, research claims, deleting prod data, roles and branch protection (standing delegations: docs/change-tiers.md).
  - **Asking the PI** (t/1057): send PI asks to the TL as `PI-ASK:` messages. Each states what's needed, precisely and concisely; the top 2-3 choices with pros and cons; a recommendation with its reason; and the default if unanswered. The TL returns an incomplete ask. Every PI ask is also an item in the `decisions` app: add it when you ask (t/1057 format), keep it current, and resolve it as soon as there's an answer or it's withdrawn. **No D-id, no ask** (t/1702): any message to the human that asks them to decide, do, type or check something names an open D-N, added first; a follow-on step of a decided item is a new item. Rules: `app_info decisions`.
- **Incidents:** `docs/incident-response.md`.
- **AI backends:** `ai-models.json` is the single source of truth, and a model's backend comes from the registry, never from its id prefix. `AI_API_KEY` is a fallback for gemini models only. Run `npm run verify:config` before landing; when adding a backend, use `/add-ai-backend`.
- **Dependency security bumps:** `docs/security/dependency-policy.md`. Overrides live in `pnpm-workspace.yaml`.

## Change Tiers and Decision Rights (t/4092, PI-approved 2026-10-07)

Moved unchanged to **`docs/change-tiers.md`**; see "Situational Rules" above. This heading stays so that existing links to it still resolve.

## Incident Response

Moved unchanged to **`docs/incident-response.md`**.
