// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/537: the PURE verdict behind the `merge-approval` check run. merge-approval-run.mjs fetches
// the facts from the GitHub API and posts the result with the ai-triad-merge-approval App;
// .github/workflows/merge-approval.yml runs both from a checkout of the DEFAULT BRANCH only, so
// a PR can never change the rules it is judged by. This file makes no network call and reads no
// file: every fact comes in as an argument, so the whole decision is unit-testable.
//
// RULES (each PR must pass all three; a group passes only if every PR in it passes):
//   A. gate files. A change to a workflow, composite action, .github/ci data or a gate script
//      (isGateFile) needs a reviewer-App APPROVED review bound to the head whose body starts
//      `Approved (Tech Lead):` or `Approved (Security):` (gateFileChangeVerdict decides it, with
//      that review passed as the override). The branch owner's own role does not count (same
//      owner-slug heuristic as t1-approval-guard). A change list cut short at the API cap fails. Any
//      outstanding changes-request (latestRoleVerdicts, gate mode) also fails it: a second
//      reader's approval does not stand while another reader still objects.
//   B. T1/T2 approval. A PR declaring `Tier: T1` or `Tier: T2` (parseTier) must pass evaluateT1ApprovalGuard.
//   B (t/751). A body with no `Tier:` line is T1, unless it is a Dependabot PR with every commit verified
//      and from an allowlisted bot (dependabotExemption). Only a declared T0 needs no approval.
//   B (t/2578). A DECLARED T2 PR additionally needs an SO-slot approval -- a Second Opinion approval,
//      or the documented PI-via-ticket form (`Approved (PI via ticket): <sha> t/N#M`, which
//      consult-hold-guard accepts at head; change-tiers.md "Silence never approves" sends a
//      time-boxed or dissenting T2 to the T2 human approver) -- AND a Tech Lead approval at the head
//      (#7888 merged on a Security approval alone); T1/T0 still need any one T1 role.
//   D (t/752). Design gate: a user-facing change needs Design's reviewer-App verdict at the head (design-gate.mjs).
//   C. tier honesty. tier-check's R1 path floor (evaluateR1Only) and R3's breaking-schema floor,
//      from main's .github/ci/tier-paths.json, must not require a higher tier than declared.
//
// WHO COUNTS (B, and the changes-request part of A):
//   - Approvals: only reviews from the reviewer App, bound to the head by commit_id. The App's
//     approval COMMENTS do not approve here. A comment is not bound to a commit, so the predicate
//     binds it with `lastPushAt`, and the only cheap source for that is the head commit's
//     committer date, which the PR author sets (git commit --date). A back-dated commit would make
//     an old approval comment count for new code. So this module passes a far-future lastPushAt:
//     every comment is "before the push", which keeps an App comment able to BLOCK (a request is
//     sticky across pushes) and to clear its own role's block, but never to satisfy the gate.
//   - Comments: only the reviewer App's (the allowlist is exactly REVIEWER_APP_REST_LOGIN). The
//     shared `jpsnover` login and every other account are dropped, because on a public repo anyone
//     can write `Approved (Security):` in a comment.
//   - Reviews: the reviewer App's, plus reviews from accounts with write-level association
//     (OWNER, MEMBER, COLLABORATOR). The predicate never counts a human review as an approval
//     (source 'human-review'), so the humans are passed only so their CHANGES_REQUESTED blocks.
//     Reviews from other accounts are dropped so a drive-by account cannot block a PR.
//
// OUTPUT: { conclusion: 'success' | 'failure', title, summary }. Never neutral, never skipped: a
// neutral conclusion satisfies a required check on GitHub. Any missing or malformed input is a
// failure that names the field.

import { REVIEWER_APP_REST_LOGIN, gateFileChangeVerdict, isGateFile } from './gate-file-change.mjs';
import { carryRecordLines, carryRefusedLines } from './approval-carry-over.mjs';
import { requiresRefusalText, requiresVerdict } from './role-review-verdicts.mjs';
import {
  T1_REVIEWER_ROLES, canonicalRole, evaluateT1ApprovalGuard, latestRoleVerdicts, normalizeRole, ownerSlugFromBranch, parseTier,
} from './t1-approval-guard-predicate.mjs';
import { designGateVerdict, shownPaths } from './design-gate.mjs';
import { checkR3, evaluateR1Only, extractSchemaChange, extractTier } from './tier-check-predicate.mjs';

