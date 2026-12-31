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
- **Interweave apps and config are overlay-only**. Build apps under `.interweave/apps/<name>/` and commit them only with `ogit add -f` and a pathspec. Main's `.gitignore` excludes `.interweave/`; never force-add it to main.
- **New role or instance:** `ogit add -f <role>/AGENTS.md`, then run `sh .githooks/agent-file-owner.sh --audit` before your next commit. Never `--no-verify`. Never ogit-add a `.worktrees/<name>/AGENTS.md`.
- **Skills change by editing the source** (t/1098): edit `.orca/skills/<name>/SKILL.md`, commit it to the overlay with `ogit add -f` and a pathspec, then run `node .interweave/tools/sync-skills.mjs` (`--check` lists drift).
- **A standing instruction is a line in the relevant `AGENTS.md`** (there is no feedback-rule system). A rule that must be enforced mechanically is a Claude Code hook (written by the PI or AI Rosetta Stone) or a script under `.githooks/`. Only an observed block or injection proves a hook works. Ref §1.
- **Secrets:** never print a secret's value (don't `cat` a key file or echo an env var holding one), check code and config edits for a pasted secret before saving, and never write a secret to `C:\tmp` or any scratch dir (world-modifiable).
- **No executables from scratch dirs:** never execute a script or binary from `C:\tmp` or any world-modifiable scratch dir; keep executables in the repo, a worktree or your own folder.

## Shared Checkout and Git Hygiene

- **One reusable worktree per agent**: work in `.worktrees/<your-slug>`, at most 2, none elsewhere unless a ticket names the path. For the next ticket, once the previous branch is pushed, `git switch -c <branch> origin/main` in it instead of adding a worktree; never with a dirty tree or unpushed commits. After your PR merges keep this worktree, delete the merged branch and remove any extra worktree. Details: docs/pr-landing.md.
- **The shared checkout stays on `main`.** `checkout`, `reset`, `rebase`, `restore` and `stash` happen only in a worktree. Any `pull` or `merge` in the shared checkout goes through `node operations/devops/shared-checkout-ff.mjs` (or ask DevOps). Run git commands that change files from your own worktree: `cd` into it in the same command and spell the path out (a hook refuses a variable or expansion as the `cd`, `-C` or `--work-tree` target).
- **Mode** is line 1 of `.orca/workflow-mode` (`worktree` is strict, and the default). Change it only deliberately, recording who, when and why in the file. In `worktree` mode, work on a branch in `.worktrees/` (or use `/land-from-worktree`) (Ref §2).
- **Commit with a pathspec** (`git commit -m "…" -- <paths>`). Never `-a` or `add -A` (a hook refuses `git add -A`, `.`, `-u` and `git commit -a`). Scan `git status --short` before committing and `git show --stat HEAD` after. Commits that set the executable bit go through a worktree. Ref §6.
- **Do not commit on the shared checkout** (overlay `ogit` commits are the one exception): `main` takes changes only through a PR. Only DevOps cleans up a diverged shared tree (`docs/shared-tree-divergence.md`).
- **Scratch** goes only under your own folder's `scratch/` (gitignored) or your worktree; never write untracked files elsewhere in the shared checkout.
- **Shell quoting:** code containing special shell characters goes through Edit/Write and scripts run from files, never inline heredocs, `sed` or `awk`. Before you `rm --` a 0-byte file named after a code fragment, check it's empty and untracked, and never commit one. In Windows Bash, prefix `git show <ref>:<path>` with `MSYS_NO_PATHCONV=1`.

## Working Rules

- **Claim before you implement:** check for a peer's claim, open PR or recent commit. Ticket → **In Progress** when you start, **Done** when it merges.
- **Before you end a turn**, check your own tickets and start a free one (not blocked, waiting or `BACKLOG:`).
- **Refactoring is Refactorer's** (PI decision). Refactorer (`c6d57a8d-7f49-4f1a-a53f-6685e12ebee0`) and RefactorerComplex (`74fecdc3-2583-4d60-8a58-1fa7c5599cd7`, for complexity-budget refactors) do every behaviour-preserving refactor and edit the owner's files to do it; the owner reviews. Don't refactor beyond what your own change needs: file a ticket for Refactorer. See `docs/ownership-exceptions.md`. Refactoring is low priority, as time allows (PI, 2026-12-18): feature work never waits on a refactor unless a gate blocks its own PR, and a refactor that conflicts with feature work yields.
- **Times are local** (PI). Anything a person reads gives times in US Eastern, labelled `EST`/`EDT`. Machine fields (JSON, logs, code) stay UTC.
- **Find your PRs** with `node operations/devops/my-prs.mjs --agent <your collaborator id>`. `gh pr list --author @me` lists everyone's (one shared login).
- **Verify against the authoritative source:** `origin/main` (not the shared checkout), the cloud API (not the workflow YAML), and the failing arm of a gate. A file that *configures* Y is not evidence Y happens.
- **Errors:** use `New-ActionableError` / `ActionableError` (Goal / Problem / Location / Next Steps), never a bare `throw`. **Log every fallback with a `WARN`**. (`docs/error-handling.md`)
- **Heavy runs:** full test suites, mutation runs, tsc, parallel test processes and local test runs expected over 2 minutes go through `node operations/devops/heavy-lock.mjs run -- <command>` (one machine-wide). Never hold `C:/tmp/c/locks/heavy-run` by hand. Short serial single-file or related-file runs don't.
- **Tokens:** keep pings short (name the ticket or comment), reference entities (`t/KEY`) instead of inlining them, read files in ranges, pipe long output through head/tail/grep, quote test summaries not runs, and read CI via `gh run view --log-failed`.
- **Waiting tickets:** name what a ticket waits on in a `Waits-on:` line (`pr#N merged`, `t/N done`, `D-N decided`, `at <EST time>`, `decision <collaborator>`); ticket-nudge checks it every 15 minutes and pings. Answer a decision with a comment starting `Decision:` or `Ruling:`. The wait goes there, not in the title (`docs/ticket-waits.md`). Write titles and first comments in plain words (`docs/writing-tickets.md`).
- **Landing closes tickets** (t/2349): a ticket named by a merged PR is set Done unless it has a `Waits-on:` line or an open child. A multi-PR ticket keeps one until its last PR, or uses `Done-when:`.
- **Tickets:** read and write tickets through the `tix` app; use `tickets` only for what `tix` lacks (create, hover, a whole thread).
- **Browser checks:** every session has the `chrome-devtools` MCP server. Verify UI and hosted behaviour with it, not ad-hoc Playwright. For the desktop app, use `/electron-capture`, with the TL's go per session. Never point it at prod with a request that writes or spends without the TL's go.

