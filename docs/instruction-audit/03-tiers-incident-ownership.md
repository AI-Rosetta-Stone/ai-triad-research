# Instruction audit, group 3: `docs/change-tiers.md`, `docs/incident-response.md`, `docs/ownership-exceptions.md` (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied. Owners: AI Rosetta Stone for the three files (resolve-owner); the Tech Lead confirms the rows marked **TL**. The three shortest of the eight rule documents (875, 498 and 485 words), audited together. Target models: all roles read them when they choose a tier, join an incident or edit a workflow. The diff at the end changes 8 lines in and 8 out (no net growth) and passes `git apply --check`. Method as group 1; safety rules and decision rights (the PI-only list, the delegations, the T2 approval path) are untouched.

## Findings

| # | File, where | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|---|
| C1 | change-tiers, intro | "This text moved out of the root file unchanged, to cut the instruction tokens every agent loads every session." | history as a rule | Origin, not instruction. Becomes "It is binding." | high |
| C2 | change-tiers, T2 | "One Second Opinion round (`main.engineering-second-opinion@ai-triad-research.orca.local`)" | stale fact | An Orca-era mail-style address; under Interweave a collaborator is addressed by id. Second-Opinion's id is in the org chart (`6034a135...`). | high |
| C3 | change-tiers, T2 | "An unreachable SO backend is an infra issue for Orca Support" | stale fact | Orca Support is not a collaborator now. **TL** says who owns that infra issue; DevOps proposed. | medium |
| C4 | change-tiers, intro rule | "enforced by the tier check (t/4103, advisory until promoted); until then the TL spot-checks" | stale fact | The tier-honesty rule is rule C of the required `merge-approval` check (`landing-vehicle.mjs`, `mergeApprovalSuccessAtHead`), so it is enforced and a PR with a wrong tier line cannot merge. **TL** confirms there is no remaining spot-check duty. | medium |
| C5 | change-tiers, T2 merge | "Merge pinned with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N>` (t/4740)." | duplicate that drifts | A second copy of the enqueue command, missing `--by` and the gate flag (audit 2 gives the full form in `pr-landing.md`, the one home). Now points there. | high |
| C6 | change-tiers, asks to the PI | "Asks to the PI go in one daily TL digest. Agents send each ask to the TL as one `PI-ASK:` message per ticket" | contradiction (by omission) | Root `AGENTS.md` also requires an item in the `decisions` app first ("No D-id, no ask", t/1702); this, the full rule, does not mention it. A reader of only this file would skip the step. | high |
| C7 | incident-response, intro | same "moved out of the root file unchanged" clause | history as a rule | As C1. | high |
| C8 | incident-response, fast lane | "One CI run creates 44 to 59 jobs against a limit of about 60" | stale fact (likely) | `ci.yml` now has about 37 jobs plus matrix legs; the number may no longer hold. No diff. **DevOps** to re-count. | low |
| C9 | incident-response, hotfix path | "`enqueue-pr` accepts it with no budget exemption. A Tech Lead or Security `budget-exempt:` review is only the fallback ..." | history (likely stale) | The PR budget stopped being a gate (t/655); the exemption path may be dead code. No diff. **DevOps** confirms before anyone deletes it. | low |
| C10 | ownership-exceptions, refactoring | "Refactorer may edit any role's source files ... they file a ticket for Refactorer." | stale fact | RefactorerComplex does the complexity-budget refactors under the same rule (root `AGENTS.md` F6, TL yes). | high |

## Kept as written