export const CHECK_NAME = 'merge-approval';

/** Comment authors whose comments are read at all. Exactly the reviewer App. */
export const COMMENT_AUTHOR_ALLOWLIST = Object.freeze([REVIEWER_APP_REST_LOGIN]);

/** Review author associations whose CHANGES_REQUESTED blocks (their approvals never count). */
export const BLOCKING_REVIEW_ASSOCIATIONS = Object.freeze(['OWNER', 'MEMBER', 'COLLABORATOR']);

// Later than any real push, so no comment is "after the push" (see WHO COUNTS above).
const FAR_FUTURE_PUSH = '9999-12-31T23:59:59Z';

const SHA_RE = /^[0-9a-f]{40}$/;
const GATE_APPROVAL_RE = /^Approved \((Tech Lead|Security)\):/;
// The documented PI path for a T2: change-tiers.md "Silence never approves" sends a time-boxed or
// dissenting T2 to the T2 human approver, and consult-hold-guard accepts this review form at head
// (t/439#6, t/962). Rule B's SO slot accepts it, head-bound like every other approval (SO p/136#296).
const PI_VIA_TICKET_ROLE_RE = /^PI via ticket$/i;

const short = (sha) => String(sha ?? '').slice(0, 9);
const pass = (detail) => ({ ok: true, detail });
const fail = (detail) => ({ ok: false, detail });

/** PURE. Names every missing or malformed field of one PR's input; [] when the input is usable. */
export function inputProblems(pr) {
  if (!pr || typeof pr !== 'object') return ['the PR input is missing'];
  const p = [];
  if (!Number.isInteger(pr.number) || pr.number <= 0) p.push('number');
  if (typeof pr.headSha !== 'string' || !SHA_RE.test(pr.headSha)) p.push('headSha');
  if (typeof pr.body !== 'string') p.push('body');
  if (typeof pr.headRefName !== 'string' || !pr.headRefName) p.push('headRefName');
  if (!Array.isArray(pr.files) || pr.files.some((f) => typeof f?.filename !== 'string' || !f.filename)) p.push('files');
  if (typeof pr.filesTruncated !== 'boolean') p.push('filesTruncated');
  if (!Array.isArray(pr.scriptsGatePaths)) p.push('scriptsGatePaths');   // t/559: package.json paths whose scripts changed or were unreadable
  if (!Array.isArray(pr.reviews)) p.push('reviews');
  if (!Array.isArray(pr.comments)) p.push('comments');
  if (!Array.isArray(pr.labels)) p.push('labels');
  return p;
}

/** PURE. Both names of every changed file (a rename away from a protected path still counts). */
export function changedPaths(files) {
  return files.flatMap((f) => (typeof f.previous_filename === 'string' && f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]));
}

/** PURE. The reviews the predicate sees, in its shape: the reviewer App plus write-level humans. */
export function predicateReviews(reviews, reviewerLogin = REVIEWER_APP_REST_LOGIN) {
  return reviews
    .filter((r) => r?.user?.login === reviewerLogin || BLOCKING_REVIEW_ASSOCIATIONS.includes(r?.author_association))
    .map((r) => ({ state: r.state, submittedAt: r.submitted_at, login: r.user?.login, body: r.body, commitId: r.commit_id }));
}

/** PURE. The comments the predicate sees, in its shape: only allowlisted authors. */
export function predicateComments(comments, allowlist = COMMENT_AUTHOR_ALLOWLIST) {
  return comments
    .filter((c) => allowlist.includes(c?.user?.login))
    .map((c) => ({ body: c.body, createdAt: c.created_at, updatedAt: c.updated_at, login: c.user?.login }));
}

/** PURE. Each role's outstanding change request. Also read by dequeue-on-changes-request.mjs (t/3285), so the two cannot disagree. */
export function outstandingRequests(pr, reviewerLogin) {
  const slots = latestRoleVerdicts({
    reviews: predicateReviews(pr.reviews, reviewerLogin),
    comments: predicateComments(pr.comments),
    reviewerAppLogin: reviewerLogin,
    headSha: pr.headSha,
    lastPushAt: FAR_FUTURE_PUSH,
    mode: 'gate',
  });
  return [...slots.values()].filter((s) => s.kind === 'changes_requested');
}

