# PR Landing, Merge Queue and Holds

The full procedure behind root `AGENTS.md` → "Landing Code". This text moved out of the root file unchanged (to cut the instruction tokens every agent loads on every turn). It is still binding. Read it before you arm, enqueue, apply or clear a hold, or jump the queue. Rationale and incident history: `docs/agent-rules-reference.md` (Ref §3, §4, §5). Where this file differs from `docs/change-tiers.md`, Change Tiers wins.

## Pre-Self-Merge Verification

- **Land code through a PR to `main`.** The required contexts are `ci-gate`, `CodeQL Analysis`, `joint-gv-guard` and `consult-hold-guard`, with `enforce_admins` on. (t/4567: the native `CodeQL` alert-gating check never reports on a merge-group ref; alert-gating is enforced by the merge queue's `code_scanning` ruleset rule instead.)
- **Run `npm run precheck`** before requesting review; it runs changed-file deterministic completeness, baseline, generated-file, gate-classification and theme-token checks and prints fix commands. (t/2888)
- **`main` merges through the merge queue (t/4567).** Before arming or enqueuing, confirm the base is `main`, PR-tier checks are green on the exact head, and no hold is open. **Enqueue pinned with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N>`** (t/4740) — the bare `gh pr merge --auto --squash --match-head-commit <headRefOid>` CLI form has twice (t/4731#1, t/4740#1) reported success while leaving the PR unenqueued, with no confirmed trigger; the wrapper verifies `isInMergeQueue`, and on a silent miss it retries itself through the GraphQL arm, behind its own head-pin and approval guard; if it still refuses, stop and escalate. Never run that mutation or the CLI merge command yourself (root AGENTS.md, t/537). **Never push to a queued PR:** GitHub may reject it (`GH006`), and `--disable-auto` doesn't dequeue. Use a separate PR, or dequeue, push and re-enqueue pinned. Never a bare manual merge. Ref §3. A PR that changes a gate file also needs the Tech Lead's or Security's approval at the exact head: with `--by=<your id>` the script finds it (t/2864), unless any change request is outstanding; `--gate-change-review=<id>` still names one.
- **Incident hotfix (jump the queue):** only the TL, or DevOps Lead with the TL's recorded go, for a PR fixing an active incident with an anchor ticket. Enqueue with `jump`, head pinned; every required check still runs. Never for `consult-hold` or `joint-gv` PRs; a T2 fix still needs its SO clearance and approval. Log each jump on the incident ticket. Bypassing branch protection stays PI-only.

## PR Budget and Batching: land in a vehicle (t/397; t/567, t/655 and t/657, PI-approved 2026-11-25)

Batch your work into a vehicle: every change lands in one of three. The goal is **2 or 3 small tickets per PR, under 400 changed lines** (D-259, PI; it replaces the old target of 6 or more).

**The vehicles.** Every ticket names its vehicle in a `Lands in:` line when it's created. Use the first that applies:

1. **Incident PR** (`incident/t<N>-<slug>`): only for an open ticket titled INCIDENT, anchored to that ticket. The open INCIDENT ticket is the go; there is no separate TL go. Declaring an incident (Security or the TL, `docs/incident-response.md`) is already the gate, and `enqueue-pr` checks the ticket, not a review. The hotfix path above still applies to prod deploys.
2. **Feature PR:** branch `feat/t<N>-<slug>` (t/N is the feature's parent ticket). Only for a change spanning **2+ owners or 3+ tickets**. Child tickets commit to that branch, each owner in its own commits. One review pass (Quality; SO and TL for T2). The PR body carries the `| Ticket | Owner |` table from its first push; enqueue counts tickets and owners from it.
  - **Template** (t/2862): `.github/PULL_REQUEST_TEMPLATE/feature.md` has the tier line and the ticket table. GitHub cannot choose a template by branch, so ask for it: append `?template=feature.md` to the compare URL, or `gh pr create --body-file` that file. It is not the default; other PRs are unaffected. Its placeholder rows hold no ticket number, so an unedited copy counts as an empty table.
  - Every feature parent ticket names one **feature lead** who owns the branch and the PR (`docs/tl-decomposition-rules.md`, t/450).
3. **Area train:** everything else, including security fixes. Each area has one rolling train, and its owner merges finished tickets onto it continuously. **Trains close at 01:00 EST (06:00Z) and 13:00 EST (18:00Z).** At close the owner opens one PR, or updates the open one, with a per-ticket table. A ticket not ready at close waits for the next train, about 12 hours.
  - **One open train per area at a time** (TL p/9#951 and p/9#953, from 2026-12-01). The train is named for its close date (`train/<area>-YYYYMMDD`, closing 01:00 EST (06:00Z) or 13:00 EST (18:00Z)), and tickets are added to it until it closes. Don't open a new train per ticket. A letter-suffixed train (`train/renderer-20261130b`) counts as a second train in the same area. The suffix is ONE lowercase letter: `train/debate-20261204-pm` is not a landing vehicle and enqueue-pr refuses it (renaming a head branch closes the PR). The `landing-vehicle-check` job in CI (not required, t/1126) says so when the PR is opened. The pre-push hook refuses a `train/`, `feat/` or `incident/` branch that is not a vehicle before it is pushed, naming the area train for the pushed paths (t/1568; `AITRIAD_LANDING_VEHICLE=skip` overrides, with a WARN).
  - **Open-train signal (t/2566):** the non-required `landing-vehicle-check` runs on PR open/edit/reopen/synchronize and draft-state transitions. A second non-draft open train for the same area fails the signal; a non-empty `parallel-train: <reason>` line is reported to the Tech Lead by PR Doctor. The job remains outside `ci-gate` and branch protection, so this is not a merge gate; the enqueue-time allowance is unchanged.
  - **Freeze at the first review request (t/2885, TL decision 2026-12-22, from t/2884).** A train or feature PR is frozen from the moment it leaves draft or a reviewer is first asked to review it, whichever comes first. After that it takes only **fix commits**: a commit that fixes a finding of a review of this PR, fixes a failing check of this PR, or merges `main` to resolve a conflict or a failing required check. A new ticket goes into the **next** train. If a ticket cannot wait and is needed to unblock the PR, the Tech Lead decides, and records the decision on the PR before the commit. Why: 47 of 153 commits pushed after a first review folded a new ticket into a train under review, and each moved the head and voided every approval.
    - The PR body lists the train's tickets as frozen: add the line `Tickets frozen at first review: <time EST>` under the table when you request review, and do not add rows after it.
    - A freeze is not a lock on the PR's own work: review fixes and CI fixes go on it, in one push where you can (the reviewers send every finding in one review, `docs/review-routing.md`).
    - Enforcement is a warning, not a gate, in `landing-vehicle-check` (t/2886, DevOps Lead).
  - **Add your next ticket to your open area train until it is frozen; one train per area per window** (t/1139). The T1 enqueue sweep enqueues an area train (`train/<area>-*`, not `train/security`) only in the 60 minutes before a close, 00:00-01:00 and 12:00-13:00 America/New_York; outside it the sweep logs a skip with that reason. **Land any time once approved** (t/2057, #6803): a train whose merge-approval check run is success at its exact head (GitHub App 5912670, newest run, exact head sha) may enqueue at any time, apart from the two-hour wait for a small one-ticket train (below); the one-per-area-per-window rule (`second_train_in_window`) then refuses only an UNAPPROVED second train, and the sweeps' pre-close window is lifted for such a train. It fails closed: a missing, pending, failed, other-sha, other-poster or unreadable check keeps the refusal. The Urgency line is still accepted. `feat/`, `incident/`, `train/security`, `no-auto-enqueue` and a pinned `enqueue-pr.mjs` are unchanged (an explicit urgent landing stays possible).
  - **Who enqueues an area train, and under which window** (t/1149). The pre-close window (`operations/devops/train-window.mjs`) is the last gate of both sweeps; a skip inside the 30 minutes after a close is a `WARN:` line saying the window was missed.

    | Enqueuer | Applies the window? | Why |
    |---|---|---|
    | T1 sweep (`t1-enqueue-sweep.mjs`) | Yes (t/1139) | It lands approved T1 trains. |
    | T0 sweep (`t0-enqueue-sweep.mjs`) | Yes (t/1149) | It lands T0 trains after the idle window. |
    | `infra-rearm-sweep.mjs` | No | It only re-arms a PR already enqueued that an infra failure ejected; the window would strand it for up to 12 h. |
    | A person or agent with `enqueue-pr.mjs` | No | An explicit urgent landing stays possible and is logged. |
    | `feat/`, `incident/`, `train/security`, `docs/weekly`, Dependabot | No | Not area trains. |
  - **A second train in the same area** is allowed only for a T2 change that must deploy in isolation. Its PR body carries a line `Isolation: <why>`, which names the reason it can't ride the open train. Incident PRs (`incident/*`) are exempt. `pr-budget-report.mjs` flags any area with 2+ open trains and doesn't count a train that carries the `Isolation:` line (t/889). It reports only and doesn't block.
  - Security fixes, whatever area they touch, ride `train/security-YYYYMMDD` (t/658, owner Security). They don't get their own PR.
  - `train/devops-YYYYMMDD`: `operations/devops`, `.github`, CI and gate scripts. Owner: DevOps Lead.
  - `train/server-YYYYMMDD`: `taxonomy-editor/src/server`, including `taxonomy-editor/src/server/community` (Community has no train of its own: `train/community-*` is not a vehicle, t/1568). Owner: TaxonomyServer.
  - `train/renderer-YYYYMMDD`: `taxonomy-editor/src/renderer` and the web build. Owner: Rosetta Stone.
    - `taxonomy-editor/src/main` (Electron main) also rides `train/renderer`, owner Rosetta Stone (TL ruling, t/735). It has no train of its own.
    - `workflow-app/` also rides `train/renderer`, owner AI Rosetta Stone (TL ruling, p/471#175). It has no train of its own.
  - `train/debate-YYYYMMDD`: `lib/debate` and `lib/ai-client`. Owner: Debate Engine.
  - `train/research-YYYYMMDD`: `research/**` (Comp-Linguist's scripts and analyses). Owner: Comp-Linguist.
  - `train/config-YYYYMMDD`: `ai-models.json` and the model-registry gate. Owner: AI Rosetta Stone.
  - `docs/weekly-YYYY-WW`: docs, AGENTS.md and guidance (the weekly docs train). Owners: Documentation and AI Rosetta Stone.
  - Other areas use the nearest train. When it's unclear, ask the TL.
- **No own PR.** A change that fits none of the three vehicles goes to the nearest area train; if it's unclear, ask the TL. Broken `main` is the TL's call, and the TL decides any exception in writing.
- **Experiment and throwaway PRs** don't go on this repo. They go to the sandbox repo (t/569, needs the PI).
- **Counting:** each `feat/` or `train/` PR counts as one PR, however many tickets it carries.
- **Moving commits onto a train (t/608, TL p/7#225).** Moving commits from a PR onto a train (or another PR) carries that PR's CI result. A commit from a PR with a red required check is not clean until the failure is fixed or shown to be unrelated, and that is said in the move comment. The train owner runs the full suite for the train's area before the train PR opens.

**A small change waits up to two hours for company (t/3038, D-259).** `enqueue-pr.mjs` refuses (`small_single_ticket_train`) when all of these hold: the branch is an area train other than `train/security`; it carries one ticket (counted from the body's ticket table (one inside a code block or a comment is an example and is ignored); without a table, from the title, the branch name and every top-level body bullet that starts with a ticket, such as `- **t/3314:**`; a ticket named later in a bullet, in prose, in a nested or numbered item, a code block or a comment does not count); it has under 400 changed lines, additions plus deletions, not counting generated files and lockfiles; and the PR was opened less than 2 hours ago. The refusal says when the PR may enqueue.

- **Exempt:** `incident/`, `feat/`, `docs/weekly`, Dependabot, and a train whose PR body has an `Urgency: <why>` line (the reason is logged).
- An approval does not lift the wait. A PR that was already queued and got ejected is not held again.
- If the size, age or ticket count can't be read, the enqueue is allowed with a WARN: the rule is about cost, not safety.
- **What to do:** ask for review when a second small ticket is on the train, or after 2 hours. A commit added later voids approvals. Don't grow a train past 3 tickets or 400 lines when the next ticket can wait for the next train.

**Monitor, not gate (t/655, PI correction 2026-11-25):**

- **The budget report** measures how many small tickets land paired. It is a prompt to look at why, not a refusal.
- **`enqueue-pr.mjs` has no minimum ticket count (t/656, #5533); its only count-based refusal is the two-hour wait above.** It otherwise checks the landing vehicle: an area train, a feature PR with 3+ tickets or 2+ owners, an incident PR for an open INCIDENT ticket, Dependabot, or docker/base-repin-*. Anything else is refused, and the refusal names the trains.
- **Add to an open PR before opening a new one.** If you already have an open PR in the same area that isn't queued, the change goes there.
- **Minimum size:** a non-urgent change under ~50 lines waits to be combined with your next change in the same area, or goes into the feature PR or the area train. Exempt as above.
- **No separate PRs for review nits or small follow-ups.** Fix review findings in the same PR; the reviewer re-stamps the delta only (`docs/review-routing.md` § Delta re-stamp). A follow-up that really needs its own change goes into your next substantive PR or the area train, never a standalone PR.
- **Docs edits go on the weekly docs train** (`docs/weekly-YYYY-WW`), as listed above. An urgent rule change, such as an incident, can still go alone with a TL go.
  - Overlay-only guidance (role AGENTS.md, playbooks, Interweave apps) never needs a main-repo PR: commit it with `ogit`.

## Data repo PRs (ai-triad-data, TL p/7#221)

The data repo has no merge queue or branch protection, so `enqueue-pr.mjs` does not apply to it. The author merges after the required approvals (Quality's recount, plus the PI's go for a corpus write, or the TL's approval under D-254) and green checks, pinned to the approved head with `gh pr merge <N> -R AI-Rosetta-Stone/ai-triad-data --squash --match-head-commit <sha>`. The never-`gh pr merge` rule applies to ai-triad-research only.

## Staging data repo PRs (ai-triad-data-staging, TL t/1199)

The staging data repo (`AI-Rosetta-Stone/ai-triad-data-staging`, the corpus the staging app reads) lands like the data repo: no merge queue, so `enqueue-pr.mjs` does not apply. **The reviewer App is not installed on this repo (t/1280), so a reviewer-App approval is impossible (it fails with "Could not resolve to a Repository"): the TL's approval is a PR comment that names the exact head SHA, the same stand-in idea as the sources repo section below (there it is Quality's verdict on the ticket; here it is the TL's comment on the PR), and any push after it voids it.** The author merges after the same approvals as ai-triad-data (the TL's approval at the head; a corpus write also needs the PI's go) and green checks, pinned to the approved head with `gh pr merge <N> -R AI-Rosetta-Stone/ai-triad-data-staging --squash --match-head-commit <40-hex sha>`. The guard hook allows exactly that form for this repo (`guard-merge.mjs`, overlay); an unpinned or short-sha merge is refused. Do not merge through the REST API to get around the hook. The never-`gh pr merge` rule applies to ai-triad-research only. **The base branch is `staging` (t/2035):** the app reads the `staging` branch, which is now the repo's default branch (switched 2026-12-11 19:02Z); open PRs against it (`--base staging`). `main` there is a frozen seed, never a target.

## Sources repo PRs (ai-triad-sources, TL t/652)

The sources repo has no merge queue, and the reviewer App isn't installed there, so neither `enqueue-pr.mjs` nor a reviewer-App approval applies. Quality's verdict on the ticket, naming the exact head SHA, stands in for the App approval. The author merges after that verdict and green checks, pinned to that head with `gh pr merge <N> -R AI-Rosetta-Stone/ai-triad-sources --squash --match-head-commit <sha>`. Any push after the verdict voids it: get a new verdict at the new head. The never-`gh pr merge` rule applies to ai-triad-research only.

## Diagnose a blocked PR (PRDoctor; TL p/7#350, PI-introduced)

PRDoctor tells you what a PR still needs before it can merge: which checks, reviews or gates are missing, the evidence, and the fix steps. Run it before you ask anyone why a PR is blocked.

```powershell
Import-Module C:\Users\jsnov\repos\PRDoctor\PRDoctor.psd1
Get-PRDiagnosis <N>                  # one PR in ai-triad-research
Get-PRDiagnosis <N> | Format-List    # adds the evidence and the fix steps
Get-PRDiagnosis <N> -Repo <owner>/<repo>   # another repo
```

Rules:
- **Read-only use.** Run `Get-PRDiagnosis` and read what it says. It changes nothing on the PR.
- **No `-PostComment`.** It posts the report as a PR comment, which is noise on a PR everyone reads.
- **No `-UseLLM` without the TL's go.** It sends log excerpts and the list of changed files to an external API.
- **Hands off `Update-PRFixKnowledge` and the `rules/` files.** They are the PI's.
- A finding is the tool's reading, not a verdict. The PR's own reviews and checks still decide (`docs/review-routing.md`, "Reading a PR's review state").

## PR-Flow Practice Rules

- **Merge promptly on green,** or record why not.
- **Self-check before you ask for review (t/2887, TL decision 2026-12-22, from t/2884).** At every tier, before the first review request:
  1. **Behaviour → test table in the PR body**, one row for each behaviour the PR promises and each `Ruling:` or `Decision:` condition in its tickets:

     | Behaviour or condition | Source | Test (file, name) |
     |---|---|---|
     | <what the PR now does> | <ticket or ruling comment> | <test file, test name> |

     No row's test cell may be blank: name the test, or write `Not tested: <why>` (a stated gap the reviewer can judge, never an empty cell). The Source cell is required too: it is how a reviewer sees that every `Ruling:` and `Decision:` line has a row. The question per row: if this behaviour were removed, which test goes red? A PR with no behaviour change (docs, a rename) writes `n/a: <why>` as its one row. `enqueue-pr` counts every `t/<N>` in every table of the body as a ticket of the PR (`ticketTableFacts`), so in a feature PR name a source ticket the PR does not land as `ticket 2885`, without the `t/`.
  2. **Mutation on the changed lines** of the changed files, where a mutation packet or tool exists for them, through `heavy-lock` (`node operations/devops/refactorer/verify.mjs <packet.json> --mutation`). State the survivors, or "none", in the body; where none exists, write `Mutants: none run (<reason>)`, the same closed form Quality uses. A survivor is a behaviour you can remove with every test green; add the test.
  3. **The `error-handling-auditor` on the diff**, not only at T1; fix every fallback that does not log a WARN.
  The review skills (`review-ts`, `review-py`, `review-ps`) carry the same three steps. Quality's `Mutants:` line (`docs/review-routing.md`) is the reviewer's own run, not a replacement for yours. Quality-TechLead agreed the table format (t/2887).
- **Worktrees (t/1592).** Each collaborator has one reusable worktree, `.worktrees/<collaborator-slug>` (for example `rosetta-stone-2`; parallel instances of a role each have their own), and at most 2. When your PR merges, delete its local branch and switch that worktree onto your next branch: `cd .worktrees/<slug> && git fetch origin && git switch -c <branch> origin/main`. Check the worktree exists before you chain `cd <worktree> && git ...` (a failed `cd` runs git in the shared checkout). Do not switch while the tree is dirty or the branch has unpushed commits. A second worktree is for a long job that must run beside the first; remove it when the job ends (`git worktree remove`, no `--force`, once its branch is merged or its work is pushed). The sweeps remove a worktree only when it is clean, pushed and idle over 3 days (and after a merged PR, only when it has also been idle over 24 h); a dirty or unpushed one is reported to its owner. The daily sweep also reports an agent that has more than 2 worktrees to the owner and the TL; it does not delete them while they are dirty, unpushed or recently used. Scratch lives under `C:\tmp\<slug>\<ticket>` and, once idle for 3 days, is reported and will expire unless a KEEP file (reason, owner, `until: YYYY-MM-DD`) is in it (t/1595; report-only until Security reads a would-delete list). Read data through the shared `AI_TRIAD_DATA_ROOT`; never copy the full data tree (t/1596; `operations/devops/New-ScratchDataWorktree.ps1` for a run that must write).
- **Delete your ticket branch on origin in the same step** (t/718): when your commits are on the train (or the PR merged), delete the branch you pushed for them, `git push origin --delete <branch>`, right after you delete the local branch. GitHub offers 'Compare & pull request' for every recently pushed branch that has no open PR, and every agent pushes as the same login, so a leftover ticket branch shows up as a PR that seems to be waiting for a click. Only your own branch, and only once its commits are on `main` or a merged train; never `backup/*`, `tags/*`, `incident/*`, `gh-readonly-queue/*` or a branch with an open or queued PR. The daily sweep's remote-branch pass (`remote-branch-report.mjs`, report only) lists what is left, branch by branch, in its log.
- **Arm auto-merge at PR creation** (`node operations/devops/enqueue-pr.mjs <owner>/<repo> <N>`, t/4740) for **T0** PRs. For **T1**, arm only after the reviewer's `Approved (<role>):` approval (App review or comment) is on the PR for the current head (t/4247). Arming means "done", so disarm (and dequeue, if queued) before pushing more.
  - **To re-run `t1-approval-guard` and `tier-check` by hand, post a PR comment containing `/recheck-guards`.** Any other new or edited comment re-runs them only if it carries a verdict (`Approved (<role>)`, `Changes requested`, `Design-exempt`, an SO clearing note), or carried one before the edit; status comments no longer do. Deleting any PR comment and dismissing a review always re-run them, so a withdrawn approval stops counting at once (a dismissal needs the PR branch to include that trigger: rebase onto `main` if it predates #5176).
  - Never arm consult-hold, joint-gv or draft PRs, or PRs whose base isn't `main`.
  - **A change request takes a queued or armed PR out of the queue** (t/3285, `dequeue-on-changes-request.yml`). Request changes with a **review**, which takes the PR out of the queue by itself. If you can only comment, also run `node operations/devops/disarm-pr.mjs <owner>/<repo> <N>`: a change request posted as a reviewer-App comment wakes no relay, so otherwise only the sweep backstop removes that PR, and it can be too late. A request made in the last seconds before the merge can lose. A PR comment asking to wait stops nothing: convert the PR to draft instead.
  - **User-facing UI changes** (any tier, T0 included) arm only after `Approved (Design):` or `Design-exempt (Design):` on the current head: see `docs/review-routing.md` § Design Gate (PI directive, t/4781).
  - **Backstop:** `enqueue-sweep.yml` enqueues any non-draft T0 PR on `main` once its required checks are green and nothing has been pushed for 15 minutes. If you will push more, open it as a draft; on a non-draft PR, `no-auto-enqueue` is allowed only on an area train with a body line `Children still to push: t/<N>`. **To dequeue a PR in order to push a fix, convert it to draft first; a non-draft train may use `no-auto-enqueue` only with the pending-child line above, and must add it before dequeueing** (t/4879: the sweep re-enqueued #4561 29s after a manual dequeue and it merged with the old head). The sweep now also holds a manually dequeued PR until a new head is pushed, but the label is the belt-and-braces; remove it when you re-enqueue.
  - **T1 backstop (t/73): enqueue is ON** (`T1_ENQUEUE: 'on'` in `enqueue-sweep.yml`, TL p/12#274; the guard nudge, `T1_NUDGE`, was retired in t/534 part A, so the sweep comments on nothing). The sweep's T1 step enqueues a non-draft T1 PR on `main`, with no idle window, once `t1-approval-guard` is `success` at the head, a reviewer-App `Approved (<role>):` **review** is bound to that head SHA (comment-only approvals are not auto-enqueued), all required checks are green, and it carries no `consult-hold`, `joint-gv` or `no-auto-enqueue` label, with the enqueue pinned to the approved head (an area train also follows the window rule above). From then on, if you mean to push after the approval, convert to draft first; use `no-auto-enqueue` only for a draft or an area train with a listed pending child as described above. If `t1-approval-guard` never evaluated an approved, green head (its run was lost), post any comment on the PR to make it run again. (t/2259: corrected; this bullet used to say both switches were off.)
- **Ping the reviewer in the same step (t/532).** Whoever opens or marks ready a **T1** PR pings the reviewer in that step, naming the PR, the ticket and the head SHA, unless the playbook names another reviewer. A ticket comment is not a request: it wakes no one (#5392 waited five hours on a comment).
- **Backup and archive work is never pushed to the repo (TL p/7#223; t/532).** The repo is public, and unreviewed code is not published. Write it to a local git bundle under `C:\tmp\c\worktree-archive\` and record the bundle path and head SHA on the ticket. Do not open a PR for it. Examples: `backup/t183-readonly-cache` (#5184) and `archive/t268-4953` (#5116) were opened as PRs and should have been local bundles.
- **Never skip the pre-push hook** (`AITRIAD_PREPUSH=skip` or equivalent) without the TL's go.
- **Holds:** the `consult-hold` label (T2 only) is the only hold. Draft state, hold comments and condition checklists are optional.
  - It clears with the Second Opinion's clearing comment, which checks each of its own conditions against the head;
  - or with the "SO did not review" note plus the human approval.
  - Adding `consult-hold` or `joint-gv` removes a PR from the queue, and the queue guards refuse any batch containing one.
- **Co-landing PRs** carry `joint-gv` until their joint review clears. Then each reviewer posts `Joint review cleared (<roles>): <head sha>` on every PR in the set, the owner removes `joint-gv`, and enqueues them back-to-back with heads pinned — later entries' groups include the earlier ones, so the set is tested together. If the PRs must land atomically, combine them into one PR instead; the queue can land one without the other. Cross-repo sets (e.g. a data-repo PR) keep their existing order; only `main` here is queued.
- **Approve via the reviewer App:** `Invoke-AsAgentApp -Role reviewer`, with the review body `Approved (<role>): …`. Never approve your own role's PR. It fails closed; procedure in `docs/agent-pr-approval.md`. The approval is a record, not a merge requirement. Ref §4.

## Epic Branches

- Child PRs target `epic/<name>`, never `main`.
- There is one shared epic → `main` PR.
- Review each child when it merges into the epic. Ref §5.