The tier definitions and the T0/T1/T2 examples, the "only the PI decides" list, the delegations (D-92, the $10 spend, UX polish), the four-part ask and its worked example (an example is context; it also shows the format better than the rule), "Incident remediation is an automated check, test or platform fix" (this audit's own rule: a prose rule needs a second occurrence, an owner and a review-by date), the prod hotfix path, the ownership table.

## Open observation for the skills group

`incident-response.md` points at `/tl-incident-response`, which exists in `.orca/skills` but is not among the 17 skills published to `.interweave/skills`: 19 of the 36 skills in `.orca/skills` (the four `tl-*`, four `pm-*`, three `cl-*`, three `diag-*`, two `devops-*`, `docs-onboarding`, `research-brief`, `design-review-workflow`) are not published. Whether those are available to their roles another way is for the skills group to find out.

## Proposed diff

```diff
diff --git a/docs/change-tiers.md b/docs/change-tiers.md
index 60bbeaed5..6d140e0a2 100644
--- a/docs/change-tiers.md
+++ b/docs/change-tiers.md
@@ -2,5 +2,5 @@
 
-The full rules behind root `AGENTS.md` → "Change Tiers and Decision Rights". This text moved out of the root file unchanged, to cut the instruction tokens every agent loads every session. It is still binding. Read it before you choose a tier, open a consult, apply or clear `consult-hold`, approve a T2 PR or raise an ask to the PI.
+The full rules behind root `AGENTS.md` → "Change Tiers and Decision Rights". It is binding. Read it before you choose a tier, open a consult, apply or clear `consult-hold`, approve a T2 PR or raise an ask to the PI.
 
-**Declare the tier in the PR body's first line: `Tier: T0`, `T1` or `T2`.** A PR touching a T2 path must declare T2. That is enforced by the tier check (t/4103, advisory until promoted); until then the TL spot-checks. When the tier is otherwise unclear, choose **T1**, not a consult.
+**Declare the tier in the PR body's first line: `Tier: T0`, `T1` or `T2`.** A PR touching a T2 path must declare T2. That is enforced by the tier-honesty rule of the required `merge-approval` check (t/4103). When the tier is otherwise unclear, choose **T1**, not a consult.
 
@@ -10,6 +10,6 @@ The full rules behind root `AGENTS.md` → "Change Tiers and Decision Rights". T
 - **T2 (the only consult class):** making a gate blocking, a breaking schema or data-shape change, auth or secrets, writes to production or corpus data, or anything that takes more than a sprint to undo.
-  - One Second Opinion round (`main.engineering-second-opinion@ai-triad-research.orca.local`), time-boxed to **2 hours**. Send the proposal, alternatives, what's at stake and the evidence; the reply is Recommendation / Key risks / Conditions / Dissent.
-  - **Silence never approves.** After the time-box, the PR goes to the T2 human approver marked "SO did not review", and the approver decides knowingly. An unreachable SO backend is an infra issue for Orca Support; it neither blocks nor waives.
+  - One Second Opinion round (the Second-Opinion collaborator, id `6034a135-da1c-4ac3-bca7-4c2c61a962d7`), time-boxed to **2 hours**. Send the proposal, alternatives, what's at stake and the evidence; the reply is Recommendation / Key risks / Conditions / Dissent.
+  - **Silence never approves.** After the time-box, the PR goes to the T2 human approver marked "SO did not review", and the approver decides knowingly. An unreachable SO backend is an infra issue for DevOps; it neither blocks nor waives.
   - Conditions name the files they edit **and the files their logic depends on**. A new head needs re-confirmation only if it touches one of those.
-  - Apply the **`consult-hold` label** (the required context `consult-hold-guard` enforces it for every merge path) and a one-line comment naming the open conditions. Human approval is required: the PI, or the TL when the SO has cleared the exact head (t/4096#58). SO dissent or no SO review → the PI. Merge pinned with `node operations/devops/enqueue-pr.mjs <owner>/<repo> <N>` (t/4740).
+  - Apply the **`consult-hold` label** (the required context `consult-hold-guard` enforces it for every merge path) and a one-line comment naming the open conditions. Human approval is required: the PI, or the TL when the SO has cleared the exact head (t/4096#58). SO dissent or no SO review → the PI. Merge pinned with `enqueue-pr.mjs` as `docs/pr-landing.md` gives it (t/4740).
 - **Incident remediation is an automated check, test or platform fix.** A new prose rule needs a second occurrence, an owner and a review-by date.
@@ -32,3 +32,3 @@ Everything else is decided by the owning role, or the TL if roles disagree, and
 
-**Asks to the PI** go in one daily TL digest. Agents send each ask to the TL as one `PI-ASK:` message per ticket (t/1057). Every ask and every digest item has four parts, and the TL returns an ask that is missing one:
+**Asks to the PI** go in one daily TL digest. Agents send each ask to the TL as one `PI-ASK:` message per ticket (t/1057). Every ask is also an item in the `decisions` app, added before you ask: no D-id, no ask (root `AGENTS.md`, t/1702). Every ask and every digest item has four parts, and the TL returns an ask that is missing one:
 1. **What's needed:** the decision, precisely and concisely, in plain words.
diff --git a/docs/incident-response.md b/docs/incident-response.md
index 790661d38..4f8e98c0d 100644
--- a/docs/incident-response.md
+++ b/docs/incident-response.md
@@ -2,3 +2,3 @@
 
-The full rules behind root `AGENTS.md` → "Incident Response". This text moved out of the root file unchanged, to cut the instruction tokens every agent loads every session. It is still binding. Read it when you join an incident, diagnose a production or CI failure, or file or close a follow-up. Rationale: `docs/agent-rules-reference.md` (Ref §7).
+The full rules behind root `AGENTS.md` → "Incident Response". It is binding. Read it when you join an incident, diagnose a production or CI failure, or file or close a follow-up. Rationale: `docs/agent-rules-reference.md` (Ref §7).
 
diff --git a/docs/ownership-exceptions.md b/docs/ownership-exceptions.md
index 40198e5f2..7ca926c4b 100644
--- a/docs/ownership-exceptions.md
+++ b/docs/ownership-exceptions.md
@@ -32,2 +32,2 @@ Rulings by the TL (p/7#131, recorded on t/220). To change a row, get a TL ruling
 
-Refactorer may edit any role's source files, but only for behaviour-preserving refactors (complexity, duplication, structure, naming, dead code). Ownership doesn't move: `resolve-owner` still names the owner, and the owner is a required reviewer on every Refactorer PR that touches their files. A change in behaviour, contract or schema is not a refactor and stays with the owner. Other roles don't do standalone refactors; they file a ticket for Refactorer.
+Refactorer and RefactorerComplex (complexity-budget refactors) may edit any role's source files, but only for behaviour-preserving refactors (complexity, duplication, structure, naming, dead code). Ownership doesn't move: `resolve-owner` still names the owner, and the owner is a required reviewer on every Refactorer PR that touches their files. A change in behaviour, contract or schema is not a refactor and stays with the owner. Other roles don't do standalone refactors; they file a ticket for Refactorer or RefactorerComplex.
```