/** PURE. True when the role is the branch owner's own (same heuristic as t1-approval-guard). */
export function isOwnerRole(role, headRefName) {
  const raw = ownerSlugFromBranch(headRefName);
  const slug = raw ? normalizeRole(canonicalRole(raw)) : raw;
  return Boolean(slug) && normalizeRole(canonicalRole(role)).startsWith(slug);
}

/**
 * PURE. The latest reviewer-App APPROVED review at the head whose body names Tech Lead or
 * Security, not counting the branch owner's own role (a second reader, not the author).
 */
export function pickGateApproval(reviews, headSha, reviewerLogin = REVIEWER_APP_REST_LOGIN, headRefName = '') {
  const hits = reviews.filter((r) => {
    // lint:review-state-ok: picks the override gateFileChangeVerdict requires (APPROVED AND a role-tagged body at the head); outstanding requests are judged separately by latestRoleVerdicts (t/537)
    if (r?.user?.login !== reviewerLogin || r.state !== 'APPROVED' || r.commit_id !== headSha) return false;
    const m = GATE_APPROVAL_RE.exec(String(r.body ?? '').trimStart());
    return Boolean(m) && !isOwnerRole(m[1], headRefName);
  });
  hits.sort((a, b) => String(a.submitted_at ?? '').localeCompare(String(b.submitted_at ?? '')));
  return hits.length ? hits[hits.length - 1] : null;
}

/** PURE. Rule A. */
export function ruleGateFiles(pr, { reviewerLogin = REVIEWER_APP_REST_LOGIN } = {}) {
  if (pr.filesTruncated) return fail('the changed-file list is cut short at the API limit, so gate files cannot be ruled out');
  const paths = changedPaths(pr.files);
  const gateFiles = [...new Set([...paths.filter(isGateFile), ...pr.scriptsGatePaths])];
  const review = gateFiles.length ? pickGateApproval(pr.reviews, pr.headSha, reviewerLogin, pr.headRefName) : null;
  const v = gateFileChangeVerdict({
    files: { paths, listedCount: pr.files.length, expectedCount: pr.files.length },
    headSha: pr.headSha,
    override: review ? { review } : null,
    reviewerLogin,
    scriptsPaths: pr.scriptsGatePaths,
  });
  const shown = v.gateFiles.slice(0, 5).join(', ') + (v.gateFiles.length > 5 ? ` and ${v.gateFiles.length - 5} more` : '');
  if (!v.allow) {
    if (v.reason === 'gate_files_no_override') {
      return fail(`changes ${shown}; needs a reviewer-App APPROVED review at ${short(pr.headSha)} starting "Approved (Tech Lead):" or "Approved (Security):", from a role other than the branch owner's`);
    }
    return fail(`${v.reason}: ${v.detail ?? 'refused'}`);
  }
  if (v.reason === 'no_gate_files') return pass('no gate files changed');
  const blockers = outstandingRequests(pr, reviewerLogin);
  if (blockers.length) {
    return fail(`changes ${shown}; approved by ${v.role} (review ${review.id}), but a changes-request is outstanding from ${blockers.map((b) => b.role).join(', ')}`);
  }
  return pass(`changes ${shown}; approved by ${v.role} (review ${review.id}) at ${short(pr.headSha)}`);
}