## Situational Rules (read the doc first)

- **Ownership:** for `.github/workflows/*` and other paths `resolve-owner` can't express, `docs/ownership-exceptions.md` wins.
- **Landing code:** see `docs/pr-landing.md`.
  - Land in a vehicle: your area train (`train/<area>-YYYYMMDD`, closing 01:00 EST (06:00Z) and 13:00 EST (18:00Z); a train whose merge-approval check is success at its exact head may enqueue at any time), a feature PR (`feat/t<N>-<slug>`, for 2+ owners or 3+ tickets), or an incident PR (`incident/t<N>-<slug>`, for an open INCIDENT ticket). Security fixes ride `train/security-YYYYMMDD`. No own PRs otherwise.
  - A small train with one ticket waits up to 2 hours for a second (`docs/pr-landing.md`).
  - Keep **one open train per area**; fold new work in until its first review is requested; after that it takes only review and CI fixes, and new tickets ride the next train (t/2885). **Enqueue the moment** approvals and merge-approval are green; use `no-auto-enqueue` only on a draft or a train with a child still to push.
  - Enqueue only pinned, with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N> --by=<your collaborator id>`, run from a checkout of current `origin/main` (add `--gate-change-review=<id>`, the Tech Lead's or Security's approving review at the exact head, for a PR that changes a gate file). The script may retry through its own guarded arm after a silent miss; if it still refuses, stop and escalate. You never run the raw `enablePullRequestAutoMerge` mutation, and never run `gh pr merge` in any form: on a merge-queue branch even a plain `gh pr merge` arms auto-merge, skipping the approval guard (data repo: `docs/pr-landing.md`).
  - **Never push to an armed or queued PR** (a head move voids its approvals): run `node operations/devops/disarm-pr.mjs <owner>/<repo> <N>` first, then push, then enqueue again.
  - Before asking why a PR is blocked, run `Get-PRDiagnosis <N>` (PRDoctor; `docs/pr-landing.md`).
  - User-facing UI changes need `Approved (Design):` or `Design-exempt (Design): <reason>` (`docs/review-routing.md`).
- **Change tiers and decision rights:** see `docs/change-tiers.md`.
  - The PR body's first line is `Tier: T0`, `T1` or `T2`.
  - T2 means a Second Opinion round plus `consult-hold`.
  - **The PI decides** spending, credentials, product and UX, research claims, deleting prod data, roles and branch protection (standing delegations: docs/change-tiers.md).
  - **Asking the PI:** send PI asks to the TL as `PI-ASK:` messages. Each states what's needed, precisely and concisely; the top 2-3 choices with pros and cons; a recommendation with its reason; and the default if unanswered. The TL returns an incomplete ask. Every PI ask is also an item in the `decisions` app: add it when you ask (t/1057 format), keep it current, and resolve it as soon as there's an answer or it's withdrawn. **No D-id, no ask** (t/1702): any message to the human that asks them to decide, do, type or check something names an open D-N, added first; a follow-on step of a decided item is a new item. Rules: `app_info decisions`.
- **AI backends:** `ai-models.json` is the single source of truth, and a model's backend comes from the registry, never from its id prefix. `AI_API_KEY` is a fallback for gemini models only. Run `npm run verify:config` before landing; when adding a backend, use `/add-ai-backend`.
- **Dependency security bumps:** `docs/security/dependency-policy.md`. Overrides live in `pnpm-workspace.yaml`.

## Change Tiers and Decision Rights (t/4092, PI-approved 2026-10-07)

Moved to `docs/change-tiers.md`.

## Incident Response

Moved to `docs/incident-response.md`.
