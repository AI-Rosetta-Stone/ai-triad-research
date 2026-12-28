// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1498 (PR doctor 2/3, design t/1495#2, Security's conditions t/1495#5): the PURE core of the PR doctor sweep. Given the
// classified PRs from pr-facts.mjs, the ledger and the clock, decideActions says what to do about each stuck PR, and applyValve caps
// the run. Nothing here reads or writes anything: no gh, no files, no chat. The impure runner is pr-doctor-sweep.mjs; every write goes
// through pr-doctor-gh-write.mjs (a fixed allowlist).
//
// Per class (t/1495#2 B.3):
//  (a) approved-not-armed / armed-not-queued, approval at the current head, every required context green, not queued -> ping the owner once per head.
//      The doctor never enqueues (t/1611, TL ruling t/1495#11); a hold kept in chat is invisible, and a timer must not merge on silence. A gate-file
//      PR carries its TL-review note. An approval only at an older head is the stale-approval ping (d).
//  (b) required-check-failed with an infra/rate-limit signature, on an allowlisted (non-deploy) workflow -> `rerun` once per head (ACTING).
//  (c) stuck-required-run over 90 min -> `rerun` once per head (ACTING), then a ping to the DevOps Lead.
//  (d) awaiting a reviewer over 2 h at the head, or approvals stale after a push -> ping that role once per head, again after 8 h.
//  (e) merge-conflict, a real check failure, changes-requested -> ping the owner (no repair).
//  (f) approved-not-armed gets a one-hour follow-up to the resolved owner (the area conductor for trains); other classes keep their TL SLA escalation.
//  (g) a parallel-train exception with another open train is reported to the Tech Lead; an invalid non-draft no-auto-enqueue label is reported to its owner.
// NEVER: a draft; consult-hold, joint-gv and awaiting-pi suppress normal actions; valid no-auto-enqueue use also holds. Drafts are excluded from train counts.
//      An incident/* PR gets pings only; an acting class not named in config.actClasses is reported as 'would act'.
// Valve: at most 5 actions per run and 40 per UTC day (applyValve; t/1723, Security p/131#291), a cap that is validated, never free; hitting it pings the DevOps Lead AND Security, once per UTC day per cause.

import { digestProblem } from './pr-doctor-stalled.mjs';
import { createHash } from 'node:crypto';
import { isGateFile } from './gate-file-change.mjs';
import { escalationLevel, REQUIRED_CONTEXTS, REQUIRED_CONTEXT_PATHS } from './stuck-pr-classifier.mjs';
import { monitorsProblem } from './pr-doctor-monitor.mjs';
import { annotateBlockers } from './pr-doctor-blockers.mjs';
import { isDependabotAuthor } from './pr-budget.mjs';
import { hasChildStillToPush, parallelTrainReason, trainArea } from './landing-vehicle.mjs';

export const STUCK_RERUN_MINUTES = 90;      // a required run queued/in-flight this long is re-run once (t/1495#2 c)
export const REVIEW_WAIT_HOURS = 2;         // awaiting a reviewer at the current head (d)
export const CONSULT_WAIT_HOURS = 24;       // t/2352: a T2 PR waiting on consult-hold-guard is not pinged for this long (t/2191#1)
export const REPING_HOURS = 8;             // a reviewer ping is repeated after this long (d)
export const MAX_ACTIONS_PER_RUN = 5;
export const MONITOR_OVER_CAP = 10;          // t/2143: red-monitor pings (and ONLY those) may pass the daily cap, up to cap + this per UTC day
export const MAX_ACTIONS_PER_DAY = 40;       // t/1723: was 20 (hit with 19 used and a real ping dropped, 12-09); Security agreed 40, p/131#291
export const DAILY_CAP_FLOOR = 1;           // a cap below this is no cap on pings at all
export const DAILY_CAP_CEILING = 100;       // nor is a cap above this a brake (and 'unlimited' is refused outright)
export const MAX_RERUN_ATTEMPTS = 2;        // a rerun GitHub refuses twice becomes a ping to the DevOps Lead

/** t/2815: the label the Tech Lead sets once an exception has been reviewed. Who set it cannot be read from the facts (one shared GitHub login), so it only silences the no-overlap case; it never hides a shared file. */
export const PARALLEL_TRAIN_ACK_LABEL = 'parallel-train-reviewed';

/** PURE (t/2815). A 9-hex digest of the notice's material state: the `parallel-train:` line, the shared files, and whether the file lists were unreadable. */
export function parallelTrainSig(line, overlap, unreadable = false) {
  return createHash('sha1').update(JSON.stringify([String(line).trim(), [...overlap].sort(), !!unreadable])).digest('hex').slice(0, 9);
}

export const HOLD_LABELS = Object.freeze(['consult-hold', 'joint-gv', 'awaiting-pi', 'no-auto-enqueue']);
// t/1611: `enqueue` is no longer an acting class (TL ruling t/1495#11). The only acting class left is the re-run of an infra-failed required check.
export const ACTING_CLASSES = Object.freeze(['rerun']);
/** Security t/1495#5 (4): the rerun is allowed ONLY on these workflows (the four required checks), never on a deploy or a writer. */
export const RERUN_ALLOWED_PATHS = Object.freeze(Object.values(REQUIRED_CONTEXT_PATHS));

export const COLLABORATORS = Object.freeze({
  'DevOps Lead': 'cad2074a-520d-414b-a665-d505a9d24de5',
  'Tech Lead': 'ad4e628f-977f-474e-ae78-f0600f1b1066',
  Security: 'f76282c8-cab4-442b-8e99-cc75b188af2e',
  Quality: '28ee1e30-b8a6-42b9-a908-7267533913b6',
  'Second Opinion': '6034a135-da1c-4ac3-bca7-4c2c61a962d7',
  Design: 'b3036a9f-409f-454c-9d90-42b3bffeb192',
});
const ROLE_NAMES = Object.keys(COLLABORATORS);
/** The doctor's own comments carry this marker; an approval-looking review body that carries it is never counted (Security: not our own approval). */
export const DOCTOR_MARKER = '<!-- pr-doctor:';

const shortSha = (s) => String(s ?? '').slice(0, 7);
export const keyOf = (pr, head, cls, action) => `#${pr}@${String(head).slice(0, 9)}:${cls}:${action}`;
const episodeKeyOf = (pr, head, cls) => `#${pr}@${String(head).slice(0, 9)}:${cls}`;

/**
 * t/1673 (TL ruling t/1495#16): every owner-directed ping says why that owner was chosen. The text comes from resolveOwner's own `why` (a train owner,
 * a ticket assignee, the changed files' majority owner, or the lead-by-default fallback); a fallback is marked FALLBACK so the reader knows no owner was found.
 */
export function ownerWhyOf(owner) {
  if (!owner) return 'FALLBACK: no owner was resolved for this PR, so it went to the DevOps Lead';
  const why = String(owner.why ?? 'no reason recorded').replace(/\s+/g, ' ').slice(0, 200);
  return owner.fallback ? `FALLBACK: ${why}` : why;
}
const whyLine = (a) => (a.ownerWhy ? ` Why this owner: ${a.ownerWhy}.` : '');

/** Fixed message templates. Built ONLY from the PR number, the 7-char head, the class and a fixed sentence: never a PR title, body or review text. */
/** t/2863: the proven blockers of the PR (pr-doctor-blockers.mjs), each on its own line. */
const blockerLines = (a) => (a.blockers ?? []).map((b) => `\n${b}`).join('');