/** PURE. Rule B. */
export function ruleT1Approval(pr, { reviewerLogin = REVIEWER_APP_REST_LOGIN } = {}) {
  const declared = parseTier(pr.body);
  // t/751 (t/739, #5578, #5599): a body with no (or an unreadable) `Tier:` first line is T1, unless it
  // is a Dependabot PR whose every commit is verified and from an allowlisted bot (dependabotExemption,
  // in the shared predicate, read from `pr.dependabot`). Only a declared T0 needs no approval here.
  // t/2254 (TL p/9#1919): an outstanding reviewer-App (or human OWNER/MEMBER/COLLABORATOR) CHANGES_REQUESTED refuses at EVERY tier. The two early passes below (a declared T0, and the Dependabot exemption)
  // used to return before any blocker was read, so a T0 PR with an outstanding request passed. The request is read once, here, ahead of both; T1/T2 and the gate-file path keep their own refusals.
  const outstanding = (tierLabel) => {
    const blockers = outstandingRequests(pr, reviewerLogin);
    return blockers.length ? fail(`${tierLabel}, changes-request outstanding from ${blockers.map((b) => `${b.role} (${b.at})`).join(', ')}`) : null;
  };
  // t/2257: a `Requires: <role>` line in the PR DESCRIPTION (or a Tech Lead approval's) holds the PR at ANY tier: the check runs ahead of the T0 and Dependabot early passes as well.
  const requires = (tierLabel) => {
    const rq = requiresVerdict({ reviews: predicateReviews(pr.reviews, reviewerLogin), headSha: pr.headSha, reviewerAppLogin: reviewerLogin, description: pr.body, includeApprovals: false });
    return rq.ok ? null : fail(`${tierLabel}, ${requiresRefusalText(rq, pr.headSha)}`);
  };
  if (declared === 'T0') return outstanding('T0') ?? requires('T0') ?? pass('not T1 or T2 (declared T0)');
  const tier = declared ?? 'no Tier line: treated as T1';
  // t/537 (DevOps Lead): T2 needs at least T1's approval at the head; declaring T2 must never skip
  // rule B. The shared predicate acts only on a `Tier: T1` first line, so a T2 body is passed to
  // it with that first line rewritten (the rest of the body unchanged).
  const guardBody = declared === 'T2' ? String(pr.body ?? '').replace(/^(\s*Tier:\s*)T2\b/i, '$1T1') : pr.body;
  const r = evaluateT1ApprovalGuard({
    body: guardBody,
    headRefName: pr.headRefName,
    headSha: pr.headSha,
    lastPushAt: FAR_FUTURE_PUSH,
    approvalComments: predicateComments(pr.comments),
    botReviews: predicateReviews(pr.reviews, reviewerLogin),
    reviewerAppLogin: reviewerLogin,
    dependabot: pr.dependabot,
  });
  if (r.reason === 'no-tier-dependabot-exempt') {
    const blocked = outstanding('no Tier line: Dependabot PR, exempt') ?? requires('no Tier line: Dependabot PR, exempt');
    if (blocked) return blocked;
    return pass(`no Tier line: Dependabot PR, exempt (${r.exemption.commitCount} verified commit${r.exemption.commitCount === 1 ? '' : 's'})`);
  }
  if (r.pass) {
    // t/2578: a DECLARED T2 PR needs BOTH a Second Opinion and a Tech Lead approval at the head
    // (docs/change-tiers.md). Rule B alone accepts any one T1 role -- Security satisfied it for
    // #7888, which merged 2026-12-18 with no TL approval and no consult-hold label. The SO/TL
    // roles are read through the one canonical grammar (latestRoleVerdicts, mode 'gate'), so an
    // approval at an old head, from another login, or a comment never counts.
    if (declared === 'T2') {
      const slots = latestRoleVerdicts({
        reviews: predicateReviews(pr.reviews, reviewerLogin),
        comments: [],
        reviewerAppLogin: reviewerLogin,
        headSha: pr.headSha,
        lastPushAt: FAR_FUTURE_PUSH,
        mode: 'gate',
      });
      const approvedAtHead = new Set();
      let piViaTicketAtHead = false;
      for (const v of slots.values()) {
        if (v.kind === 'approved' && v.atHead) {
          approvedAtHead.add(normalizeRole(v.role));
          if (PI_VIA_TICKET_ROLE_RE.test(v.role)) piViaTicketAtHead = true;
        }
      }
      const missing = [];
      // The SO slot accepts the documented PI-via-ticket form at head too (SO p/136#296); the TL slot does not.
      if (!approvedAtHead.has(normalizeRole('Second Opinion')) && !piViaTicketAtHead) missing.push('Second Opinion');
      if (!approvedAtHead.has(normalizeRole('Tech Lead'))) missing.push('Tech Lead');
      if (missing.length) {
        return fail(`T2, needs a Second Opinion AND a Tech Lead approval at ${short(pr.headSha)} (docs/change-tiers.md); missing at head: ${missing.join(' and ')} (t/2578)`);
      }
    }
    // t/739 (decision 6): say WHICH review was counted. The slot carries the review's time, so the
    // id is read back from the reviewer App's reviews at the head with that time.
    // t/2079: a `Requires: <role>` line in a Tech Lead approval at the head makes that role's own approval at the SAME head a condition (closed grammar in role-review-verdicts.mjs).
    const rq = requiresVerdict({ reviews: predicateReviews(pr.reviews, reviewerLogin), headSha: pr.headSha, reviewerAppLogin: reviewerLogin, description: pr.body });
    if (!rq.ok) return fail(`${tier}, ${requiresRefusalText(rq, pr.headSha)}`);
    const counted = pr.reviews.find((x) => x?.user?.login === reviewerLogin && x.commit_id === pr.headSha && x.submitted_at === r.approver?.at);
    return pass(`${tier}, approved by ${r.approver?.role ?? 'the reviewer App'} (review ${counted?.id ?? 'id not found'}) at ${short(pr.headSha)}`);
  }
  if (r.reason === 'changes-requested-outstanding') {
    return fail(`${tier}, changes-request outstanding from ${r.blockers.map((b) => `${b.role} (${b.at})`).join(', ')}`);
  }
  const seen = (r.rejected ?? []).map((x) => `${x.role} (${x.why === 'branch_owner_role' ? "the branch owner's own role" : 'not a T1 reviewer role'})`);
  const sawText = seen.length ? `approvals seen that do not count: ${seen.join(', ')}` : 'no reviewer-App approval review seen at this head';
  const whyNotExempt = declared === null && r.tierNote ? ` [${r.tierNote}]` : '';
  return fail(`${tier}, no reviewer-App approval review at ${short(pr.headSha)} from a T1 reviewer role (${T1_REVIEWER_ROLES.join(', ')}) other than the branch owner's; ${sawText} (${r.reason})${whyNotExempt}`);
}

