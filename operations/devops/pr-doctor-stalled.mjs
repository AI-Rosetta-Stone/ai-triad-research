// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2999 (D-251), part C: the daily list of every stalled open PR, drafts and held PRs included. PURE: facts and times come in, lines and
// action items go out. Off unless the sweep is run with --chase-stalled (DevOps Lead, t/2999#7): merging this changes nothing that is sent.
//
// SECURITY: a message is built only from PR numbers, hours, role names from fixed lists, collaborator labels and fixed words. No PR title,
// body, comment, `Held:` reason or unrecognised `Requires:` word is ever copied into it.
//
// "Stalled" = no push and no review for STALL_HOURS. The push time is GitHub's branch-activity record for the head (facts.pushedAt). It is
// never guessed from a commit date: unknown stays unknown, and such a PR is listed unless a review shows it is active.

import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';
import { latestRoleVerdicts, requiresVerdict } from './role-review-verdicts.mjs';
import { T1_REVIEWER_ROLES, normalizeRole, parseTier } from './t1-approval-guard-predicate.mjs';
import { BLOCKING_REVIEW_ASSOCIATIONS } from './merge-approval-verdict.mjs';

export const STALL_HOURS = 24;
export const DIGEST_HOUR_ET = 8;          // 08:00 US Eastern, DST included
export const LINES_PER_PART = 15;
export const MAX_DIGEST_TRIES = 3;        // unconfirmed sends a day: an unconfirmed ping may have been written, so retries are bounded
const FAR_FUTURE_PUSH = '9999-12-31T23:59:59Z';   // as merge-approval does: a comment can block, never approve

const etFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
/** PURE. The US Eastern calendar day and hour of an instant. */
export function easternDayHour(nowMs) {
  const p = Object.fromEntries(etFmt.formatToParts(new Date(nowMs)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** PURE. Is something still to be sent today? */
export function digestDue(state, nowMs) {
  const { day, hour } = easternDayHour(nowMs);
  if (hour < DIGEST_HOUR_ET) return false;
  if (state?.day !== day) return true;
  if (state.tries >= MAX_DIGEST_TRIES) return false;
  return !(state.listed && !state.pending.length);
}

/** PURE. The history the list reads: every page when pr-facts had to fetch them, else the one page every rule reads. */
const historyOf = (facts) => (facts.stallHistory ? { ...facts.roleReview, ...facts.stallHistory } : facts.roleReview ?? {});

/** PURE. The newest sign of life: the push of this head, or a later review / reviewer comment. */
export function lastActivity(facts) {
  const pushMs = Date.parse(facts.pushedAt ?? '');
  const rr = historyOf(facts);
  const times = [pushMs];
  for (const r of rr.reviews ?? []) times.push(Date.parse(r.submittedAt ?? ''));
  for (const c of rr.comments ?? []) if (c.login === REVIEWER_APP_REST_LOGIN) times.push(Date.parse(c.createdAt ?? ''));
  const known = times.filter(Number.isFinite);
  return { atMs: known.length ? Math.max(...known) : null, pushKnown: Number.isFinite(pushMs), incomplete: !!facts.historyIncomplete };
}

/** PURE. What the merge gate still wants at this head: { missing: [role], changes: [role], notes: [fixed words] }. SO first, Tech Lead last. */
export function reviewState(facts) {
  const rr = historyOf(facts);
  const login = rr.reviewerAppLogin;
  const reviews = (rr.reviews ?? []).filter((r) => r.login === login || BLOCKING_REVIEW_ASSOCIATIONS.includes(r.authorAssociation));
  const comments = (rr.comments ?? []).filter((c) => c.login === login);
  const slots = latestRoleVerdicts({ reviews, comments, reviewerAppLogin: login, headSha: rr.headSha, lastPushAt: FAR_FUTURE_PUSH, mode: 'gate' });
  const approved = new Set();
  const changes = [];
  for (const s of slots.values()) {
    if (s.kind === 'approved' && s.atHead) approved.add(normalizeRole(s.role));
    if (s.kind === 'changes_requested') changes.push(s.source === 'human-review' || String(s.role).startsWith('@') ? 'a maintainer' : knownRole(s.role));
  }
  const has = (role) => approved.has(normalizeRole(role));
  const missing = new Set();
  const notes = [];
  const rq = requiresVerdict({ reviews, headSha: rr.headSha, reviewerAppLogin: login, description: facts.body ?? '' });
  for (const r of rq.missing) missing.add(r);
  if (rq.unknown.length) notes.push('unrecognised Requires line');
  const tier = parseTier(facts.body ?? '') ?? 'T1';
  if (tier === 'T2') {
    if (!has('Second Opinion') && !has('PI via ticket')) missing.add('Second Opinion');
    if (!has('Tech Lead')) missing.add('Tech Lead');
  } else if (tier === 'T1' && !T1_REVIEWER_ROLES.some(has)) missing.add('a T1 reviewer');
  const failed = facts.mergeApproval?.failedRules ?? [];
  if (failed.includes('A gate-files') && !has('Tech Lead') && !has('Security')) missing.add('Security');
  if (failed.includes('D design-gate')) missing.add('Design');
  if (facts.historyIncomplete) notes.push('reviews beyond the first page not read');
  if (!facts.mergeApproval?.readable) notes.push('merge-approval unreadable');
  else if (facts.mergeApproval.state === 'missing') notes.push('merge-approval has not run');
  for (const c of changes) missing.delete(c);   // a standing request is the owner's move, not a missing review
  const rank = (r) => (r === 'Second Opinion' ? 0 : r === 'Tech Lead' ? 2 : 1);
  return { missing: [...missing].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)), changes: [...new Set(changes)].sort(), notes };
}

const HOLD_LABELS = ['consult-hold', 'no-auto-enqueue', 'awaiting-pi', 'joint-gv'];
const ROLE_WORDS = ['Second Opinion', 'Tech Lead', 'Quality', 'Security', 'Design', 'PI via ticket'];
/** PURE. A role name from the fixed list, never the text somebody typed. */
function knownRole(role) { return ROLE_WORDS.find((k) => normalizeRole(k) === normalizeRole(role)) ?? 'an unrecognised role'; }

/** PURE. Who this PR waits on, in fixed words. `owner` is a collaborator label from the sweep, or null. */
export function waitsOn(item, owner) {
  const who = owner ? `owner ${owner}` : 'owner unknown';
  const parts = [];
  if (item.facts.isConflicting) parts.push(`merge conflict (${who})`);
  const s = reviewState(item.facts);
  if (s.changes.length) parts.push(`changes requested by ${s.changes.join(', ')} (${who})`);
  if (item.blocker?.class === 'required-check-failed') parts.push(`red required check (${who})`);
  if (s.missing.length) parts.push(`review from ${s.missing.join(', ')}`);
  if (!parts.length) parts.push(who);
  return [...parts, ...s.notes].join('; ');
}

/**
 * PURE. Every stalled PR as { pr, hours, text }. A PR whose facts could not be read, or whose history is incomplete, is listed, never dropped.
 * `items`: the sweep's results ({ ok, number, draft, facts, blocker }); `ownerLabel(number)`: a collaborator label or null.
 */
export function stalledEntries(items, nowMs, { ownerLabel = () => null } = {}) {
  const out = [];
  for (const it of [...items].sort((a, b) => a.number - b.number)) {
    if (!it.ok) { out.push({ pr: it.number, hours: null, text: `#${it.number}${it.draft ? ' draft' : ''}: could not be read` }); continue; }
    const { atMs, pushKnown, incomplete } = lastActivity(it.facts);
    const hours = atMs == null ? null : Math.max(0, Math.floor((nowMs - atMs) / 3600000));
    if (hours != null && hours < STALL_HOURS && !incomplete) continue;
    const marks = [it.facts.isDraft ? 'draft' : null, HOLD_LABELS.some((l) => it.facts.labels?.includes(l)) ? 'held' : null].filter(Boolean);
    const age = hours == null ? 'age unknown' : pushKnown ? `${hours} h` : `no review for ${hours} h`;
    const doubt = [pushKnown ? null : 'push time unknown', incomplete ? 'history incomplete' : null].filter(Boolean);
    out.push({ pr: it.number, hours, text: `#${it.number} ${age}${marks.length ? ` [${marks.join(', ')}]` : ''}: ${waitsOn(it, ownerLabel(it.number))}${doubt.length ? ` (${doubt.join('; ')})` : ''}` });
  }
  return out;
}

/**
 * PURE. Today's work: what an earlier run did not get confirmed, plus (once a day) today's stalled PRs. An undelivered PR keeps the day it
 * was first listed, across midnight and restarts, until a send of it is confirmed.
 */
export function planDigest(state, entries, nowMs) {
  const { day } = easternDayHour(nowMs);
  const today = state?.day === day;
  if (today && state.listed) return { day, pending: state.pending, sent: state.sent, tries: state.tries };
  const pending = [...(state?.pending ?? [])];
  const have = new Set(pending.map((p) => p.pr));
  for (const e of entries) if (!have.has(e.pr)) pending.push({ pr: e.pr, day, hours: e.hours });
  return { day, pending, sent: 0, tries: today ? state.tries : 0 };
}

/**
 * PURE. The messages still to send: [{ prs, body }]. `open` is the set of PR numbers still open, for a carried entry that no longer stalls.
 * Nothing is truncated: more PRs mean more parts.
 */
export function digestParts(plan, entries, open, { linesPerPart = LINES_PER_PART } = {}) {
  const now = new Map(entries.map((e) => [e.pr, e]));
  const carried = plan.pending.filter((p) => p.day !== plan.day).length;
  const lines = plan.pending.map((p) => {
    const e = now.get(p.pr);
    const late = p.day === plan.day ? '' : `first listed ${p.day}, not delivered then`;
    if (e) return { pr: p.pr, text: late ? `${e.text} (${late})` : e.text };
    return { pr: p.pr, text: `#${p.pr}${p.hours == null ? '' : ` ${p.hours} h`}: listed ${p.day}, not delivered then; ${open.has(p.pr) ? 'active since' : 'now closed or merged'}` };
  });
  const parts = [];
  const total = Math.ceil(lines.length / linesPerPart);
  for (let i = 0; i < lines.length; i += linesPerPart) {
    const chunk = lines.slice(i, i + linesPerPart);
    const head = `PR doctor daily stalled list (t/2999), ${plan.day}${plan.sent ? ', continued' : ''}: ${lines.length} PR(s) with no push and no review for ${STALL_HOURS} h still to report${carried ? ` (${carried} from earlier days)` : ''}${total > 1 ? `, part ${parts.length + 1} of ${total}` : ''}.`;
    parts.push({ prs: chunk.map((l) => l.pr), body: [head, ...chunk.map((l) => l.text)].join('\n') });
  }
  return parts;
}

/** PURE. The `digest` field after this run: what is still unconfirmed, and how many sends today went unconfirmed. */
export function nextDigestState(plan, confirmed, unconfirmed = 0) {
  const done = new Set(confirmed);
  return { day: plan.day, listed: true, pending: plan.pending.filter((p) => !done.has(p.pr)), sent: plan.sent + done.size, tries: plan.tries + unconfirmed };
}

/** PURE. The ledger is untrusted input: null when the `digest` field has the expected shape. No text is stored, so none can be injected. */
export function digestProblem(d) {
  if (d === undefined) return null;
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const count = (n) => Number.isInteger(n) && n >= 0;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'digest is not an object';
  if (!DAY.test(d.day ?? '') || typeof d.listed !== 'boolean' || !count(d.sent) || !count(d.tries)) return 'digest has an unexpected shape';
  if (d.failedDay !== undefined && !DAY.test(d.failedDay)) return 'digest has an unexpected shape';
  if (!Array.isArray(d.pending) || !d.pending.every((p) => p && Number.isInteger(p.pr) && p.pr > 0 && DAY.test(p.day ?? '') && (p.hours === null || count(p.hours)))) return 'digest.pending is not a list of listed PRs';
  return null;
}