export const TEMPLATES = Object.freeze({
  'ping-late-request': (a) => `PR doctor (automated, t/3285): #${a.pr} at head \`${a.sha7}\`: ${a.need}`,
  'comment-rerun': (a) => `**PR doctor** (automated, t/1495): a required check at head \`${a.sha7}\` (class \`${a.class}\`) was re-run once (failed jobs only).\n${DOCTOR_MARKER}${a.key} -->`,
  'ping-approved': (a) => `PR doctor (automated, t/1611): #${a.pr} is approved, green, not queued at head \`${a.sha7}\`.${a.need ? ` ${a.need}` : ''} Enqueue it (pinned to that head) when it is ready; the doctor never enqueues.${whyLine(a)}${blockerLines(a)}`,
  'ping-conductor': (a) => `PR doctor (automated, t/2566): #${a.pr} is still approved, green and not queued at head \`${a.sha7}\` after the one-hour follow-up threshold. Please check why it is not queued and enqueue it if ready; the doctor never enqueues.${whyLine(a)}${blockerLines(a)}`,
  'ping-parallel-train': (a) => {
    const tick = (f) => '`' + f + '`';
    const files = (a.overlap ?? []).slice(0, 10).map(tick).join(', ') + ((a.overlap?.length ?? 0) > 10 ? ', ...' : '');
    const overlapText = a.overlap?.length ? `It shares ${a.overlap.length} file(s) with another open train: ${files}. ${a.gateOverlap?.length ? `GATE FILE(S) among them: ${a.gateOverlap.map(tick).join(', ')} (whichever train lands second must rebase and get a fresh gate-change review). ` : ''}` : '';
    const uncertainText = a.unreadable ? `${a.overlap?.length ? 'More sharing may exist: ' : ''}a changed-file list or a PR read failed, so overlap with the other trains is not fully known. ` : '';
    const noneText = !a.overlap?.length && !a.unreadable ? 'It shares no file with another open train. ' : '';
    const whyText = a.why === 'line' ? 'The `parallel-train:` line changed. ' : a.why === 'overlap' ? 'The shared files changed. ' : '';
    return `PR doctor (automated, t/2566): #${a.pr} at head ${tick(a.sha7)} uses a ${tick('parallel-train:')} exception (${a.line ?? 'reason not shown'}) while another non-draft train in that area is, or may be, open. ${overlapText}${uncertainText}${noneText}${whyText}Tech Lead: review the stated reason before treating this exception as intentional; the ${tick('parallel-train-reviewed')} label is advisory only (sent per change of the line or the shared files or an unreadable list, never per push).`;
  },
  'ping-invalid-no-auto-enqueue': (a) => `PR doctor (automated, t/2566): #${a.pr} at head \`${a.sha7}\` has \`no-auto-enqueue\` on a non-draft PR without an allowed pending-child record. Remove the label, make the PR a draft, or add \`Children still to push: t/<N>\` to an area train's body.${whyLine(a)}${blockerLines(a)}`,
  'ping-owner': (a) => `PR doctor (automated, t/1495): #${a.pr} at head \`${a.sha7}\` is \`${a.class}\`. It needs its owner: ${a.need}${whyLine(a)}${blockerLines(a)}`,
  'ping-reviewer': (a) => `PR doctor (automated, t/1495): #${a.pr} at head \`${a.sha7}\` is waiting for your review (${a.need}).${blockerLines(a)}`,
  'ping-lead': (a) => `PR doctor (automated, t/1495): #${a.pr} at head \`${a.sha7}\` is \`${a.class}\`: ${a.need}${whyLine(a)}${blockerLines(a)}`,
  'ping-tl': (a) => `PR doctor (automated, t/1495): #${a.pr} at head \`${a.sha7}\` has been \`${a.class}\` past the 6 h TL SLA: ${a.need}${whyLine(a)}${blockerLines(a)}`,
  'ping-main-red': (a) => `PR doctor (automated, t/1927): main is red: ${a.need}`,
  'ping-monitor-red': (a) => `PR doctor (automated, t/2136): ${a.need}`,
  'ping-valve': (a) => `PR doctor (automated, t/1495): the valve was hit (${a.need}). The remaining actions were NOT taken this run.`,
  'ping-changes-tl': (a) => `PR doctor (automated, t/2999): #${a.pr} at head \`${a.sha7}\` has had changes requested for ${a.need} with no push; it may need reassigning.`,
  'ping-stalled': (a) => a.body,   // t/2999: built by pr-doctor-stalled.mjs from numbers and fixed words only
  'ping-stalled-failed': (a) => `PR doctor daily stalled list (t/2999): the list could NOT be made today (${a.need}). Stalled PRs may exist and are not listed.`,
  'ping-ledger': (a) => `PR doctor (automated, t/1495): the ledger could not be trusted (${a.need}). The sweep acted on nothing this run.`,
});

/**
 * PURE. The approvals at `headSha` (Lead p/233#683, from #6185: the classifier's hasApproval is ANY approved review, which is not enough).
 * Only reviews bound to that exact commit count, never one carrying the doctor's marker, and per ROLE (the role the review speaks for, else
 * the reviewer's login) only the LATEST review at that head decides: an APPROVED later overruled by CHANGES_REQUESTED or DISMISSED is not an approval.
 */
export function approvalsAtHead(reviews, headSha) {
  const latest = new Map();
  for (const r of reviews ?? []) {
    if (r.commitId !== headSha || String(r.body ?? '').includes(DOCTOR_MARKER)) continue;
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) continue;   // COMMENTED and PENDING decide nothing
    const who = roleOfReview(r) ?? (r.state === 'APPROVED' ? null : roleOfBlock(r)) ?? `login:${r.login ?? ''}`;
    const prev = latest.get(who);
    if (!prev || Date.parse(r.submittedAt ?? 0) >= Date.parse(prev.submittedAt ?? 0)) latest.set(who, r);
  }
  // The reviewer App is ONE login for every role, and a change request may name no role: a CHANGES_REQUESTED or DISMISSED review by the same login
  // at the same head, submitted at or after an approval, withdraws it (fail safe: never enqueue over a possible block).
  // t/1785: a block that NAMES a role (`Changes requested (Tech Lead):`, or an `Approved (Role)` body) is bound to that role by the map above and does NOT
  // withdraw the other roles' approvals: TL's change request on #6548 had withdrawn Quality's approval and the doctor then told Quality it was waiting for
  // their review. A named change request after an approval still stops the ready ping (contestedAfterApproval sees it).
  const blockAt = new Map();
  for (const r of reviews ?? []) {
    if (r.commitId !== headSha || !['CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) continue;
    if (roleOfReview(r) ?? roleOfBlock(r)) continue;
    const t = Date.parse(r.submittedAt ?? 0);
    if (!(blockAt.get(r.login) >= t)) blockAt.set(r.login, t);
  }
  return [...latest.values()].filter((r) => r.state === 'APPROVED' && !(blockAt.get(r.login) >= Date.parse(r.submittedAt ?? 0)));
}

/** PURE. A role name as people write it, mapped onto the fixed vocabulary; anything else is null. */
function roleFromName(raw) {
  const name = String(raw).trim();
  if (name === 'Tech Lead' || name === 'Tech-Lead' || name === 'TL') return 'Tech Lead';
  if (name === 'Second Opinion' || name === 'SO') return 'Second Opinion';
  return ROLE_NAMES.includes(name) ? name : null;
}

/** PURE. The role a reviewer-App review speaks for: the fixed vocabulary only, from its first line `Approved (<Role>):`. Else null. */
export function roleOfReview(review) {
  const m = /^\s*Approved \(([^)]+)\)/.exec(String(review?.body ?? '').split('\n')[0]);
  return m ? roleFromName(m[1]) : null;
}