/**
 * PURE. Rule D (t/752): the Design gate, at every tier. A change to a user-facing file
 * (design-review-scope.mjs) needs the Design role's `Approved (Design):` or `Design-exempt (Design):`
 * from the reviewer App, by the same helper the sweeps and enqueue-pr call (design-gate.mjs). The
 * push time is `pr.headPushedAtMs` (the earliest check-run start on the head, read by
 * merge-approval-run.mjs); when it is missing only a review bound to the head counts. It is separate
 * from rule B: Design's approval is never the T1 review, and a T1 reviewer's is never Design's.
 */
export function ruleDesignGate(pr, { reviewerLogin = REVIEWER_APP_REST_LOGIN } = {}) {
  const g = designGateVerdict({
    files: pr.files, filesTruncated: pr.filesTruncated,
    reviews: predicateReviews(pr.reviews, reviewerLogin), comments: predicateComments(pr.comments),
    reviewerAppLogin: reviewerLogin, headSha: pr.headSha, pushedAtMs: pr.headPushedAtMs ?? null,
  });
  if (!g.applies) return pass('no user-facing files changed');
  const shown = g.paths.length ? `user-facing (${shownPaths(g.paths)}); ` : '';
  if (g.pass) return pass(`${shown}Design ${g.kind} at ${short(pr.headSha)}`);
  return fail(`${shown}needs a reviewer-App review at ${short(pr.headSha)} starting "Approved (Design):" or "Design-exempt (Design): <reason>" (${g.reason})`);
}

/** PURE. Rule C. `tierConfig` is main's .github/ci/tier-paths.json. */
export function ruleTierHonesty(pr, tierConfig) {
  if (!tierConfig || !Array.isArray(tierConfig.r1Paths) || !Array.isArray(tierConfig.schemaDirPrefixes) ||
      (tierConfig.r1Globs !== undefined && !Array.isArray(tierConfig.r1Globs))) {
    return fail('the tier config (.github/ci/tier-paths.json on main) is missing or malformed');
  }
  if (pr.filesTruncated) return fail('the changed-file list is cut short at the API limit, so the tier floor cannot be checked');
  const tier = extractTier(pr.body);
  const paths = changedPaths(pr.files);
  const r1 = evaluateR1Only(paths, tierConfig, tier);
  if (!r1.pass) return fail(`${r1.comments.join('; ')} (declared ${tier ?? 'no tier'})`);
  const r3 = checkR3(paths, extractSchemaChange(pr.body), tier, tierConfig);
  if (r3?.kind === 'breaking_no_t2') return fail(`R3: breaking schema change in ${r3.path}, must declare Tier: T2 (declared ${tier ?? 'no tier'})`);
  return pass(`declared ${tier ?? 'no tier'}; no path in the change needs a higher tier`);
}

