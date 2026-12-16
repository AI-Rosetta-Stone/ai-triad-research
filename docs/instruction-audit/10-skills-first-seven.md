# Instruction audit, group 10: the seven most-used team-level skills (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied. The skills are `data-mutation`, `electron-capture`, `review-prose`, `review-ps`, `land-from-worktree`, `review-ts` and `review-py`, in the order of Phase 0's invocation counts (t/2232). Method as in group 1: each finding quotes the text, classes it, says why it no longer fits, and gives a confidence. The sources are `.orca/skills/<name>/SKILL.md`; a change is made there, committed to the overlay with `ogit add -f`, and published with `node .interweave/tools/sync-skills.mjs` (t/1098). `electron-capture` is mine to change; the others' owners apply their own rows (data-mutation: the Tech Lead authored v1.3; land-from-worktree: DevOps Lead; review-ps: PowerShell; review-ts and review-py: Quality).

The ten remaining team-level skills (the `add-*` playbooks, `smoke-ui`, `triage-flight-recorder`, `trivial-change`, `skill-drift-check`, `add-ai-backend`) are group 11.

## Findings that repeat

- **S-A. Incident and version history inside the instruction.** `data-mutation` carries a 120-word `## Status` changelog and about 14 parentheticals naming Orca-era tickets (`t/3375`, `t/3893`, `t/4836`, `t/4908`, `G6`); `land-from-worktree` does the same with `t/3714`, `t/3736`, `t/4731`, `t/4768`, `t/4815`. An agent cannot follow a reason it cannot look up (those ticket numbers belong to the retired system), and the words cost every invocation: `land-from-worktree` is 2,948 words, `data-mutation` 1,790. One home per rule: the incident story goes to `docs/agent-rules-reference.md`; the skill keeps the rule and one clause of why. High.
- **S-B. A rule restated that a doc owns.** `land-from-worktree`'s "Failure modes" section (about 800 words) restates `docs/pr-landing.md` and root AGENTS.md. Two copies drift; the skill's copy already has (S-C below). High.

## 1. `data-mutation` (1,790 words)

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| D1 | "`C:<TAB>mp<your-slug><TAB><N>data`" (the scratch path in "Where the write runs") | corrupted text | The source has a literal TAB where `\t` was meant (`C:\tmp\<slug>\<N>data`), so the path as published is not a path. The same defect is in `electron-capture` (E1). Checked with `grep -c $'\t'`: these two files only. | high |
| D2 | Element 1's two sub-bullets, "Where the record lives (t/397 ... PI-approved 2026-11-11)" and "Live since t/399 ... Keep the record in main only for a change made before that CI was live" | duplicate | They say the same thing twice (the record lives in ai-triad-data); the second restates the first as a status. One sentence. | high |
| D3 | The `## Status` section (v1.1 to v1.6) | history in an instruction | Changelog; `git log` has it. | high |
| D4 | "Comment your claim (instance/job id + the exact scope)" | stale fact | "instance" is Orca wording; Interweave has the collaborator id and the ticket. | medium |
| D5 | Parentheticals `(t/3375: ...)`, `(t/3893: ...)`, `(t/4836: ...)` ten times | history (S-A) | Keep the rule; move the stories to the reference doc. About 250 words. | medium |
| D6 | "`Write-PovTaxonomyFile`", "`tests/Write-PovTaxonomyFile.Tests.ps1`", "8a ... `scripts/build-evidence-index.py`" | names that may have moved | Not checked in this pass; PowerShell (owner of 8a) confirms they resolve. | low |

