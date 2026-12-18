# Instruction audit, group 12: the 19 role-level skills (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied. These are the skills published per role (each role folder's own `.interweave/skills`), not the 17 team-level skills of groups 10 and 11. They are 19 files and about 5,600 words in eight folders: Tech Lead (4), Design (1), Documentation (1), Project Manager (4), DevOps (2), Diagnostics (3), Collaborator (1), Computational Linguist (3). All were read in full. The source of each is `.orca/skills/<name>/SKILL.md` in the overlay; a change is committed there and published with `node .interweave/tools/sync-skills.mjs` (t/1098). Each owner applies their own rows after the PI's roles decision (t/2235).

The checks behind the findings: the ticket statuses are those in the tickets manual (`Open`, `InProgress`, `Done`, `Cancelled`); the agent definitions are the three in `.claude/agents` (`code-reviewer`, `error-handling-auditor`, `test-writer`); the named AITriad cmdlets and docs were looked up on `origin/main`. I ran none of the commands the skills quote.

## Findings that repeat

- **K-A. Orca tool calls.** `list_tickets(...)`, `get_instance_status()`, `list_feedback_rules`, `get_feedback_rule`, `manage_skill`: none exists in an Interweave session. A step that opens with a call the agent does not have is skipped or improvised. Three skills carry them: `tl-session-start`, `pm-status-report` and `diag-session-start`.
- **K-B. Statuses and fields that do not exist.** `In Review`, `Backlog`, `Todo`, `status_name`, `status_category`, "tickets tagged `prompt`": the tickets app has four statuses and no tags. A checklist built on them returns nothing and reads as "all clear".
- **K-C. Subagents and tools that do not resolve.** `architecture-reviewer`, `dependency-auditor`, `performance-reviewer` (not in `.claude/agents`); `electron-mcp` (rejected, t/644#3; see group 11 G1); "check email" (no email tool).
- **K-D. "Update your AGENTS.md with their responses"** in the four `*-onboarding` skills. An agent rewriting its own instruction file from a first-session chat is the opposite of the audit's direction (one home per rule, edits through the owner and the overlay).

## 1. Tech Lead (`engineering/tech-lead/.interweave/skills`)

| # | Skill | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|---|
| T-1 | `tl-session-start` | "Check tickets: `list_tickets(all: false, limit: 500, sort: \"priority\")`" | Orca call (K-A) | The tickets app is `tix list` or `tickets list {status, assignee}`; there is no `priority`. | high |
| T-2 | `tl-session-start` | "Scan for stalled reviews: ... filter client-side for `status_name == \"In Review\"` ... Do NOT use the `status_category` filter" | nonexistent status (K-B) | There is no `In Review` status, so this scan is permanently empty. The stalled-review signal now lives in PR review state (`docs/review-routing.md`) and in the ticket-nudge waits (`Waits-on: pr#N approved <role>`, t/2349). | high |
| T-3 | `tl-session-start` | "Check email: read inbox for technical questions, review requests, escalations." | no tool (K-C) | There is no email. Pings arrive as chat; `chat recent` is the equivalent. | high |
| T-4 | `tl-session-start` | the long step 5, "Open-PR triage (t/1992)", with the 2026-07-30 sample ("25 open PRs, 19 dependabot"), a `gh pr list ... --jq` one-liner and two caveats | history in an instruction; partly stale | About 350 of the file's 534 words. The `strict: false` caveat is still true (checked today: `strict` is false), but the stale-base check is what the merge queue does, and `Get-PRDiagnosis <N>` (root AGENTS.md) is the supported diagnosis. Keep the three states that need action (NO-CHECKS, GATE-MISSING for hours, FAILURE) as one sentence each and point to `Get-PRDiagnosis` and `docs/pr-landing.md`. | medium |
| T-5 | `tl-session-start` | (missing) | gap | The new stall rules (t/2349) add a line the Tech Lead is told to read at session start: `ticket-nudge owed {collaborator}` for decisions owed, and the stuck list. It is the Tech Lead's own line to add (design E, `engineering/tech-lead/design/stall-prevention.md`). | high |
| T-6 | `tl-onboarding` | "Your tools: architecture-reviewer sub-agent for code review, HLD template" and "Update your AGENTS.md with their responses." | K-C, K-D | The three agent definitions are `code-reviewer`, `error-handling-auditor`, `test-writer`. | high |
| T-7 | `tl-incident-response` | "Notify Sage with failure/fix details for `docs/LessonsLearned.md` tracking." | probably stale | Sage still exists as a role; `docs/incident-response.md` is the incident home. Check that the Sage step still matches it (that doc is owner-confirmed, group 3). | low |
| T-8 | `tl-uat-triage` | (the three questions) | fine | Short, specific, used once (t/2232). No change. | |

## 2. Design (`design-review-workflow`, 1,222 words)

| # | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|
| G-1 | "Verify the implementation matches the spec: use electron-mcp screenshots or direct app inspection." and the fallback "**Electron, if electron-mcp is disconnected:** drive the built app with Playwright ..." | rejected tool (K-C) | The harness is `/electron-capture` (launches only its own instance, Design evidence is its stated purpose). The fallback paragraph (a free port, `--strictPort`, `npm run build:main`) is the manual version of what the harness does. | high |
| G-2 | the per-theme contrast and phone-width sections (about 800 words, with the t/4574 story) | good content, one history clause | The checks are specific and measurable: keep. The t/4574 narrative (about 60 words) can go to the reference doc; the measuring scripts stay. | medium |

Proposed diff (owner: Design): replace "electron-mcp screenshots" with "a `/electron-capture` scenario"; delete the "Electron, if electron-mcp is disconnected" bullet; keep the Hosted bullet.

## 3. Documentation (`docs-onboarding`) and Project Manager (4 skills)

| # | Skill | Quoted text | Class | Why | Confidence |
|---|---|---|---|---|---|
| M-1 | `pm-status-report` | "call `get_instance_status()` on the assignee" | Orca call (K-A) | No such tool. `ListAgents` lists collaborators; a ticket's `updatedAt` is the activity signal (it is what ticket-nudge uses). | high |
| M-2 | `pm-weekly-sweep` | "Backlog tickets whose gate condition has been met? Move to Todo", "tickets In Review >3 days" | nonexistent statuses (K-B) | Replace with the live equivalents: `BACKLOG:`-titled tickets (ticket-nudge's parked marker), and PRs awaiting a review. | high |
| M-3 | `pm-sprint-monitor` | "Sprint Progress Monitor ... Enable when you dispatch ... Disable only when ..." and "tickets newly moved to In Review" | a reminder that may not exist; nonexistent status | Interweave reminders exist, but no such reminder is configured for the role (not checked). The Project Manager role has had no Claude session in four weeks (t/2232#11), so this skill may simply be unused; the Tech Lead decides whether the role is kept (t/2235). | medium |
| M-4 | `pm-onboarding`, `docs-onboarding` | "Update your AGENTS.md accordingly" | K-D | As above. | high |

## 4. DevOps (`devops-health-checks`, `devops-onboarding`)

| # | Quoted text | Class | Why | Confidence |
|---|---|---|---|---|
| D-1 | "Spawn `dependency-auditor` ... Spawn `performance-reviewer`" | missing agents (K-C) | Neither is in `.claude/agents`. The dependency check is `docs/security/dependency-policy.md` plus `pnpm audit` (I ran it today on t/2337); there is no performance reviewer. | high |
| D-2 | `sh operations/devops/check-shared-node-modules.sh` | fine | The script exists on `origin/main`. Keep. | |
| D-3 | `devops-onboarding` | "Update your AGENTS.md accordingly." | K-D | | high |

## 5. Diagnostics (`diag-diagnose`, `diag-post-diagnosis-reflection`, `diag-session-start`)

| # | Skill | Quoted text | Class | Why | Confidence |
|---|---|---|---|---|---|
| X-1 | `diag-session-start` | step 6, "Zero-fire feedback rule audit. Call `list_feedback_rules(enabled: true)` ... `get_feedback_rule(name)`" | Orca call; the system is gone (K-A) | There is no feedback-rule system under Interweave (root AGENTS.md, TL ruling t/1098#3). Delete the step (about 200 words). | high |
| X-2 | `diag-session-start` | step 7, "NLI gate first-live-fire confirmation (t/4596, closed 2026-11-04) ... remove this step (via `manage_skill`) ... No hits, 30+ days since 2026-11-04: ping the Tech Lead ... then remove this step" | expired temporary step | The step carries its own deadline: it is 42 days since 2026-11-04. By its own rule it should have been removed and the Tech Lead pinged. `manage_skill` does not exist; removal is an edit to the source. | high |
| X-3 | `diag-session-start` | steps 1 to 5 (`gh run list`, `Test-TaxEditorHealth`, `az containerapp revision list`, `Test-AIBackendQuota`) | fine, checked | The cmdlets `Test-TaxEditorHealth`, `Test-AIBackendQuota` and `Get-TaxEditorServerLogs` exist on `origin/main`. Keep. | high |
| X-4 | `diag-post-diagnosis-reflection` | the five questions; the PowerShell collaborator id | fine | The id `73fad27e-...` is current. | |
| X-5 | `diag-diagnose` | "mirrors root AGENTS.md Incident Response, t/3089" | fine | | |

## 6. Collaborator and Computational Linguist

| # | Skill | Quoted text | Class | Why | Confidence |
|---|---|---|---|---|---|
| C-1 | `cl-session-start` | "Open ticket scan: Check tickets tagged `prompt`, `nlp`, `ontology`, or `cl-review`." | nonexistent field (K-B) | Tickets have no tags. Use `tix list {query: "prompt"}` or the assignee filter. | medium |
| C-2 | `cl-situation-audit`, `cl-regression-diagnostic`, `research-brief` | (calibration metrics, replication gate, the brief template) | fine | Specific, measurable, and owned by the role that runs them; I did not check the metric names against `calibrationLogger.ts`. No change proposed. | |

## Proposed diffs for the clear cases

```diff
--- a/engineering/tech-lead/.orca/skills/tl-session-start/SKILL.md
-1. Check tickets: `list_tickets(all: false, limit: 500, sort: "priority")` — what's assigned to you? ...
+1. Check tickets: `tix list {assignee: <your id>}` for what is assigned to you; skip Done and Cancelled. Read `ticket-nudge owed {collaborator: <your id>}` for decisions owed (t/2349).
-2. Scan for stalled reviews: `list_tickets(all: true ...)` ... `status_name == "In Review"` ...
+2. Scan for stalled reviews: open PRs with no Approved review at the head (`docs/review-routing.md`); `Get-PRDiagnosis <N>` says why one is blocked.
-3. Check email: read inbox ...
+3. Read `chat recent` for pings since your last session.
```

```diff
--- a/operations/diagnostics/.orca/skills/diag-session-start/SKILL.md
-6. **Zero-fire feedback rule audit.** ... (the whole step)
-7. **NLI gate first-live-fire confirmation ...** (the whole step)
```

```diff
--- a/engineering/design/.orca/skills/design-review-workflow/SKILL.md
-1. Verify the implementation matches the spec — use electron-mcp screenshots or direct app inspection.
+1. Verify the implementation matches the spec: run an `/electron-capture` scenario, or inspect the app directly.
-- **Electron, if electron-mcp is disconnected:** ... (the whole bullet)
```

```diff
--- a/operations/devops/.orca/skills/devops-health-checks/SKILL.md
-- Spawn `dependency-auditor` for periodic dependency audits ...
-- Spawn `performance-reviewer` to check for performance regressions.
+- Dependency audit: `pnpm audit` on `origin/main` and the policy in `docs/security/dependency-policy.md`.
```

The `pm-*`, `docs-onboarding` and `tl-onboarding` edits are one line each (the Orca call, the status, the agent name, or K-D) and follow the same shape; I did not write them out because the Tech Lead decides first whether the Project Manager and Documentation roles are kept (t/2235).

## What this group shows (plan question 1, and the new rules)

Role-level skills are where the Orca vocabulary survived longest, because each is read by one role and only that role notices. The same finding lands in three layers: a status or tool name is copied into the skill, the tool changes, and nothing connects them. A mechanical check would catch most of K-A to K-C: a lint that scans every `SKILL.md` for a banned-name list (`list_tickets`, `get_instance_status`, `manage_skill`, `list_feedback_rules`, `In Review`, `electron-mcp`) and for `.claude/agents` names that do not exist. `skill-drift-check` already walks every published skill, so it is the natural home for it (a proposal, not built).

## What I did not do

I did not check the calibration metric names in the CL skills (C-2), whether a Sprint Progress Monitor reminder exists (M-3), or the Sage step (T-7); those are marked low or medium. I did not draft diffs for the `pm-*`, `docs-onboarding` and `tl-onboarding` rows. Remaining in t/2234: the other ~25 role files (group 9 covered six), the three structural questions at the end of the last report, and the apply step.

## Correction (2026-12-17, t/2234#82)

K-D, M-4 and D-3 say four `*-onboarding` skills tell the agent to update its own AGENTS.md. At the overlay HEAD only `tl-onboarding` and `pm-onboarding` do. `docs-onboarding` never had the line (Documentation was right, p/276#40), and `devops-onboarding` no longer has it (DevOps Lead applied D-3). Read K-D as covering those two skills.