/**
 * PURE (t/1785). The role a CHANGE REQUEST or dismissal speaks for, from its first line `Changes requested (<Role>):` (also `Request changes (<Role>)`,
 * `Dismissed (<Role>)`; the phrase is case-insensitive, the role name is the fixed vocabulary). Else null: a block that names no role.
 */
export function roleOfBlock(review) {
  const m = /^\s*(?:Changes requested|Request(?:ed)? changes|Dismissed)\s*\(([^)]+)\)/i.exec(String(review?.body ?? '').split('\n')[0]);
  return m ? roleFromName(m[1]) : null;
}

// t/1725: who may contest an approval. GitHub's author_association for a commenter; the same three the merge-approval verdict calls blocking
// (merge-approval-verdict.mjs BLOCKING_REVIEW_ASSOCIATIONS; a test pins that they are equal). A stranger's comment on a public PR must not hide the ready ping.
export const CONTEST_ASSOCIATIONS = Object.freeze(['OWNER', 'MEMBER', 'COLLABORATOR']);
// t/1725: a timestamp as ms, or null when it is missing or not a date. (`Date.parse(x ?? 0)` read a missing time as the year 2000.)
const msOf = (v) => { const n = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(n) ? n : null; };

/**
 * PURE (t/1611#2, Security p/131#268). A reviewer COMMENT or a CHANGES_REQUESTED/DISMISSED review NEWER than the latest approval at the current head contests the PR:
 * it is not ready, so no "approved, green, not queued" ping. Returns { contested, by } (by = the first such item, for the log).
 * What counts (the filter, read from how pr-facts shapes roleReview): roleReview.reviews and roleReview.comments carry only `login`, `body` and times (no user type),
 * so a "bot" is a login ending in `[bot]`, which is how GitHub names every App. EXCLUDED: the PR author's own comments (item.meta.authorLogin, the shared human login);
 * any `[bot]` login other than the reviewer App (CI and other Apps); the doctor's own comments (DOCTOR_MARKER); and the reviewer App's verdict RELAY comments, whose first
 * line is `Approved (<Role>)` (a relay of an approval is not a contest; every role reviews through the one App login, so a free-text App comment such as "holding" DOES count).
 * A comment's time is updatedAt if edited, else createdAt (the t1-approval-guard-predicate convention); a comment has no head binding, so only time orders it.
 * t/1725: (a) an approval with no usable submittedAt cannot order anything, so NOTHING is contested (no quiet suppression) and `unparsable` says so; an item (review or
 * comment) with no usable time cannot be placed after the approval, so it does not contest and is named in `unparsable` (the caller logs both). (b) Only a commenter or
 * reviewer whose authorAssociation is OWNER, MEMBER or COLLABORATOR, or the reviewer App itself, can contest; a missing association does not (a ping is the safe side).
 * Returns { contested, by, unparsable: string[] }.
 */
