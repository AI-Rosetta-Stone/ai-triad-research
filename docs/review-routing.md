# Review Routing & Queue Mechanics

**Status:** Canonical (shared)
**Owner:** Technical Lead
**Last updated:** 2026-10-15

Full mechanics for how implementation reviews are routed, queued, and handled in the multi-agent fleet. The Tech Lead AGENTS.md keeps only the one-line load-bearing routing rule inline and points here for the detail.

**Read a PR's review state from the PR and never assume it; the rules are in "Reading a PR's review state (no assumptions)" below (t/819).**

## Review Routing — Quality (TL) vs Main (TL)

To reduce the review queue bottleneck, the Quality reviewer handles routine implementation reviews. Route directly to Main (TL) only when escalation criteria are met.

**The Quality reviewer is Quality-TechLead, collaborator id `28ee1e30-b8a6-42b9-a908-7267533913b6`** (t/858). Send review pings to that id and assign review tickets to it. Never address the reviewer by the name "Quality". A Sage instance was named "Quality-Sage" until 2026-11-30, and five review requests went to Sage that way.

As of 2026-11-30 it is the **only** Quality instance. For the current set, run the org-chart app's `collaborators` command on this local team and take the non-Main collaborators of the Tech Lead role. If more Quality instances are added, assign round-robin or pick the one with the shortest queue; they share the same scope and escalation rules.

**Route to Quality-TechLead:**
- Single-role implementation ticket (all changes within one scope)
- Follows an existing pattern (CRUD endpoint, bridge method, PS cmdlet, test addition, UI-only renderer change)
- No new cross-role interfaces introduced
- No data model changes (taxonomy schema, debate output shape, organization model)
- No auth/security surface changes

**Route to Main (TL) — or Quality reviewer escalates here:**
- Novel architecture (no existing pattern playbook covers it)
- New cross-role interface or shared type changes
- Data model or schema changes
- Auth gate or security surface changes
- ADR creation or amendment
- Conflict between agents requiring arbitration
- Quality reviewer pings Main (TL) when a review exceeds their scope

## Design Gate — User-Facing Changes (PI directive 2026-11-02, t/4781)

Design's review is a **gate** for user-facing changes, on top of the tier's own review.

