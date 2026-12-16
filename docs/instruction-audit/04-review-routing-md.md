# Instruction audit, group 4: `docs/review-routing.md` (t/2234, Phase 1)

Author: AI Rosetta Stone. Proposal only: nothing is applied. Owner of the file: AI Rosetta Stone (`resolve-owner`); the Technical Lead owns the routing rules in it and confirms the rows marked **TL**; Design confirms R3. Audited at origin/main after the D-179 and pilot additions (#7485, #7488). Target models: all roles, since every reviewer and author reads it (Quality mostly: it has no instruction file of its own, t/2273#2). The diff at the end changes 5 lines in and 6 out and passes `git apply --check`. Safety rules and decision rights are untouched; where a row touches one (R4), it is flagged and not changed.

## Findings

| # | Where | Quoted text | Class | Why it no longer fits | Confidence |
|---|---|---|---|---|---|
| R1 | Header | "**Owner:** Technical Lead / **Last updated:** 2026-10-15" | stale fact | `resolve-owner` names AI Rosetta Stone for the file (t/2270), it was edited on 12-15, and a "last updated" line is a date that is stale the next time anyone edits. Proposed: owner line names both, date line dropped (git has the date). **TL** confirms the split. | medium |
| R2 | Top (missing) | (none) | missing guidance | A new section fails CI's t/868 walk test (`operations/devops/review-routing-walk.test.mjs`) until it is listed there; #7485 failed once on exactly this and cost a disarm and two re-stamps. One bold line at the top says so. | high |
| R3 | Design Gate, hold label and enforcement lines | "**Hold label (until `design-review-guard` is required):** ... The author applies `no-auto-enqueue` at PR creation ..." and "**Enforcement:** `design-review-guard` (t/4782) ... becomes a required context after its warn-only period (T2, PI flips branch protection)." | stale fact and contradiction | The next bullet, "Rule D (t/751, t/752)", says merge-approval, enqueue-pr and the sweeps already enforce the Design gate at every tier, so the interim label advice and the "becomes required later" promise are history. Worse, they tell authors to put `no-auto-enqueue` on every UI PR, while the pilot's unexplained-hold reminder (t/2268, `Held:` line) will flag a label with no reason. Proposed: delete both lines. **Design and TL** confirm rule D is the whole enforcement. | high |
| R4 | Design Gate, turnaround line | "If Design is unavailable, the TL may grant a time-boxed exemption with a recorded reason." | contradiction (decision right) | Earlier in the same section, "Only Design grants an exemption", and rule D repeats it. One of the two is wrong. A decision right: flagged, no diff. **TL** (with Design) decides which holds. | high |
| R5 | Review Queue Mechanics, step 1 | "Transition the ticket to \"In Review\" status." | stale fact | The tickets app's statuses are `Open`, `InProgress`, `Done`, `Cancelled` (its manual); no "In Review" exists, so step 1 cannot be done. Proposed: comment the design and keep it InProgress. **TL** confirms the rest of the queue mechanics (reassign to the reviewer, reviewer reassigns back) is still how it is done. | high |
| R6 | Routing, Quality-TechLead paragraph | "A Sage instance was named \"Quality-Sage\" until 2026-11-30, and five review requests went to Sage that way." | history as a rule | The rule is "never address the reviewer by the name Quality"; the count and date are incident detail. Shortened to its reason. | medium |
| R7 | Second Opinion clearance | "Until the cut-over below, SO records that clearance as a PR comment. After it, ..." and the "Cut-over (TL t/962#4)" bullet (`SO_REVIEW_FROM` 2026-12-03) | history as a rule | The cut-over date has passed; the intro still narrates a before and after. No diff here: if no T2 PR created before 12-03 is still open, the intro sentence can say only "SO records it as a reviewer-App review" and the cut-over bullet can go to `agent-rules-reference.md`. **TL and Second Opinion** confirm. | medium |
| R8 | Pilot section | "Review pilot, 2026-12-16 to 2026-12-30" | dated rule | A rule with an end date becomes history on 12-30. t/2235 decides keep, change or drop; the section needs an owner action at day 14 (remove it, or rewrite it without the dates). No diff; a reminder on t/2270's follow-up. | high |
| R9 | Carry-over and Requires lines | one 330-word paragraph | formatting | It is an exact description of a gate, so its content is right; as one paragraph a reviewer cannot find the two things they need (the `Carry-over: allowed` line and the strong request words). Splitting it into three bullets is a pure reformat; deferred to apply time, no diff. | low |
| R10 | Async Review | "agents MAY implement first without waiting for design approval" | possibly unused | I could not find from the sessions whether the section is still used; the rule needs no design approval wait in the current process. Flagged, no diff. **TL**. | low |

## Kept as written

The routing lists (who goes to Quality or the TL), the tier-line rule, the meta-doc accuracy skim, the delta re-stamp steps, "Reading a PR's review state (no assumptions)" (a rule against a failure that still happens), the Second Opinion mechanics, and the pilot section itself (checked against t/2272#2 to #4, t/2273#2 and t/2274#2).

## Proposed diff

```diff
diff --git a/docs/review-routing.md b/docs/review-routing.md
index 629cdb2f2..8db0c8cab 100644
--- a/docs/review-routing.md
+++ b/docs/review-routing.md
@@ -3,4 +3,3 @@
 **Status:** Canonical (shared)
-**Owner:** Technical Lead
-**Last updated:** 2026-10-15
+**Owner:** AI Rosetta Stone (the document, `resolve-owner`); the Technical Lead owns the routing rules in it
 
@@ -8,2 +7,4 @@ Full mechanics for how implementation reviews are routed, queued, and handled in
 
+**Adding, renaming or removing a section here needs a matching entry in `operations/devops/review-routing-walk.test.mjs` (t/868); that test fails in CI otherwise.**
+
 **Read a PR's review state from the PR and never assume it; the rules are in "Reading a PR's review state (no assumptions)" below (t/819).**
@@ -14,3 +15,3 @@ To reduce the review queue bottleneck, the Quality reviewer handles routine impl
 
-**The Quality reviewer is Quality-TechLead, collaborator id `28ee1e30-b8a6-42b9-a908-7267533913b6`** (t/858). Send review pings to that id and assign review tickets to it. Never address the reviewer by the name "Quality". A Sage instance was named "Quality-Sage" until 2026-11-30, and five review requests went to Sage that way.
+**The Quality reviewer is Quality-TechLead, collaborator id `28ee1e30-b8a6-42b9-a908-7267533913b6`** (t/858). Send review pings to that id and assign review tickets to it. Never address the reviewer by the name "Quality": review requests once went to a Sage instance named "Quality-Sage" that way.
 
@@ -43,5 +44,3 @@ Design's review is a **gate** for user-facing changes, on top of the tier's own
 - **Who counts as the tier's review (t/739):** A T1 or T2 approval counts only from a T1 reviewer role: Quality, Tech Lead or Security (`T1_REVIEWER_ROLES` in `operations/devops/t1-approval-guard-predicate.mjs`). `Approved (Design):` is the Design gate and never counts as the T1 review. The branch owner's own role never counts.
-- **Hold label (until `design-review-guard` is required):** the T0 enqueue sweep can't read comments and re-enqueues any green T0 PR, and dequeuing doesn't stop it (#4410 merged over "Changes requested", t/4781#2). The author applies `no-auto-enqueue` at PR creation, and Design re-applies it with any `Changes requested (Design):`. Remove it only after Design passes the current head.
 - **Checklist and evidence standard:** `docs/design-review.md` (t/4783). Turnaround target: 4 working hours. If Design is unavailable, the TL may grant a time-boxed exemption with a recorded reason.
-- **Enforcement:** `design-review-guard` (t/4782) reports pass/fail on every PR; it becomes a required context after its warn-only period (T2, PI flips branch protection).
 - **Rule D (t/751, t/752):** a user-facing change needs the Design role's reviewer-App `Approved (Design):` or `Design-exempt (Design): <reason>` at the head, at every tier. A comment counts only if it was posted after the head's push. merge-approval, enqueue-pr and the sweeps all enforce it through one helper, `operations/devops/design-gate.mjs`. Design's approval is not the T1 review, and Quality's approval is not Design's. The exemption is never a line in the PR body.
@@ -151,3 +150,3 @@ When a worker posts a design and routes it for Quality review, they must do **th
 
-1. **Transition the ticket to "In Review"** status.
+1. **Comment the design on the ticket and keep it `InProgress`** (a ticket's status is `Open`, `InProgress`, `Done` or `Cancelled`; there is no "In Review").
 2. **Reassign the ticket to the Quality instance receiving the review** (Quality-TechLead, assignee `28ee1e30-b8a6-42b9-a908-7267533913b6`, or round-robin if more Quality instances exist). This is the queue: the tickets app's `list` with `assignee` set to the Quality instance's id returns only tickets assigned to it.
```