export function contestedAfterApproval({ reviews, comments, headSha, reviewerAppLogin, authorLogin }) {
  const approvals = approvalsAtHead(reviews, headSha);
  if (!approvals.length) return { contested: false, by: null, unparsable: [] };
  const unparsable = [];
  const approvalTimes = approvals.map((r) => msOf(r.submittedAt));
  if (approvalTimes.includes(null)) return { contested: false, by: null, unparsable: ['an approval at the head has no usable submittedAt, so nothing can be ordered after it'] };
  const approvedAt = Math.max(...approvalTimes);
  const isBot = (login) => /\[bot\]$/i.test(String(login ?? ''));
  const relay = (body) => /^\s*[*_]*\s*Approved \(/i.test(String(body ?? '').split('\n')[0]);
  const standing = (login, association) => login === reviewerAppLogin || CONTEST_ASSOCIATIONS.includes(association);
  const counts = (login, body, association) => !String(body ?? '').includes(DOCTOR_MARKER) && login !== authorLogin && (!isBot(login) || login === reviewerAppLogin) && !relay(body) && standing(login, association);
  for (const r of reviews ?? []) {
    if (r.commitId !== headSha) continue;
    const at = msOf(r.submittedAt);
    if (at === null) { unparsable.push(`a review by ${r.login ?? 'unknown'} has no usable submittedAt`); continue; }
    if (at <= approvedAt) continue;
    if ((['CHANGES_REQUESTED', 'DISMISSED'].includes(r.state) && standing(r.login, r.authorAssociation)) || (r.state === 'COMMENTED' && counts(r.login, r.body, r.authorAssociation))) return { contested: true, by: `${r.state} review by ${r.login ?? 'unknown'}`, unparsable };
  }
  for (const c of comments ?? []) {
    const at = msOf(c.updatedAt) ?? msOf(c.createdAt);
    if (at === null) { unparsable.push(`a comment by ${c.login ?? 'unknown'} has no usable time`); continue; }
    if (at <= approvedAt) continue;
    if (counts(c.login, c.body, c.authorAssociation)) return { contested: true, by: `comment by ${c.login ?? 'unknown'}`, unparsable };
  }
  return { contested: false, by: null, unparsable };
}

/** PURE. Roles whose approval exists only at an OLDER head (approved before a push, not re-approved at the head). */
export function staleApprovalRoles(reviews, headSha) {
  const at = new Set(approvalsAtHead(reviews, headSha).map(roleOfReview).filter(Boolean));
  const stale = new Set();
  for (const r of reviews ?? []) {
    if (r.state !== 'APPROVED' || r.commitId === headSha || String(r.body ?? '').includes(DOCTOR_MARKER)) continue;
    const role = roleOfReview(r);
    if (role && !at.has(role)) stale.add(role);
  }
  return [...stale].sort();
}

/** PURE. The tier of a PR from its body's first line (`Tier: T0|T1|T2`), or null. */
export function tierOf(body) {
  const m = /^Tier:\s*T([012])\b/.exec(String(body ?? '').replace(/^\s+/, '').split('\n')[0].trim());
  return m ? `T${m[1]}` : null;
}

/** PURE. The roles a PR with no approval at its head is waiting on, by tier. Unknown tier: Quality (the T1 default, root AGENTS.md). T0 needs none. */
export function reviewerRolesFor(tier) {
  if (tier === 'T0') return [];
  if (tier === 'T2') return ['Quality', 'Second Opinion', 'Tech Lead'];
  return ['Quality'];
}

const allRequiredGreen = (runs) => REQUIRED_CONTEXTS.every((name) => {
  const run = (runs ?? []).find((r) => r.path === REQUIRED_CONTEXT_PATHS[name]);
  return run && run.status === 'completed' && run.conclusion === 'success';
});

const hoursSince = (iso, nowMs) => (iso ? (nowMs - Date.parse(iso)) / 3600000 : null);

/** PURE. When the current head started waiting for a review: the head commit time, or the newest required run on it if later. */
export function waitingSince(item) {
  const times = [item.facts?.roleReview?.lastPushAt, ...(item.facts?.runs ?? []).filter((r) => RERUN_ALLOWED_PATHS.includes(r.path)).map((r) => r.createdAt)].filter(Boolean).sort();
  return times.at(-1) ?? null;
}

/** t/1927: the ledger key of the one 'main is red' ping, per head sha of main's newest red run. It has no PR number. */
export const mainRedKeyOf = (headSha) => `main-red@${String(headSha).slice(0, 9)}`;

/** PURE. A job or run name as it may appear in a ping: the repo's own workflow names only, so letters, digits and `._()/ -`, at most 60 characters. */
const safeName = (s) => String(s ?? '').replace(/[^A-Za-z0-9._()/ -]/g, '?').slice(0, 60);

/**
 * PURE (t/1927 rule 1, TL p/9#1610, Security t/1927#2 (3)). Does this PR's required-check failure belong to main? Only when main's newest completed ci.yml run
 * (`main`: { ok, conclusion, failedJobs: [name], url, headSha, firstRed: { url, headSha } }) concluded failure AND the PR's failed jobs are a NON-EMPTY subset of main's
 * failed jobs. Every other case (main green, no completed run, an unreadable run, no job names for the PR, a PR job main did not fail) is false: the PR is pinged as
 * before, so a doubt fails open to noise, never to silence.
 */
export function failureBelongsToMain(main, prFailedJobs) {
  if (!main || main.ok !== true || main.conclusion !== 'failure') return false;
  const mainJobs = new Set((main.failedJobs ?? []).map(String));
  const jobs = (prFailedJobs ?? []).map(String);
  return mainJobs.size > 0 && jobs.length > 0 && jobs.every((j) => mainJobs.has(j));
}

/**
 * PURE. The words of the one 'main is red' ping: the failing run and its jobs, the FIRST red run of this streak (Security (3): name the first red run), and the open
 * PRs whose required-check failure is the same. Built from run URLs, 7-char shas, sanitised job names and PR numbers only.
 */
export function mainRedNeed(main, prs) {
  const jobs = (main.failedJobs ?? []).map(safeName).join(', ') || 'unknown jobs';
  const first = main.firstRed && main.firstRed.url && main.firstRed.url !== main.url ? ` First red run of this streak: ${main.firstRed.url} (head ${shortSha(main.firstRed.headSha)}).` : '';
  const list = [...prs].sort((a, b) => a - b).map((n) => `#${n}`).join(' ');
  return `${main.url} (head ${shortSha(main.headSha)}), failing: ${jobs}.${first} ${prs.length} open PR(s) fail the same job(s) and are NOT pinged one by one: ${list}. Per-PR pings resume when main is green or a PR's failing job differs.`;
}

/**
 * PURE. What to do about every classified PR. `items`: [{ number, ok, blocker, healFinding, facts, meta, owner: { to, why }, infra: { [runId]: boolean },
 * gateFile: boolean, dequeueReason?: string }]. `ledger`: { keys: { [key]: { at, count } }, episodes: { [key]: iso } }.
 * `config`: { actClasses: Set<'rerun'>, dryRun: boolean, main?: the t/1927 main-run facts for failureBelongsToMain }.
 * Returns { actions, skipped }. An action is { pr, head, class, action: 'rerun'|'ping', key, reason, acting, mode: 'act'|'would-act'|'ping', to?, template, runIds?, need? }.
 */
export function decideActions(items, ledger, nowMs, config = {}) {
  const actClasses = config.actClasses ?? new Set();
  const keys = ledger?.keys ?? {};
  const episodes = ledger?.episodes ?? {};
  const actions = [];
  const skipped = [];
  const notes = [];
  const mainRedPrs = [];   // t/1927: PRs whose required-check failure is main's; one ping to the Lead stands for all of them

  for (const item of items) {
    if (!item.ok) { skipped.push({ pr: item.number, reason: `facts-failed: ${item.reason ?? ''}`.trim() }); continue; }
    const { number: pr, facts, meta } = item;
    const head = meta.headSha;
    const labels = facts.labels ?? [];
    const cls = item.blocker?.class ?? item.healFinding?.class ?? null;
    const sha7 = shortSha(head);
    const isIncident = /^incident\//.test(meta.headRef ?? '');

    // ---- draft and holds ----
    if (facts.isDraft) { skipped.push({ pr, reason: 'draft' }); continue; }
    // t/3627: dependabot.yml sets the label on purpose, and removing it is what releases the PR to land (t/797): never suggest that.
    if (labels.includes('no-auto-enqueue') && !isDependabotAuthor(meta.authorLogin) && !(trainArea(meta.headRef) && hasChildStillToPush(facts.body))) {
      const to = item.owner?.to ?? COLLABORATORS['DevOps Lead'];
      const key = keyOf(pr, head, 'invalid-no-auto-enqueue', `ping-ping-invalid-no-auto-enqueue-${to}`);
      if (!keys[key]) actions.push({ pr, head, class: 'invalid-no-auto-enqueue', action: 'ping', key, reason: 'no-auto-enqueue used outside a draft or train with a pending child', acting: false, mode: 'ping', to, template: 'ping-invalid-no-auto-enqueue', need: 'use the label only for a draft or an area train with a pending child', sha7, ownerWhy: ownerWhyOf(item.owner) });
      skipped.push({ pr, reason: 'invalid no-auto-enqueue use reported; regular doctor actions remain held' });
      continue;
    }
    const hold = labels.find((l) => HOLD_LABELS.includes(l));
    if (hold) { skipped.push({ pr, reason: `hold label ${hold}` }); continue; }
    if (!cls) continue;
    if (cls === 'held' || cls === 'consult-hold-aged') { skipped.push({ pr, reason: `class ${cls} is a deliberate hold` }); continue; }

    const add = (a) => {
      const key = keyOf(pr, head, cls, a.action === 'ping' ? `ping-${a.template}-${a.to ?? ''}` : a.action);
      const prior = keys[key];
      if (prior) {
        const reping = a.action === 'ping' && a.reping && hoursSince(prior.at, nowMs) >= REPING_HOURS;
        const retryRerun = a.action === 'rerun' && !prior.done && prior.count < MAX_RERUN_ATTEMPTS;   // a refused re-run may be tried again, up to the cap
        if (!reping && !retryRerun) return false;
      }
      let acting = ACTING_CLASSES.includes(a.action);
      let to = a.to;
      let action = a.action;
      let template = a.template;
      // An incident PR gets pings only: an acting action becomes a ping to the DevOps Lead.
      if (acting && isIncident) { action = 'ping'; acting = false; to = COLLABORATORS['DevOps Lead']; template = 'ping-lead'; a = { ...a, need: `${a.action} was due, but incident PRs get pings only (enqueue by hand).` }; }
      const mode = acting ? (actClasses.has(action) && !config.dryRun ? 'act' : 'would-act') : 'ping';
      actions.push({ pr, head, class: cls, action, key, reason: a.reason, acting, mode, to, template, runIds: a.runIds, need: a.need, sha7, ownerWhy: ownerWhyOf(item.owner), group: a.group });
      return true;
    };
    const pingOwner = (need, reason) => add({ action: 'ping', template: 'ping-owner', to: item.owner?.to ?? COLLABORATORS['DevOps Lead'], need, reason });
    const pingRole = (role, need, reason) => add({ action: 'ping', template: 'ping-reviewer', to: COLLABORATORS[role], need, reason, reping: true });
    const pingLead = (need, reason) => add({ action: 'ping', template: 'ping-lead', to: COLLABORATORS['DevOps Lead'], need, reason });

    const reviews = facts.roleReview?.reviews ?? [];
    const atHead = approvalsAtHead(reviews, head);
    const green = allRequiredGreen(facts.runs);

    if (cls === 'approved-not-armed' || cls === 'armed-not-queued') {
      if (!atHead.length) {
        const stale = staleApprovalRoles(reviews, head);
        if (stale.length) for (const role of stale) pingRole(role, `its approval was at an older head; please re-approve head ${sha7}`, `approval of ${role} is stale after a push`);
        else for (const role of reviewerRolesFor(tierOf(facts.body))) pingRole(role, 'no approval at this head', 'no approval at the current head');
        continue;
      }
      if (!green || facts.inMergeQueue || facts.isConflicting) { skipped.push({ pr, reason: 'approved but not enqueueable now (a required check is not green, it is queued, or it conflicts)' }); continue; }
      // t/2352 (t/2191#2,#3,#5): "approved, green" is the merge-approval CHECK's verdict at this exact head, never a count of reviews (a missing `Requires:` stamp, a T2 with only a Second Opinion
      // stamp). Success is required; an unreadable check withholds the ping (fail closed); one still running or not yet posted waits silently; a completed non-success pings the owner ONCE per head and names
      // the failing rules (letter and name only). Facts without `mergeApproval` (older fixtures) keep the old behaviour.
      const ma = facts.mergeApproval;
      if (ma && ma.success !== true) {
        if (ma.readable === false) { skipped.push({ pr, reason: 'approved and green, but the merge-approval check could not be read at this head; no ready ping (fail closed)' }); continue; }
        if (ma.state === 'pending' || ma.state === 'missing') { skipped.push({ pr, reason: `approved and green, but merge-approval is ${ma.state} at this head; no ready ping` }); continue; }
        const rules = (ma.failedRules ?? []).length ? ` (failing: ${ma.failedRules.join(', ')})` : '';
        pingOwner(`it is approved and green, but its merge-approval check is ${ma.state} at this head${rules}, so it is NOT ready to enqueue. Read that check for the stamp or fix it needs.`, `merge-approval is ${ma.state} at the current head`);
        continue;
      }
      const contest = contestedAfterApproval({ reviews, comments: facts.roleReview?.comments, headSha: head, reviewerAppLogin: facts.roleReview?.reviewerAppLogin, authorLogin: item.meta?.authorLogin });
      for (const note of contest.unparsable ?? []) notes.push({ pr, note: `contested-after-approval: ${note}; treated as no contest` });
      if (contest.contested) { skipped.push({ pr, reason: `approved at the current head, but contested after the approval (${contest.by}); no ready ping` }); continue; }
      // t/3343: enqueue-pr would still refuse a one-ticket small train, so it is not late yet.
      if (item.smallTrainHold) { skipped.push({ pr, reason: `approved and green, held by the small-change wait until ${item.smallTrainHold}` }); continue; }
      // t/1611: never an enqueue. The owner and the Tech Lead are told once per head (the ledger key carries the head, the template and the recipient).
      // A gate file with no gate-change review at this head (item.gateReview, from gateFileChangeVerdict) gets the note; with one, only the plain ping.
      const gateNote = item.gateFile && !item.gateReview?.has ? 'It touches a gate file, so it also needs the TL or Security gate-change review before it can be enqueued.' : '';
      // t/1673 (TL ruling t/1495#16): the OWNER only. The Tech Lead gets a copy at once only when the owner is a fallback (nobody was found); otherwise only the class (f) escalation
      // below reaches the Tech Lead, once, after 6 h unqueued. A fallback pair is one group: the valve takes both or neither.
      const owner = item.owner?.to ?? COLLABORATORS['DevOps Lead'];
      const recipients = [...new Set(item.owner?.fallback || !item.owner ? [owner, COLLABORATORS['Tech Lead']] : [owner])];
      const group = recipients.length > 1 ? `${pr}@${String(head).slice(0, 9)}:ready` : undefined;
      for (const to of recipients) add({ action: 'ping', template: 'ping-approved', to, need: gateNote, group, reason: `approved at head ${sha7}, all required contexts green, not queued` });
      continue;
    }

    if (cls === 'required-check-failed') {
      // t/2352 (t/2191#1): a T2 PR whose failing required check is consult-hold-guard is WAITING for its consult round, not failing: no owner ping for the first CONSULT_WAIT_HOURS of the head.
      if (item.blocker.detail?.context === 'consult-hold-guard' && tierOf(facts.body) === 'T2') {
        const h = hoursSince(waitingSince(item), nowMs);
        if (h !== null && h < CONSULT_WAIT_HOURS) { skipped.push({ pr, reason: `awaiting-consult: a T2 PR whose only failing required check is consult-hold-guard (${Math.round(h)} h of ${CONSULT_WAIT_HOURS} h)` }); continue; }
      }
      // t/1927 rule 1: the same failing job(s) as main's newest completed ci.yml run is main's problem, told once to the Lead, not once per PR.
      if (failureBelongsToMain(config.main, item.failedJobs)) { mainRedPrs.push(pr); skipped.push({ pr, reason: `required check failure is main's (same failing job(s) as ${config.main.url}); the DevOps Lead gets one 'main is red' ping` }); continue; }
      if (config.main && config.main.ok === false) notes.push({ pr, note: `could not read main's newest ci.yml run (${String(config.main.reason ?? 'unknown').slice(0, 120)}); pinged per PR as before` });
      const run = (facts.runs ?? []).find((r) => r.path === REQUIRED_CONTEXT_PATHS[item.blocker.detail?.context]);
      if (run && RERUN_ALLOWED_PATHS.includes(run.path) && item.infra?.[run.id]) {
        const rerunKey = keyOf(pr, head, cls, 'rerun');
        if (keys[rerunKey]?.count >= MAX_RERUN_ATTEMPTS || (keys[rerunKey] && keys[rerunKey].done)) pingLead('a re-run did not clear the infra failure', 'rerun already done at this head');
        else add({ action: 'rerun', runIds: [run.id], reason: `infra/rate-limit signature in ${item.blocker.detail.context}` });
      } else pingOwner(`a required check failed (${item.blocker.detail?.context ?? 'unknown'}) and it is not an infra failure.`, 'real check failure');
      continue;
    }

    if (cls === 'stuck-required-run') {
      const d = item.blocker.detail ?? {};
      if (!(d.stuckMinutes > STUCK_RERUN_MINUTES)) { skipped.push({ pr, reason: `required run stuck ${d.stuckMinutes} min (re-run at over ${STUCK_RERUN_MINUTES})` }); continue; }
      const run = (facts.runs ?? []).find((r) => r.id === d.runId);
      const rerunKey = keyOf(pr, head, cls, 'rerun');
      if (!run || !RERUN_ALLOWED_PATHS.includes(run.path)) { pingLead(`a required run is stuck ${d.stuckMinutes} min and is not on the re-run allowlist.`, 'run not allowlisted'); continue; }
      if (keys[rerunKey]?.done || keys[rerunKey]?.count >= MAX_RERUN_ATTEMPTS) pingLead(`a required run is still stuck ${d.stuckMinutes} min after a re-run (run ${d.runId}).`, 'still stuck after the re-run');
      else add({ action: 'rerun', runIds: [d.runId], reason: `required run ${d.runId} stuck ${d.stuckMinutes} min` });
      continue;
    }

    if (cls === 'merge-conflict') { pingOwner('it has a merge conflict.', 'merge conflict'); continue; }
    if (cls === 'changes-requested-stale') { pingOwner('changes were requested and nothing was pushed since.', 'changes requested, stale'); continue; }
    if (cls === 'awaiting-design') { pingRole('Design', 'the Design gate', 'user-facing PR without the Design review'); continue; }
    if (cls === 'queued-stuck' || cls === 'armed-but-blocked' || cls === 'heal-failed') { pingLead(`class \`${cls}\` needs a person.`, `class ${cls}`); continue; }

    if (cls === 'idle') {
      // Waiting for a reviewer: green, nothing approved at the head, and waiting over REVIEW_WAIT_HOURS since the head landed.
      const since = waitingSince(item);
      if (green && !atHead.length && hoursSince(since, nowMs) > REVIEW_WAIT_HOURS) {
        const stale = staleApprovalRoles(reviews, head);
        const roles = stale.length ? stale : reviewerRolesFor(tierOf(facts.body));
        for (const role of roles) pingRole(role, stale.length ? `its approval was at an older head; please re-approve head ${sha7}` : 'no approval at this head', stale.length ? `approval of ${role} is stale after a push` : `waiting ${Math.round(hoursSince(since, nowMs))} h for a review at the current head`);
      } else skipped.push({ pr, reason: 'idle but not waiting on a review for over 2 h' });
      continue;
    }
    skipped.push({ pr, reason: `class ${cls} has no doctor action` });
  }

  annotateBlockers(items, actions, skipped, nowMs, notes);

  // t/2566: report only explicit parallel-train exceptions while another non-draft train for that area is open.
  // t/2815 (replaces the t/2816 per-day throttle; TL ruling t/2815#5). The notice follows each exception PR's STATE across runs, not its head: the ledger keeps the
  // last observed state per PR (`trainStates[pr] = { line, overlap, unreadable, sig }`). A readable exception that shares no file with another open non-draft train
  // of the area is NEVER notified at first sight, and a head move alone changes nothing. A notice is due only when it matters; the label never silences these:
  //   - it shares files with another train (first sight, a new or changed overlap, and again after any removal: the LAST state counts, so remove-then-re-add re-raises);
  //   - a file list is unreadable (once per failure episode; failure -> recovery -> failure fires again; a failed train-facts read for ANY PR counts as unreadable);
  //   - the `parallel-train:` line changed since the last state the doctor saw.
  // A transition that only REMOVES the overlap, or recovers a read, is recorded silently. Pre-t/2815 keys are not read. The label is advisory (its setter is unverifiable).
  const trainStateUpdates = [];
  const priorStates = ledger?.trainStates ?? {};
  const anyFactsFailed = items.some((i) => !i.ok);
  const activeTrainsByArea = new Map();
  for (const item of items) {
    if (!item.ok || !item.meta || !item.facts || item.facts.isDraft) continue;
    const area = trainArea(item.meta.headRef);
    if (!area) continue;
    const group = activeTrainsByArea.get(area) ?? [];
    group.push(item);
    activeTrainsByArea.set(area, group);
  }
  for (const [area, trains] of activeTrainsByArea) {
    // Lead review t/2815#10: a lone exception cannot be called disjoint while a PR read failed (the failed PR may be its competing train), so it is still examined then.
    if (trains.length < 2 && !anyFactsFailed) continue;
    for (const item of trains) {
      const reason = parallelTrainReason(item.facts.body);
      if (!reason) continue;
      const line = reason;   // the FULL raw line is what is compared and remembered (Lead review t/2815#12); only the text shown in the ping is cleaned and cut
      const shown = reason.replace(/[`\r\n]/g, ' ').slice(0, 200);
      const mine = item.trainFiles;   // string[] from the sweep, or null/absent when the read failed
      const others = new Set();
      let othersReadable = true;
      for (const other of trains) {
        if (other === item) continue;
        if (Array.isArray(other.trainFiles)) other.trainFiles.forEach((f) => others.add(f)); else othersReadable = false;
      }
      const unreadable = !Array.isArray(mine) || !othersReadable || anyFactsFailed;
      const overlap = Array.isArray(mine) ? [...new Set(mine)].filter((f) => others.has(f)).sort() : [];
      const sig = parallelTrainSig(line, overlap, unreadable);
      const last = priorStates[item.number] ?? null;
      const state = { line, overlap, unreadable, sig };
      const material = overlap.length > 0 || unreadable;
      let due = false;
      let why = null;
      if (!last) {
        if (material) due = true;   // TL ruling t/2815#5: a readable, disjoint exception is never notified at first sight, label or not
        why = 'first';
      } else if (last.sig !== sig) {
        if (unreadable && !last.unreadable) { due = true; why = 'unreadable'; }
        else if (last.line !== line) { due = true; why = 'line'; }
        else if (overlap.length && overlap.join('\n') !== (last.overlap ?? []).join('\n')) { due = true; why = 'overlap'; }
      }
      const key = keyOf(item.number, sig, 'parallel-train-notice', `ping-ping-parallel-train-${COLLABORATORS['Tech Lead']}`);
      if (due) actions.push({ pr: item.number, head: item.meta.headSha, class: 'parallel-train-notice', action: 'ping', key, reason: trains.length < 2 ? `parallel-train exception; a PR read failed, so another ${area} train may be open` : `parallel-train exception while ${trains.length - 1} other ${area} train(s) are open`, acting: false, mode: 'ping', to: COLLABORATORS['Tech Lead'], template: 'ping-parallel-train', sha7: shortSha(item.meta.headSha), line: shown, overlap, gateOverlap: overlap.filter((f) => isGateFile(f)), unreadable, why });
      trainStateUpdates.push({ pr: item.number, state, key: due ? key : null });
    }
  }
  // t/1927 rule 1: ONE ping to the DevOps Lead per main head sha (ledger key main-red@<sha>), when at least one PR was held back for it.
  if (mainRedPrs.length && config.main?.ok === true) {
    const key = mainRedKeyOf(config.main.headSha);
    if (!keys[key]) actions.push({ pr: null, head: config.main.headSha, class: 'main-red', action: 'ping', key, reason: `main's newest ci.yml run is red; ${mainRedPrs.length} PR(s) fail the same job(s)`, acting: false, mode: 'ping', to: COLLABORATORS['DevOps Lead'], template: 'ping-main-red', need: mainRedNeed(config.main, mainRedPrs), sha7: shortSha(config.main.headSha) });
  }

  // (f) approved-not-armed follow-up: one hour to the resolved owner/conductor; other classes keep their TL SLA escalation.
  for (const item of items) {
    if (!item.ok || !item.blocker || !item.meta) continue;
    const cls = item.blocker.class;
    if (item.facts.isDraft || (item.facts.labels ?? []).some((l) => HOLD_LABELS.includes(l)) || cls === 'held' || cls === 'consult-hold-aged') continue;
    const ek = episodeKeyOf(item.number, item.meta.headSha, cls);
    const first = episodes[ek];
    if (!first) continue;
    const ageH = (nowMs - Date.parse(first)) / 3600000;
    const level = escalationLevel(cls, ageH);
    if (level === 'conductor') {
      if (actions.some((a) => a.pr === item.number && a.class === cls)) continue;
      if (!Object.keys(keys).some((k) => k.startsWith(`${ek}:`))) continue; // the initial owner ping must have been recorded
      // t/3343: the hour runs from that ping, not from when the PR turned green, so a PR the small-change wait held is not chased the moment the wait ends.
      const told = Math.min(...Object.entries(keys).filter(([k]) => k.startsWith(`${ek}:`)).map(([, v]) => Date.parse(v.at)).filter(Number.isFinite));
      if (Number.isFinite(told) && nowMs - told < 3600000) continue;
      const to = item.owner?.to ?? COLLABORATORS['DevOps Lead'];
      const key = keyOf(item.number, item.meta.headSha, cls, 'ping-ping-conductor-escalation');
      if (keys[key]) continue;
      actions.push({ pr: item.number, head: item.meta.headSha, class: cls, action: 'ping', key, reason: 'approved-not-armed remained unresolved for at least one hour', acting: false, mode: 'ping', to, template: 'ping-conductor', ownerWhy: ownerWhyOf(item.owner), need: 'still approved, green and not queued after one hour', sha7: shortSha(item.meta.headSha) });
      continue;
    }
    if (level !== 'tl') continue;
    if (!actions.some((a) => a.pr === item.number && a.class === cls) && !Object.keys(keys).some((k) => k.startsWith(`${ek}:`))) continue; // nothing was ever raised for it
    const key = keyOf(item.number, item.meta.headSha, cls, 'ping-ping-tl-escalation');
    if (keys[key]) continue;
    actions.push({ pr: item.number, head: item.meta.headSha, class: cls, action: 'ping', key, reason: 'unresolved past the TL SLA', acting: false, mode: 'ping', to: COLLABORATORS['Tech Lead'], template: 'ping-tl', ownerWhy: ownerWhyOf(item.owner), need: `still unresolved (${Math.round(ageH)} h). Owner and reviewers were already pinged.`, sha7: shortSha(item.meta.headSha) });
  }
  return { actions, skipped, notes, trainStateUpdates };
}

/**
 * PURE (t/1723, Security p/131#291). The daily cap is a HARD stop, not a free setting: a whole number from DAILY_CAP_FLOOR to DAILY_CAP_CEILING, given as a number or as
 * digits only. 0, a negative number, NaN, Infinity, a fraction, '1e3', '0x10', 'unlimited', an empty or missing value are REFUSED with an ActionableError
 * (Goal / Problem / Location / Next Steps); nothing is silently replaced by the default. Returns the integer.
 */
export function validateDailyCap(value) {
  const ok = (typeof value === 'number' && Number.isInteger(value)) || (typeof value === 'string' && /^[0-9]{1,6}$/.test(value));
  const n = ok ? Number(value) : NaN;
  if (Number.isInteger(n) && n >= DAILY_CAP_FLOOR && n <= DAILY_CAP_CEILING) return n;
  const err = new Error([
    'Goal: set the PR doctor daily action cap (t/1723)',
    `Problem: ${JSON.stringify(value)} is not a whole number from ${DAILY_CAP_FLOOR} to ${DAILY_CAP_CEILING}; a cap outside that range, or none, would stop braking the doctor.`,
    'Location: operations/devops/pr-doctor-decide.mjs validateDailyCap (the sweep option --max-actions-per-day)',
    `Next Steps: omit the option (the default is ${MAX_ACTIONS_PER_DAY}) or pass a whole number from ${DAILY_CAP_FLOOR} to ${DAILY_CAP_CEILING}; raising the ceiling needs Security.`,
  ].join('\n'));
  err.name = 'ActionableError';
  throw err;
}

/** PURE. Has the valve ping for this UTC day and cause already been sent (recorded in the ledger)? Causes: 'daily-cap' and 'per-run-cap'. */
export function valveAlreadySent(ledger, nowMs, cause) {
  return Boolean(ledger?.valve?.[`${new Date(nowMs).toISOString().slice(0, 10)}:${cause}`]);
}

/**
 * PURE. The valve: keep at most MAX_ACTIONS_PER_RUN this run and MAX_ACTIONS_PER_DAY per UTC day (counting what the ledger already holds
 * for today). Returns { run, dropped, hit, cause, overCap }. `hit` is a reason string when anything was dropped.
 *
 * t/2143 (Lead p/233#1350; the 12-12 cap hit dropped the first red-monitor ping for a UTC day): a RED-MONITOR ping (`monitor: true`, and only that class) is not held
 * behind the PR pings: every PR-ping class stops at the cap exactly as before, a monitor ping is let through up to a HARD ceiling of perDay + MONITOR_OVER_CAP per UTC day and beyond that
 * it is dropped and logged like any other. A monitor ping still COUNTS in the day total (recordResults), so every number stays truthful; `overCap` is how many actions today stand above
 * perDay (only monitor pings can: PR pings never pass the cap).
 */
export function applyValve(actions, ledger, nowMs, { perRun = MAX_ACTIONS_PER_RUN, perDay = MAX_ACTIONS_PER_DAY } = {}) {
  perDay = validateDailyCap(perDay);   // t/1723: a refused cap throws; the valve never runs on a free setting
  if (!Number.isInteger(perRun) || perRun < 1) throw new Error(`the per-run cap ${JSON.stringify(perRun)} must be a whole number of at least 1`);
  perRun = Math.min(perRun, perDay);   // a daily cap below the per-run cap lowers the per-run cap too
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const usedToday = Number(ledger?.days?.[day] ?? 0);
  const room = Math.max(0, Math.min(perRun, perDay - usedToday));
  const run = [];
  const dropped = [];
  const size = new Map();
  const prActions = actions.filter((a) => !a.monitor);
  for (const a of prActions) if (a.group) size.set(a.group, (size.get(a.group) ?? 0) + 1);
  const fits = new Map();   // a group is decided once, at its first member: both of a pair go this run, or neither (t/1673)
  for (const a of prActions) {
    if (!a.group) { (run.length < room ? run : dropped).push(a); continue; }
    if (!fits.has(a.group)) fits.set(a.group, run.length + size.get(a.group) <= room);
    (fits.get(a.group) ? run : dropped).push(a);
  }
  const prDropped = dropped.length;
  // t/2143: the red-monitor class, bounded by the hard ceiling (what PR pings took this run is already in run.length)
  const ceiling = perDay + MONITOR_OVER_CAP;
  // t/2145 (Security p/131#416 (1)): monitor pings have their OWN per-run bound (perRun), so a second monitored file cannot lift it, and PR pings do not use it up.
  let monitorRoom = Math.max(0, ceiling - usedToday - run.length);
  let monitorRunRoom = perRun;
  let monitorDroppedCeiling = 0;
  let monitorDroppedRun = 0;
  for (const a of actions) {
    if (!a.monitor) continue;
    if (monitorRoom <= 0) { dropped.push(a); monitorDroppedCeiling += 1; }
    else if (monitorRunRoom <= 0) { dropped.push(a); monitorDroppedRun += 1; }
    else { run.push(a); monitorRoom -= 1; monitorRunRoom -= 1; }
  }
  const overCap = Math.max(0, usedToday + run.length - perDay);
  // t/2145 (Security (2), TL p/9#1810 (b)): every dropped class has its OWN cause, so the once-a-day valve ping of one cause never suppresses another's. hits: [{ cause, hit }]
  const hits = [];
  if (prDropped) {
    const daily = usedToday + prActions.length > perDay && room < perRun;
    hits.push(daily ? { cause: 'daily-cap', hit: `${perDay} actions per UTC day (${usedToday} used)` } : { cause: 'per-run-cap', hit: `${perRun} actions per run (${prActions.length} wanted)` });
  }
  if (monitorDroppedCeiling) hits.push({ cause: 'monitor-ceiling', hit: `${ceiling} actions per UTC day counting red-monitor pings, the hard ceiling of ${perDay} + ${MONITOR_OVER_CAP} (${usedToday} used)` });
  if (monitorDroppedRun && !hits.some((h) => h.cause === 'per-run-cap')) hits.push({ cause: 'per-run-cap', hit: `${perRun} red-monitor pings per run (${monitorDroppedRun + perRun} wanted)` });
  return { run, dropped, hit: hits[0]?.hit ?? null, cause: hits[0]?.cause ?? null, hits, overCap };
}

/** PURE. The words the valve-hit ping carries (t/2143 (4)): the reason, plus how many red-monitor pings stand over the daily cap today. */
export function valveNeedText(hit, overCap, perDay, hits = null) {
  // t/2145: when BOTH PR pings and monitor pings were dropped, the text names both causes
  if (hits && hits.length > 1) hit = hits.map((h) => `${h.cause}: ${h.hit}`).join('; and ');
  return overCap > 0 ? `${hit}; ${overCap} red-monitor ping(s) have passed over the cap of ${perDay} today (hard ceiling ${perDay + MONITOR_OVER_CAP})` : hit;
}

/** PURE. Is this parsed ledger usable? A ledger the sweep cannot trust makes it act on nothing (Security t/1495#5 (5)). */
export function ledgerProblem(ledger) {
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) return 'not an object';
  if (ledger.version !== 1) return `unknown version ${JSON.stringify(ledger.version)}`;
  if (!ledger.keys || typeof ledger.keys !== 'object' || Array.isArray(ledger.keys)) return 'keys is not an object';
  for (const [k, v] of Object.entries(ledger.keys)) {
    if (!/^(?:#\d+@[0-9a-f]{1,9}:[a-z-]+:[A-Za-z0-9._:@-]+|main-red@[0-9a-f]{1,9})$/.test(k)) return `a key has an unexpected shape`;
    if (!v || typeof v !== 'object' || typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at))) return 'an entry has no valid time';
  }
  const mp = monitorsProblem(ledger.monitors);   // t/2136: the monitored workflows' per-job streaks
  if (mp) return mp;
  if (ledger.trainStates !== undefined) {   // t/2815: the last parallel-train state seen per PR
    if (!ledger.trainStates || typeof ledger.trainStates !== 'object' || Array.isArray(ledger.trainStates)) return 'trainStates is not an object';
    for (const [k, v] of Object.entries(ledger.trainStates)) {
      if (!/^\d+$/.test(k) || !v || typeof v.sig !== 'string' || !Array.isArray(v.overlap) || typeof v.line !== 'string') return 'a trainStates entry has an unexpected shape';
    }
  }
  const dp = digestProblem(ledger.digest);   // t/2999: today's stalled-list progress
  if (dp) return dp;
  if (ledger.valve !== undefined) {   // t/1723: when the valve ping was last sent, per UTC day and cause
    if (!ledger.valve || typeof ledger.valve !== 'object' || Array.isArray(ledger.valve)) return 'valve is not an object';
    for (const [k, v] of Object.entries(ledger.valve)) {
      if (!/^\d{4}-\d{2}-\d{2}:(daily-cap|per-run-cap|monitor-ceiling)$/.test(k)) return 'a valve key has an unexpected shape';
      if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) return 'a valve entry has no valid time';
    }
  }
  return null;
}

/** PURE. The ledger after recording `done` actions (those that actually succeeded) at nowMs, plus first-seen episodes. Returns a NEW object. */
export function recordResults(ledger, { done = [], attempted = [], seen = [], valve = [], monitors = null, trainStates = null, digest = null }, nowMs) {
  const next = { version: 1, keys: { ...(ledger?.keys ?? {}) }, episodes: { ...(ledger?.episodes ?? {}) }, days: { ...(ledger?.days ?? {}) } };
  // t/2136: the monitored workflows' per-job state (`monitors`: { [file]: state }) replaces the old one for the files given; files not given keep theirs.
  const keptMonitors = { ...(ledger?.monitors ?? {}), ...(monitors ?? {}) };
  if (Object.keys(keptMonitors).length) next.monitors = keptMonitors;
  // t/2815: the parallel-train states of the PRs observed this run replace the old map (a PR no longer observed is dropped); null leaves it as it was.
  const keptStates = trainStates ?? ledger?.trainStates;
  if (keptStates && Object.keys(keptStates).length) next.trainStates = keptStates;
  const keptDigest = digest ?? ledger?.digest;   // t/2999
  if (keptDigest) next.digest = keptDigest;
  const at = new Date(nowMs).toISOString();
  const day = at.slice(0, 10);
  // t/1723: the valve pings sent this run ('daily-cap' / 'per-run-cap'), kept for 8 UTC days so the file stays small.
  const cutoff = new Date(nowMs - 8 * 86400000).toISOString().slice(0, 10);
  const marks = Object.fromEntries(Object.entries(ledger?.valve ?? {}).filter(([k]) => k.slice(0, 10) >= cutoff));
  for (const cause of valve) marks[`${day}:${cause}`] = at;
  if (Object.keys(marks).length) next.valve = marks;
  for (const a of done) {
    if (a.monitor || a.digest) { for (const d of a.days ?? [a.day ?? day]) next.days[d] = (next.days[d] ?? 0) + 1; continue; }   // t/2136, t/2999: counted in the daily valve; state is in `monitors` / `digest`, not in `keys`
    const prior = next.keys[a.key];
    next.keys[a.key] = { at, count: (prior?.count ?? 0) + 1, done: a.action === 'rerun' ? true : prior?.done };
    if (!a.reserved) for (const d of a.days ?? [day]) next.days[d] = (next.days[d] ?? 0) + 1;   // t/2999: the day(s) the send could land in; a reserved one was counted before it went
  }
  // A re-run GitHub REFUSED is an attempt, not a success: it counts toward MAX_RERUN_ATTEMPTS (then the DevOps Lead is pinged) but is not `done` and not in the day count.
  for (const a of attempted) next.keys[a.key] = { at, count: (next.keys[a.key]?.count ?? 0) + 1, done: next.keys[a.key]?.done };
  for (const s of seen) if (!next.episodes[s]) next.episodes[s] = at;
  return next;
}

/** PURE (t/2815). The trainStates map to persist: each observed PR's new state once its notice (if any) was sent; a PR whose notice did not go out keeps its OLD state so the next run retries. */
export function nextTrainStates(updates, prior, doneKeys) {
  const out = {};
  for (const u of updates ?? []) {
    if (u.key && !doneKeys.has(u.key)) { if (prior?.[u.pr]) out[u.pr] = prior[u.pr]; continue; }
    out[u.pr] = u.state;
  }
  return out;
}

/** PURE. The episode keys to record as first-seen for the blocked PRs of this run. */
export function episodesToSee(items) {
  return items.filter((i) => i.ok && i.blocker && !['held', 'consult-hold-aged'].includes(i.blocker.class)).map((i) => episodeKeyOf(i.number, i.meta.headSha, i.blocker.class));
}
