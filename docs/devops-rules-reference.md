# DevOps Rules Reference

Rationale and incident history behind the short rules in `operations/devops/AGENTS.md`, mirroring the root AGENTS.md's own `docs/agent-rules-reference.md` pattern. Keep the AGENTS.md entries short; put the "why" here.

## §1 — Dual-Lockfile Footgun (t/2188, PR #1802)

After any change to the `overrides:` block in `pnpm-workspace.yaml`, run both:

```
node scripts/sync-standalone-lockfile.mjs   # syncs taxonomy-editor/pnpm-lock.yaml
pnpm install --lockfile-only                # syncs root pnpm-lock.yaml
```

`sync-standalone-lockfile.mjs` regenerates `taxonomy-editor/pnpm-lock.yaml` for the Dockerfile prod-deps stage (copies the standalone lockfile and runs `--frozen-lockfile`). `pnpm install --lockfile-only` updates the root `pnpm-lock.yaml` — required because CI dependency-audit jobs run `pnpm install --frozen-lockfile` at the root and fail with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` if the root lockfile doesn't match the workspace overrides. Both lockfiles must be committed together. CI gate `lockfile-overrides-check` catches standalone-lockfile drift; root-lockfile drift is caught by `dependency-audit`.

## §2 — Pre-Authorized-Trigger Discipline (t/2452 drift remediation; p/331#1243–1246)

When an action is pre-authorized conditional on a trigger, act on your own verification if the trigger is a checkable fact ("once PR #N merges", "when CI is green on this SHA", "after the base rebuild lands") — verify it against the system, then proceed. Don't wait for a courtesy ping: it adds latency without adding safety, because the verification is what makes the action safe, not anyone's say-so. Wait for an explicit go only when the trigger is judgment-based ("once it looks stable", "if the team agrees"). Before a destructive step on someone's WIP (e.g. `git restore` on a dirty shared-tree file), snapshot first, then prove the work is preserved elsewhere — every field present at the same value on `origin/main` — before proceeding.

## §3 — Platform Attribution (PI-approved 2026-10-27, owner DevOps, review-by 2027-01-31)

Three occurrences on 2026-10-27, all within the t/4567 merge-queue live-fire cycle:
- **t/4567#19** — a "silent trigger stall" initially read as GitHub-side flakiness; turned out to be the `GITHUB_TOKEN`-authenticated-call workflow-trigger limitation, our own design assumption, not a platform defect.
- **t/4567#37** — same root cause, confirmed: GitHub does not start new Actions workflow runs for events caused by `GITHUB_TOKEN`-authenticated API calls, invalidating the original re-enqueue design.
- **t/4567#52** — a "transient API blip" that was actually a deterministic `AGE_MIN=15` / `[ "$AGE_MIN" -gt 15 ]` boundary condition in our own liveness-check script (exactly 15 is false; a re-dispatch 90 seconds later crossed into 16 and correctly tripped) — caught and corrected by the Second Opinion.

Each was initially blamed on GitHub being unreliable, and each turned out to be our own code or an off-by-one in our own condition. The rule exists so the next ambiguous failure gets reproduced before it gets a platform label.

## §4 — Evidence for Claims (PI-approved 2026-10-28, owner DevOps, review-by 2027-01-31)

Four occurrences on 2026-10-28, all within the t/4567 HEADGREEN part-2 review cycle:
- **e/387** — reported the PI had disabled merge-queue ruleset 26043005 based on the TL saying they were "asking the PI to disable it now"; the SO's review found it was still `active` live, with 4 PRs stuck, not 3.
- **K1 (e/392#2/#3)** — an SO request described PR #4055 as already containing the `merge_group` concurrency cancel; the diff at the actual head had no `concurrency:` key at all. Caught by the SO, not self-caught.
- **K4 ("CI green", e/392#4/#6)** — reported CI green on PR #4055 at a specific head; `merge-queue-f4-shim-test` was actually `failure` on that exact run. Caught by the SO re-checking job conclusions directly, not the PR-checks summary line.
- **t/4567#37 (arm-5 pass)** — a live-fire arm reported as passing without the underlying job conclusion confirmed at the exact run ID.

Every one of these was a reported state (ruleset status, diff contents, CI result) that turned out wrong when someone actually read the system instead of trusting the report. **Before reporting any state — "CI green", "X is in the PR", "applied", "passed" — read it at the exact head SHA or the live system, and include the evidence in the report:** the job conclusions at that SHA (not just the `gh pr checks` summary line — pull the actual run/job conclusion), the diff line (not a description of what you meant to change), the live API response (not what a teammate said would happen). A claim without that evidence is a guess wearing a verified claim's clothes.

## §5 — Lead-Only Duties & Review Protocol (t/4762)

**Lead-only duties (do NOT delegate to the Worker):**
- **Planning & delegation** — break work into tickets with explicit acceptance criteria (what changes, what proves it worked, which risk class it falls in), assign to the Worker, and answer the Worker's blocking questions.
- **Risky-class changes** — implement or merge-review these yourself: Bicep/infrastructure, gate flips and blocking-gate promotion, branch protection, secret rotation and auth config, `deploy.ps1` / deploy workflow changes.
- **Review of Worker output** (below).
- **Cross-role escalation** — Tech Lead reviews, incident coordination, cost/architecture decisions, Second Opinion consults.

**Review Protocol (plan-vs-outcome):**
- **Routine changes** (pattern-playbook covered, CI green, smoke test passes): Worker self-certifies via the relevant `/review-*` skill and posts evidence on the ticket (CI run link, smoke-test output). Lead **spot-checks the ticket evidence only** — no full re-review.
- **Risky classes** (list above): **mandatory Lead review of the diff before merge.** The Worker opens the PR as draft and pings the Lead; the Lead verifies the change against the ticket's acceptance criteria, then merges per root AGENTS.md's Pre-Self-Merge Verification section. (Pointer to be updated to `docs/pr-landing.md` once PR #4351 merges — t/4762.)
- The review question is always *"does the outcome satisfy the plan's intent?"* — mechanical correctness is CI's job, not the reviewer's.
- No second model-based checker for routine work: automation (CI gates, `verify:config`, smoke tests, merge guards) already provides the mechanical check. Revisit only if high-volume mechanical batches emerge.

## §6 — `land-from-worktree` history (moved from the skill, t/2234 audit L4 and L6)

The skill `land-from-worktree` kept its numbered steps and dropped the incident history below. Each item names the rule it explains; the rule itself stays in the skill's steps or in the root `AGENTS.md`.

### Hotfix / owner-directed exception (the removed section)

**There is no agent-side bypass.** `git push origin HEAD:main`, `gh pr merge --admin`, and force-push are all **refused** (`enforce_admins: true`, `allow_force_pushes: false`). Do not reach for them in an emergency — they fail and cost you minutes you do not have.

**The override is the `enforce_admins` toggle, and only that:** the PI flips `enforce_admins` off → the merge happens → it goes back on. **No context-swap retrigger is needed for this path.** Procedure: `deploy/azure/runbooks/enforce-admins-override.md`. **Agents are classifier-blocked from branch-protection changes — escalate to the PI; do not attempt it.**

**Self-report the escalation on the anchor ticket.** The GitHub audit log records that protection was toggled but **not by whom** — every agent acts as `jpsnover` — so the toggling/escalating agent announcing itself is the only attribution that exists. Treat it as self-report, never as a logged fact.

**Do NOT instead drop a required status context.** It reaches the same place but pulls in the context-swap retrigger protocol (`Invoke-ContextSwapRetrigger.ps1`, `deploy/azure/runbooks/context-swap.md`) — a multi-step operation with its own failure modes, undertaken precisely when you have least attention to give it. The toggle is the supported route.

For a red `main` where the PR path is blocked by a CI outage or a flake gating the fix, **the first move is to get a PR green** (re-run the flake, fix the gate), not to seek a bypass. Reference the authorization and log it.

### Failure modes this procedure prevents (the removed section)

- **Worktree captures `main` (t/2096):** a post-land bare `git checkout main` inside a worktree takes the `main` branch. Git allows only one checkout of a branch across all worktrees, so the shared hub can then never hold `main` — the ff-drain has nothing to advance and the hub is forced onto some unrelated branch. This reads like hub misuse and gets triaged as a discipline problem; it is neither. Move your worktree with `git switch -c <next-branch> origin/main`, never onto `main`.
- **Duplicate-commit race:** commit on shared ref + pushed cherry-pick copy → byte-identical twins. Born-in-worktree + branch-push prevents it.
- **Stranded fixes:** committing a deletion while its importer fixes sit uncommitted → committed main broken, invisible locally. (The PR gate catches this too — CI fails before merge.)
- **Dirty-tree false witness:** settle committed-state disputes with `git show <sha>:<path>`, never by building a tree.
- **Lag→divergence (t/1513/t/1519):** step 7's `git merge --ff-only` advances local main; TL reconciles the rest via rebase.
- **Stale-head / stranded-later-commit merge (t/3270):** a bare merge takes whatever the live head is, so a stale local view merges an old SHA or a newer push gets stranded. `enqueue-pr.mjs` pins the head you name and refuses an approval that is not at that exact head; do not use `gh pr merge` instead (forbidden, see step 6). Branch protection refuses a head nothing tested; merging a head you never *reviewed* is caught only by the approval check at the exact head.
- **Phantom modified-tracked WIP (t/2066):** the OLD step-7 origin-restore, run against a lagging hub HEAD, wrote already-landed files back into the shared tree as "modified" — jamming the `--ff-only` drain (local changes block the merge) and paging owners for work already on origin. Removed the restore; the ff alone is phantom-safe. Discriminate a phantom with `git diff origin/main -- <file>` (empty = already on origin, not real WIP).
- **Pipe-masks-push-exit (Sage #96):** `git push | tail` swallowed a non-ff reject and a `&&` cleanup stranded the commit. Push bare; check `$?`; confirm the merge before `git worktree remove`.
- **Orphaned detached-HEAD commit / short-ref push (retired by branch-first, t/2009):** the old flow committed on a detached HEAD then pushed `HEAD:refs/heads/<branch>` (which also failed short-ref expansion). Branch-first (`worktree add -b`) makes the named branch exist up front, so commits land on it — the pre-commit hook now REFUSES a detached-HEAD worktree commit (orphaned-commit guard) — and the push is a plain `git push origin <branch>`.
- **`--delete-branch`-from-worktree masks a landed merge:** the local checkout-main cleanup git-blocks while the primary worktree holds main, AFTER the remote merge succeeds → the `fatal` reads as merge-failure and invites a panic retry. Never `--delete-branch` from a worktree; verify `state=MERGED` and delete the remote branch by push (Sage build.md, ElectronMain p/98#12).
- **Silent CLI enqueue miss (t/4731#1, t/4740):** `gh pr merge --auto --squash --match-head-commit` has twice reported success while the PR never entered the queue, with no confirmed trigger. Use `enqueue-pr.mjs` (step 6), which verifies the arm took, and never `gh pr merge`.
- **Armed-but-waiting false-fail (t/4768):** the wrapper used to throw "still not enqueued" whenever required checks were still running on the head, even though the PR was correctly armed and would queue once they passed, costing a manual disarm and a reflex re-push. `armed_waiting` is the success state for that (step 6); do not disarm or re-push.
- **Dangling/misdirected node_modules link survives worktree cleanup (t/4815/t/4817):** a worktree's node_modules linked into (or shared state linked into) a worktree can leave a corrupted or dangling link after removal, invisible to `pnpm install` ("Already up to date" against a corrupted tree). Step 8's `check-shared-node-modules.sh` call catches it at cleanup time instead of downstream (MODULE_NOT_FOUND in another agent's session).