/** PURE. One PR: { number, headSha, ok, lines }. */
export function evaluatePullRequest(pr, { tierConfig, reviewerLogin = REVIEWER_APP_REST_LOGIN } = {}) {
  const problems = inputProblems(pr);
  const label = `#${pr?.number ?? '?'} at ${short(pr?.headSha) || '?'}`;
  if (problems.length) {
    return { number: pr?.number ?? null, headSha: pr?.headSha ?? null, ok: false, lines: [`${label}: FAIL`, `  input: FAIL, missing or malformed: ${problems.join(', ')}`] };
  }
  const rules = [
    ['A gate-files', ruleGateFiles(pr, { reviewerLogin })],
    ['B t1-approval', ruleT1Approval(pr, { reviewerLogin })],
    ['C tier-honesty', ruleTierHonesty(pr, tierConfig)],
    ['D design-gate', ruleDesignGate(pr, { reviewerLogin })],
  ];
  const ok = rules.every(([, r]) => r.ok);
  return {
    number: pr.number,
    headSha: pr.headSha,
    ok,
    failed: rules.filter(([, r]) => !r.ok).map(([n]) => n.split(' ')[0]),
    // t/2058: carried approvals (a test-only delta since the review's head), as records in the summary. A record, never an input: nothing reads these lines back.
    lines: [`${label}: ${ok ? 'PASS' : 'FAIL'}`, ...rules.map(([n, r]) => `  ${n}: ${r.ok ? 'PASS' : 'FAIL'}, ${r.detail}`), ...(Array.isArray(pr.carried) ? carryRecordLines(pr.carried).map((l) => `  ${l}`) : []),
      // t/2106: on a FAILING verdict, why an earlier approval did not carry (the reason was computed and thrown away; #6874). A record, never an input.
      ...(!ok && Array.isArray(pr.carryRefused) ? carryRefusedLines(pr.carryRefused, pr.headSha, { prBody: pr.body }).map((l) => `  ${l}`) : [])],
  };
}

/** PURE. A failure verdict for when no PR could be evaluated. */
export function failureVerdict(reason, extraLines = []) {
  return {
    conclusion: 'failure',
    title: `${CHECK_NAME}: CANNOT EVALUATE`,
    summary: [`CANNOT EVALUATE: ${reason}`, 'This is not a pass. The check fails closed until a run can evaluate.', ...extraLines].join('\n'),
  };
}

/**
 * PURE. The verdict for one SHA: a PR head (every open PR to main at that head) or a merge-group
 * commit (the PR the group is for and every entry ahead of it).
 *   prs:   PR inputs (see inputProblems)
 *   scope: { ok, detail } from checkInstallationScope
 *   context: lines that say what was evaluated (shown first)
 */
export function evaluateGroup({ prs, tierConfig, scope, context = [], reviewerLogin = REVIEWER_APP_REST_LOGIN }) {
  const scopeLine = `Installation scope: ${scope?.ok ? 'OK' : 'FAIL'}, ${scope?.detail ?? 'not checked'}`;
  if (!Array.isArray(prs) || prs.length === 0) return failureVerdict('no pull request to evaluate', [...context, scopeLine]);
  const results = prs.map((pr) => evaluatePullRequest(pr, { tierConfig, reviewerLogin }));
  const ok = Boolean(scope?.ok) && results.every((r) => r.ok);
  const blocked = results.filter((r) => !r.ok).map((r) => `#${r.number ?? '?'}${r.failed?.length ? ` (${r.failed.join(',')})` : ''}`);
  const title = ok
    ? `${CHECK_NAME}: OK (${results.length} PR${results.length === 1 ? '' : 's'})`
    : `${CHECK_NAME}: BLOCKED${blocked.length ? ` ${blocked.join(' ')}` : ''}${scope?.ok ? '' : ' (installation scope)'}`;
  return {
    conclusion: ok ? 'success' : 'failure',
    title,
    summary: [...context, scopeLine, '', ...results.flatMap((r) => r.lines)].join('\n'),
  };
}