Proposed diff (D1 to D3; D4 and D5 are the owner's edit with the same shape):

```diff
--- a/.orca/skills/data-mutation/SKILL.md
+++ b/.orca/skills/data-mutation/SKILL.md
@@ element 1
-   - **Where the record lives (t/397, PR-reduction plan D, PI-approved 2026-11-11):** once the data repo's CI validates freeze records (t/399), the frozen list and the apply evidence go into **ai-triad-data**, ... only the record's home moves. The apply script itself stays in main and changes rarely.
-   - **Live since t/399 (proven on real runs, t/399#15):** the ai-triad-data CI validates freeze records on main, so a freeze record may live in the ai-triad-data repo, validated by its CI, instead of a code-repo PR. Keep the record in main only for a change made before that CI was live.
+   - **Where the record lives:** in **ai-triad-data**, in the same commit or data-repo PR that performs the write, under `data-mutations/<ticket>/`: `frozen_*.json` with `ticket`, `go` (the authorization comment ref), `sha256` of the sorted targets and `targets`, plus `apply-evidence.md`. Its CI validates the record. No main-repo PR is needed for it. The apply script stays in main.
@@ "Where the write runs"
-`C:<TAB>mp<your-slug><TAB><N>data`
+`C:\tmp\<your-slug>\<N>data`
@@ the end
-## Status
-v1.6 — ... Refs: t/3364 (G6), ...
```

## 2. `electron-capture` (683 words; mine)

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| E1 | "`C:<TAB>mp<your-slug><TAB><N>`" (condition 3) | corrupted text | As D1. | high |
| E2 | "the harness will refuse it once t/1373 merges" | stale fact | t/1373 is Done (merged 12-06, #6099): the harness refuses now. | high |
| E3 | "Known gap, a follow-up on t/743 ... (Quality, t/467#84)" | unverified status | A follow-up ticket reference with no state; confirm it is still a gap or drop the paragraph. Not checked here. | low |
| E4 | "Owner of the harness: Rosetta Stone (renderer). Owner of this skill: AI Rosetta Stone." | fine | Kept. | |

Proposed diff (mine, applied on the PI's go with group 11):

```diff
-- Build first: run `npm run build` in the tree you launch (for `--dev` also `npm run dev:vite`); an unbuilt tree puts an Electron error dialog on the PI's screen, and the harness will refuse it once t/1373 merges.
+- Build first: run `npm run build` in the tree you launch (for `--dev` also `npm run dev:vite`); an unbuilt tree puts an Electron error dialog on the PI's screen, and the harness refuses it (exit 2).
-   tree or sits inside any git checkout ... Put the copy under `C:<TAB>mp<your-slug><TAB><N>` so ...
+   tree or sits inside any git checkout ... Put the copy under `C:\tmp\<your-slug>\<N>` so ...
```

## 3. `review-prose` (453 words)

| # | Quoted text | Class | Why | Confidence |
|---|---|---|---|---|
| P1 | The skill's own title, "Review Prose — De-Artifact Authored Documents" | violates itself | Threshold for em-dashes is 0; the title has one. | high |
| P2 | "adapted from `research/comp-linguist/docs/de-artifacting-proposal.md`, t/328" | unverified path | Confirm the file exists; `t/328` is an Orca number. | low |

No other change: it is short, specific and measurable. Diff: replace the em-dash in the title with a colon-free form ("Review Prose: ..." is itself a hinge, so "Review prose for voice tells").

## 4. `review-ps` (461 words)

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| S1 | "`Invoke-Pester ./tests/` passes (373+ tests, 0 failures)" and the Final Gate `Invoke-Pester ./tests/ -Output Minimal` | stale fact and a rule conflict | The repo has 645 `*.Tests.ps1` files under `tests/`; "373+" is wrong by a wide margin. And the root rule is that full test suites run through `node operations/devops/heavy-lock.mjs run -- <command>` (one heavy run machine-wide); the Final Gate says to run the whole suite bare. Pester 5.7.1 is also the pinned version. | high |
| S2 | "Default model is `gemini-3.5-flash-lite`" | restated source of truth | `ai-models.json` is the single source (root AGENTS.md). The model exists there today, but a copy of the default goes stale at the next registry refresh. Replace with "default model comes from `ai-models.json`". | medium |
| S3 | "`$ErrorActionPreference = 'Stop'` in cmdlets that need it" with "Prefer recovery (retry, fallback, partial results) over failure" | conflict with root rule | Root: "Log every fallback with a WARN". The checklist says prefer fallback and never says to log it. Add "and log each fallback with a WARN". | medium |

Proposed diff (owner: PowerShell):

```diff
-- [ ] `Invoke-Pester ./tests/` passes (373+ tests, 0 failures)
+- [ ] The Pester files for your cmdlets pass (Pester 5.7.1)
-- [ ] Default model is `gemini-3.5-flash-lite`
+- [ ] The default model comes from `ai-models.json`, not a literal in the code
-- [ ] Prefer recovery (retry, fallback, partial results) over failure
+- [ ] Prefer recovery (retry, fallback, partial results) over failure, and log each fallback with a `WARN`
 ## Final Gate
 ```powershell
-Invoke-Pester ./tests/ -Output Minimal
+# the full suite is a heavy run: node operations/devops/heavy-lock.mjs run -- pwsh -c "Invoke-Pester ./tests/ -Output Minimal"
 Test-ModuleManifest -Path ./scripts/AITriad/AITriad.psd1
```

## 5. `land-from-worktree` (2,948 words, 85 lines)

I fixed two contradictions in this skill earlier (t/2230); these are what remains.

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| L1 | "There is **no required review** (the fleet is one GitHub identity, so no one could approve their own PR)." | stale fact | True of GitHub's own review rule (`required_pull_request_reviews` is null), but the merge-approval check requires approvals by tier (`docs/review-routing.md`; `enqueue-pr.mjs` "checks the approvals"). An agent reading this sentence concludes it needs none. | high |
| L2 | "`gh pr create --base main --head <branch> --fill`" | rule conflict | A PR body must begin `Tier: T0\|T1\|T2` (root AGENTS.md); `--fill` writes the commit message. Replace with `--body-file` and say the first line. | high |
| L3 | "Open a PR and self-merge (the convention ...)" and "Enqueue pinned" | wording | "Self-merge" reads as a direct merge; the next bullets say enqueue. One term: "enqueue". | medium |
| L4 | `## Failure modes this procedure prevents` (13 bullets, about 800 words) | duplicate (S-B) | Each bullet restates a rule already in step 1 to 8, `docs/pr-landing.md` or root AGENTS.md. | high |
| L5 | `> **Workflow mode (t/3632).** ... In direct mode you may commit on main` | unused branch | Mode is `worktree` and the default; the direct-mode paragraph is read on every invocation. Keep one sentence naming the file. | medium |
| L6 | "## Hotfix / owner-directed exception" (the `enforce_admins` toggle, `Invoke-ContextSwapRetrigger.ps1`, a runbook) | rule owned elsewhere | The incident path is `docs/incident-response.md`; check that the runbook paths named still exist before keeping any. | medium |
| L7 | Step 3, "copy ONLY your changed files from the shared tree" | contradicts the rest | Steps 1 and 4 say work in your worktree; nobody should be changing files in the shared tree. | medium |

Proposed shape (DevOps Lead owns the skill): cut L4 and L6 to pointers (about 1,000 words out), fix L1 and L2 in place, and leave steps 1 to 8 otherwise untouched. A full diff needs the DevOps Lead's read of which failure modes are still live; I did not draft one beyond L1 and L2:

```diff
-There is **no required review** (the fleet is one GitHub identity, so no one could approve their own PR).
+GitHub's own review rule is off (one identity cannot approve its own PR), but the merge-approval check requires the approvals your tier needs (`docs/review-routing.md`); `enqueue-pr.mjs` checks them.
-   - `gh pr create --base main --head <branch> --fill`
+   - `gh pr create --base main --head <branch> --title "<ticket>: <what>" --body-file <file>`; the body's first line is `Tier: T0`, `T1` or `T2`.
```

## 6. `review-ts` (157 words) and `review-py` (169 words)

Both point to a guide in `docs/CodeReview/` (both guides exist) and list its sections. No findings that need a diff. One note: each lists the guide's headings, which will drift as the guide changes; the instruction "check against all applicable sections of the guide" already says the same, so the lists could go. Low; Quality's call.

## Structural question this group bears on (plan question 1)

The three layers (root file, rule documents, skills) each carry the landing and incident rules. For landing: `docs/pr-landing.md` is the home, root AGENTS.md carries the always-on subset, and `land-from-worktree` should be the **procedure only** (the numbered steps), with no rule text of its own. That is the cut L4 and L6 make. For data writes the same split applies: `data-mutation` is the procedure; its incident history goes to the reference doc.

## What I did not do

I did not read the other ten team-level skills or the role-level skills (group 11). I did not run any of the quoted commands (the `ai-models.json` model, the Pester file count and the branch-protection field were read, not exercised). D6 and E3 and P2 are unverified paths and are marked low.