- **User-facing:** the PR changes non-test `.tsx` or `.css` under `taxonomy-editor/src/renderer/**` or `summary-viewer/src/**`; user-visible copy (`lib/electron-shared/introCopy.ts`); or `index.html` / public share pages. Test-, fixture- and type-only changes are not.
- **Author:** attach before/after screenshots or a short recording from the running app (plus the hosted view for a web surface) and ping Design by collaborator id (`b3036a9f-409f-454c-9d90-42b3bffeb192`) with the PR number.
- **Passes the gate:** Design posts, through the reviewer App **on the current head**, either `Approved (Design): …` or `Design-exempt (Design): <reason>` (no visible change). **Only Design grants an exemption.** A new push needs Design again.
- **Arming:** a user-facing PR arms only after Design passes it, **even at T0**. A user-facing T1 needs both Quality's and Design's approvals.
- **Who counts as the tier's review (t/739):** A T1 or T2 approval counts only from a T1 reviewer role: Quality, Tech Lead or Security (`T1_REVIEWER_ROLES` in `operations/devops/t1-approval-guard-predicate.mjs`). `Approved (Design):` is the Design gate and never counts as the T1 review. The branch owner's own role never counts. A declared T2 additionally needs a Second Opinion **and** a Tech Lead approval at the head (t/2578): rule B fails a T2 PR that carries only one T1-role approval (its SO slot also accepts the documented `Approved (PI via ticket): <sha> t/N#M` form at head, t/439#6), and tier-check applies `consult-hold` automatically for declared and forced T2.
- **Hold label (until `design-review-guard` is required):** the T0 enqueue sweep can't read comments and re-enqueues any green T0 PR, and dequeuing doesn't stop it (#4410 merged over "Changes requested", t/4781#2). The author applies `no-auto-enqueue` at PR creation, and Design re-applies it with any `Changes requested (Design):`. Remove it only after Design passes the current head.
- **Checklist and evidence standard:** `docs/design-review.md` (t/4783). Turnaround target: 4 working hours. If Design is unavailable, the TL may grant a time-boxed exemption with a recorded reason.
- **Enforcement:** `design-review-guard` (t/4782) reports pass/fail on every PR; it becomes a required context after its warn-only period (T2, PI flips branch protection).
- **Rule D (t/751, t/752):** a user-facing change needs the Design role's reviewer-App `Approved (Design):` or `Design-exempt (Design): <reason>` at the head, at every tier. A comment counts only if it was posted after the head's push. merge-approval, enqueue-pr and the sweeps all enforce it through one helper, `operations/devops/design-gate.mjs`. Design's approval is not the T1 review, and Quality's approval is not Design's. The exemption is never a line in the PR body.
- **Design-gated paths outside the renderer (t/752#2):** `entrySummaries.ts`, `factCheckFinding.ts`, `factCheckValidator.ts`, `synthesisOrder.ts`, `synthesisPipeline.ts`, `synthesisPhases.ts`, `inquirySynthesis.ts`, `explorationSummary.ts`, `debateExport.ts`, `formatters.ts`, `types/synthesis.ts`, and the renderer's `shared/factCheckFormat.ts` (the one explicitly listed .ts file there, at taxonomy-editor/src/renderer/hooks/useDebateStore/shared/factCheckFormat.ts). These decide what a screen or an export shows. Exempt: tests, `*.generated.ts`, `exp-*` files and context builders (`context.ts`, `taxonomyContext.ts`, `vocabularyContext.ts`, `embedTexts.ts`). The code list is `design-review-scope.mjs`.

**Prompt files are not Design-gated (t/2881, Design agreed in t/2881#2), so they are not in the list above:** `lib/debate/prompts.ts`, `lib/debate/argumentNetwork/prompts.ts`, `lib/debate/prompts/**` and the renderer's `useDebateStore/shared/prompts.ts`. They are text sent to the model, which Comp-Linguist reviews; in 14 PRs since 2026-11-26 Design answered `Design-exempt` every time and never approved or requested a change. A PR whose only gated files are these needs no Design line.

**Caution, kept on the author (TL p/9#2330):** if you add a NEW string to a prompt file that a screen will draw verbatim (a label the UI copies from it), the change needs Design's review even though the gate no longer asks. This is about new verbatim screen strings; existing catalogue titles and descriptions are covered by the next point. Ask Design yourself, and move that string out of the prompt path into a gated file so the gate sees it from then on.

**A renderer `.ts` file is not automatically gated** (TL p/9#2333). The gate covers a renderer file by type (`.tsx` or `.css` under the renderer) and by one named exact path, `useDebateStore/shared/factCheckFormat.ts` (in the list above); no other `.ts` file under `useDebateStore` is gated, though a `.tsx` or `.css` file there is, like any renderer file. Two more cases are not renderer-specific: an `index.html` at any path, and `lib/electron-shared/introCopy.ts`, which is outside the renderer. Any other renderer `.ts` is not gated. That includes the prompt viewer's catalogue, `taxonomy-editor/src/renderer/data/promptCatalog.ts`, which is not gated and is not to be. When you change a Prompts panel title or description there, ask Design yourself; the gate will not.

## PR Body Tier Line (t/751)

A PR body with no `Tier:` first line is treated as **T1** by the guard and merge-approval, and `enqueue-pr` refuses it outright. Only a Dependabot PR is exempt, and only when every commit is verified, authored by `dependabot[bot]` and committed by `web-flow`. A lockfile-healed Dependabot PR is not exempt and needs a T1 review.

## Meta-Doc Accuracy Skim — LessonsLearned / AGENTS.md PRs (t/3362, audit G4)

Meta-role output (Sage LessonsLearned batches, Documentation AGENTS.md edits) previously landed
with no second reader — and a wrong "lesson" propagates into every future session's context.

**Rule:** any PR that changes `LessonsLearned.md` or any `AGENTS.md` gets a **Quality-instance
skim before merge**, scoped to **accuracy of the recorded pattern** — does the entry correctly
describe the incident/behavior it cites, and is the prescribed rule the right generalization?
Style, tone, and formatting are explicitly out of scope.

- Route to Quality-TechLead (`28ee1e30-b8a6-42b9-a908-7267533913b6`), the same as routine reviews.
- The skim is a fast gate (target: same working session), sized to a read-and-confirm, not a
  design review. A finding routes back to the author; Main (TL) arbitrates disputes.
- **Sage batch flow:** to avoid stalling batch landings, Sage may open the batch PR and request
  the skim in parallel with CI — the skim must land as an approving comment before merge, but
  nothing blocks batch *preparation*. Batches with only previously-skimmed, re-worded entries
  may note that and take an expedited confirm.

## Delta re-stamp (t/397, PI-approved 2026-11-11)

An approval binds to a head, so any push after approval needs a new stamp. When that push is **delta-only**, the reviewer re-stamps against the delta, not the whole PR. A delta-only push is a lockfile refresh, a comment or test-name change, or a fix the reviewer asked for. This is what makes fixing review findings in the same PR cheap (`docs/pr-landing.md` § PR Budget and Batching).

0. **Opening or marking ready a T1 PR:** the author pings the reviewer in the same step, naming the PR, the ticket and the head SHA (t/532). A ticket comment does not wake the reviewer.
1. **The author** pushes, verifies the new head (`gh pr view <N> --json headRefOid`), and pings the reviewer with:
   - the approved head and the new head;
   - `git diff --stat <approved-head>..<new-head>`;
   - one line on what changed and why.
2. **The reviewer** reads only `git diff <approved-head>..<new-head>`. If it is delta-only and correct, they post `Approved (<role>):` at the new head, saying in the body that it's a delta re-stamp from `<approved-head>`.
3. **Not delta-only** (new behaviour, new files, or a rebase that changed the code under review): the reviewer says so and does a full review. A rebase with no content change counts as delta-only when `git range-diff` shows no change in the PR's own commits; the author pastes that output.

## Carry-over and Requires lines in an approval (t/2058, t/2079)

**Carry-over.** A reviewer-App approval at an earlier head counts at the current head when the merge-approval gate PROVES the delta since it touches only test files (computed from the PR's commit list and the compare API; the delta must be ancestry-clean, have no merge commit, fewer than 100 files, only added or modified files that are tests, no gate file, no workflow, no .github file, no test of a gate script, no baseline, snapshot or golden data, no mutation packet (`*.mutation-packet.json`, in tests/mutation-packets/ or beside its source: it decides which lines get mutated, so the reviewer must read a change to it)). To let an approval carry, put a line that is exactly `Carry-over: allowed` in the review body; without it the body must be free of request words (please, must, need, until, unless, fix, change, add, remove, before, once, still, after, if ...). Strong request words (please, must, need, until, unless, blocker, conditional, pending, should, require ...) block a carry even with the line. A Second Opinion clearance, a CHANGES_REQUESTED or dismissed review, and another reviewer's stamp never carry: each role still needs its own approval at the head. The merge-approval check summary records each carry (`Approval carry-over: ...`); nothing reads that line back. **For a reviewer:** end an unconditional approval with `Carry-over: allowed`, and keep strong request words (please, must, need, until, unless, blocker, conditional, pending, should) out of an approval body that may carry. A line `Requires: <role>[, <role>...]` (the Requires parser's roles, joined by comma, `;`, `&` or `and`) is a stamp-only sentence and does not block carry; the named roles still need their own stamps at the head (t/2108).

**Requires.** A line that starts with `Requires:` in an `Approved (Tech Lead)` review at the head, for example `Requires: Quality` or `Requires: Quality, Security`, makes each named role's own approval at the SAME head a condition: merge-approval, enqueue-pr and the T1 sweep refuse until it is there, and name the missing role. Put a role condition on its OWN line (the line must start with `Requires:`); keep any non-role condition in prose (a sentence, not a Requires line). A role the gate does not know (anything but Quality, Security, Design, Tech Lead; Second Opinion is named but left to consult-hold-guard) makes the check refuse, so do not write other words after `Requires:`. A `Requires:` line in the PR DESCRIPTION is enforced the same way at any tier, T0 included, with the same role list and grammar as the line in a Tech Lead approval (D-179, t/2257).

## Review pilot, 2026-12-16 to 2026-12-30 (D-177, D-179; t/2271, t/2272, t/2273, t/2274)

A two-week pilot of the review rules below; its figures decide whether they stay (day 7 is 12-23, day 14 is 12-30). It ends on 2026-12-30.

**One reviewer.** A change whose every path is a test file or test fixture (as the gate's `isTestPath` judges it), and a docs-train PR (`docs/weekly-*`, prose only), takes ONE reviewer, Quality or the Tech Lead, not both. **Excluded, with their usual reviewers:** gate files and gate tests, `.github/`, `deploy/azure/` (bicep), `taxonomy-editor/src/server/ai/`, auth and security paths, data and schema changes, and anything T2. A second approval on an in-scope change is asked for only with a `Requires: <role>` line in the PR description (enforced at any tier, see Requires above); reviewers do not add a second stamp unasked.

**Renderer-only changes** (widened before the start, TL t/2272#3): a change whose every **non-test** path is under `taxonomy-editor/src/renderer/**` or `summary-viewer/src/renderer/**` (test files, as `isTestPath` judges them, may be added wherever they live without leaving the class) also takes one reviewer, Quality, with the Design gate unchanged. Excluded from this class, which keep the Tech Lead: any change to the bridge or API surface (`*bridge*`, `preload*`, `src/types/**`, `api-types`), to `lib/`, or to main or server code. An author may still ask for the Tech Lead with `Requires: Tech Lead`. The pilot counts escapes in this class separately (`Escaped:` lines on t/2271); if one is caught, the widening is reversed at day 7.

**Authors** declare the tier the written definition gives (`docs/change-tiers.md`) and never raise it to get a review. To get Quality's check on a T0 change, write `Requires: Quality` on its own line in the PR description.

**A blocking finding** is a `CHANGES_REQUESTED` review through the reviewer App whose first line is `Changes requested (<Role>): [<kind>] <the finding>`, where `<kind>` is exactly one of `[defect]`, `[test-gap]`, `[design]` or `[docs]`, lowercase. It holds the queue at every tier. Non-blocking notes, and Second Opinion's deploy-time conditions, are not findings and carry no kind.

**One review per round (t/2890, TL decision 2026-12-22, from t/2884).** 48 of 153 commits pushed after a first review were same-ticket follow-ups to findings that arrived one at a time, mostly in chat. Each one moved the head and voided every approval. So:
1. **Read the whole PR before you send anything.** Do not post a finding the moment you see it.
2. **Every blocking finding goes in one `Changes requested (<Role>): [<kind>] <the finding>` review.** The body lists them all, one numbered finding each, each with its own `[<kind>]` and, where it has one, the file and line; the first line carries the first finding in the form above. Non-blocking notes go in the same review, labelled non-blocking, or on the ticket. A finding sent in chat is not a finding: the author fixes only what the review lists.
3. **A finding first seen at a later head says why it was not visible earlier** (a path the earlier head did not touch, a test that only fails after the fix, a ruling that came later). If it was simply missed, say so; a missed finding is still sent, in the next review.
4. **The author fixes everything in one push**, says where each finding is fixed (commit or file and line), then asks for the next round. They do not push per finding.

**Quality's `Mutants:` line.** Every Quality review body, approvals and change requests alike, carries one line, on its own, in this closed format (before any `Carry-over: allowed` line): `Mutants: <tried> tried, <survived> survived`, or `Mutants: none run (<reason>)`. A survivor is a mutant the tests did not kill at that head. Do not type the area: the counting script takes it from the changed files (TypeScript, PowerShell, Python, other). A parenthetical after the counts is allowed; the script reads `tried`, `survived` and, when present, the number before the word `equivalent` (`Mutants: 19 tried, 5 survived (2 equivalent, 3 optional pins)`: gaps found are survivors less equivalents), and ignores the rest. Counts are per review, not cumulative: on a re-stamp the line counts only the mutants run on the delta (`Mutants: 1 tried, 0 survived (this delta; 29 earlier)`), and the script sums a change's lines. A review without the line is counted as such, not guessed.

## Second Opinion clearance is a reviewer-App review (t/439, TL t/439#4)

A T2 PR needs a Second Opinion (SO) round, and `consult-hold` stays on until SO clears the exact head. Until the cut-over below, SO records that clearance as a PR comment. After it, SO records it as a reviewer-App review, which carries the commit it was made on, so any push voids it.

- **Wording.** The review body starts `Approved (Second Opinion): <full 40-hex head sha>`. The sha must equal the PR head. A review at an older head doesn't count.
- **Verdict mapping.** `APPROVED` means Proceed or Proceed with conditions; the conditions are named in the body and stay on `consult-hold`. `CHANGES_REQUESTED` means Do not proceed. A plain comment, including "Need more information", is not a clearance.
- **Delta re-stamp.** A push after the clearance needs a new review at the new head, in the form of "Delta re-stamp" above. Expect more than one SO review on a PR.
- **What it is used for.** Only `consult-hold-guard` reads it, from its own roles list. It is never the T1 or T2 approval and is not in `T1_REVIEWER_ROLES`. The Tech Lead still approves every T2.
- **Scope.** The research repo only. `ai-triad-sources` and `ai-triad-data` have no reviewer App (`docs/pr-landing.md`), so SO clearances there stay comments.
- **Known gap.** Every role shares one App identity, so the guard checks that a review labelled `Second Opinion` exists at the head, not who wrote it. That is the same strength as every other role. A dedicated Second Opinion App, trusted by login alone, is a later PI credential decision.
- **If SO can't submit.** When the App token can't be minted, SO says so and does not fall back to a comment (`docs/agent-pr-approval.md`).
- **Cut-over (TL t/962#4).** The guard enforces the Second Opinion review only on T2 PRs created on or after 2026-12-03T00:00:00Z (the constant `SO_REVIEW_FROM`). A T2 PR created before that keeps its comment-only clearance until it merges, and the guard never turns it red. No re-stamp as a review is required for it.
- **SO did not review in 2 hours (TL t/439#6).** The PI approves on the ticket, where Interweave records a human author. The TL then posts a reviewer-App review `Approved (PI via ticket): <full 40-hex head sha> t/N#M`, citing that ticket comment. `consult-hold-guard` accepts either this form or an `Approved (Second Opinion): <sha>` review at the current head, and checks only the format and the head sha. The ticket comment is the evidence, and the TL is accountable for citing a real one. Neither form is ever a T1 or T2 approval.
- **Which verdict wins (TL t/962#4).** The latest verdict at the PR's current head decides. A PI-via-ticket review posted after a Second Opinion `CHANGES_REQUESTED` is the PI's ruling on that dissent and clears it; Second Opinion dissent already goes to the PI under `docs/change-tiers.md`. A Second Opinion block posted after a PI-via-ticket review reopens it.

## Reading a PR's review state (no assumptions)

PI request (2026-11-27, t/819). A report said "an older Changes requested review ... I did not confirm who posted it, and I assumed Debate Engine's fixes address it." That is an assumption presented as a status. A review state is read from the PR; it is never inferred.

1. **List every review from the PR itself** (`gh api repos/<owner>/<repo>/pulls/<N>/reviews`): reviewer login and role, state, commit SHA, and whether that SHA is the current head. Quote it; do not paraphrase from memory.
2. **A review at an older head is "at an older head", not "stale",** until you have read it. Then say what it asked for, who posted it, and for each point either the commit that addresses it (verified in the diff) or "not addressed".
3. **A `CHANGES_REQUESTED` review stays open** until its author has withdrawn it, dismissed it or approved at a later head, or you have verified each point is resolved and say so. Never write that a requested change is "probably" or "presumably" addressed. merge-approval enforces this at EVERY tier (t/2254): an outstanding reviewer-App `CHANGES_REQUESTED` fails the check on a T0, a Dependabot-exempt, a T1, a T2 and a gate-file PR alike, and only a LATER approval from the SAME role (or a dismissal) clears it; another role's approval does not.
4. **Do not write "I assumed", "probably" or "should be" for a fact you could read.** Either verify it, or list it under "Unverified" with the one person to ask and what you asked.
5. **A report ends with three lists:** reviews at the current head (who, state); reviews at older heads (who, state, resolved or not); and the Unverified list.

## Async Review (implement-then-review)

For **low-risk tickets** — single-scope, no new public API, no data model changes, follows a known pattern — agents MAY implement first without waiting for design approval, then submit to a Quality reviewer after the verify gate passes. This lets the agent pick up their next ticket while review is in flight.

**Low-risk qualify criteria (all must be true):**
- All changes within agent's own scope
- No new exports, bridge methods, cmdlets, or REST endpoints
- No schema or data model changes
- No auth surface changes
- Verify gate passes on committed code

**How to use async review:**
1. Begin implementation, noting in the ticket: "Using async review — low-risk criteria met."
2. Commit code, run verify gate, note SHA.
3. Ping the Quality reviewer by id (`28ee1e30-b8a6-42b9-a908-7267533913b6`) with the ticket key.
4. Pick up next ticket. If reviewer requests changes, fix before that ticket's Done transition.

Agents must NOT use async review for novel architecture, cross-scope work, or anything a self-cert playbook explicitly excludes.

## Review Queue Mechanics (required for all design reviews)

When a worker posts a design and routes it for Quality review, they must do **three things** — not just ping:

1. **Transition the ticket to "In Review"** status.
2. **Reassign the ticket to the Quality instance receiving the review** (Quality-TechLead, assignee `28ee1e30-b8a6-42b9-a908-7267533913b6`, or round-robin if more Quality instances exist). This is the queue: the tickets app's `list` with `assignee` set to the Quality instance's id returns only tickets assigned to it.
3. **Ping** that same id with the ticket ref.

Quality instance on receiving a review:
- Picks it up with the tickets app's `list` filtered to its own id at session start (standard queue check).
- Posts review comment on the ticket.
- **Reassigns the ticket back to the worker** and pings them.

**Why this matters:** without reassignment, Quality instances have an invisible queue and no mechanism to notice stalled reviews. A ping can be missed when a session context expires; a ticket assigned to you cannot.
