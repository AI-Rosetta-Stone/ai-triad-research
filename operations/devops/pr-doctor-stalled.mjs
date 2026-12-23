// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2999 (D-251), part C: the daily list of every stalled open PR, drafts and held PRs included. PURE: facts and times come in, lines and
// action items go out. Off unless the sweep is run with --chase-stalled (DevOps Lead, t/2999#7): merging this changes nothing that is sent.
//
// SECURITY: a message is built only from PR numbers, hours, role names from fixed lists, collaborator labels and fixed words. No PR title,
// body, comment, `Held:` reason or unrecognised `Requires:` word is ever copied into it.
//
// "Stalled" = no push and no review for STALL_HOURS. The push time is when GitHub first started a workflow run for the head
// (facts.headFirstSeenAt); a commit date is set by the author and is only the fallback, marked as such.

import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';
import { latestRoleVerdicts, requiresVerdict } from './role-review-verdicts.mjs';
import { T1_REVIEWER_ROLES, normalizeRole, parseTier } from './t1-approval-guard-predicate.mjs';
import { BLOCKING_REVIEW_ASSOCIATIONS } from './merge-approval-verdict.mjs';

export const STALL_HOURS = 24;
export const DIGEST_HOUR_ET = 8;          // 08:00 US Eastern, DST included
export const LINES_PER_PART = 15;
const FAR_FUTURE_PUSH = '9999-12-31T23:59:59Z';   // as merge-approval does: a comment can block, never approve
const PAGE = 100;                                 // pr-facts reads one page of reviews and of comments

const etFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
/** PURE. The US Eastern calendar day and hour of an instant. */
export function easternDayHour(nowMs) {
  const p = Object.fromEntries(etFmt.formatToParts(new Date(nowMs)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** PURE. Is today's list still to be sent? */
export function digestDue(state, nowMs) {
  const { day, hour } = easternDayHour(nowMs);
  return hour >= DIGEST_HOUR_ET && !(state?.day === day && state?.complete === true);
}

/** PURE. The newest sign of life: the head's first workflow run, or a later review / reviewer comment. */
export function lastActivity(facts) {
  const seen = Date.parse(facts.headFirstSeenAt ?? '');
  const committed = Date.parse(facts.roleReview?.lastPushAt ?? '');
  const pushMs = Number.isFinite(seen) ? seen : committed;
  const times = [pushMs];
  for (const r of facts.roleReview?.reviews ?? []) times.push(Date.parse(r.submittedAt ?? ''));
  for (const c of facts.roleReview?.comments ?? []) if (c.login === REVIEWER_APP_REST_LOGIN) times.push(Date.parse(c.createdAt ?? ''));
  const known = times.filter(Number.isFinite);
  const truncated = (facts.roleReview?.reviews?.length ?? 0) >= PAGE || (facts.roleReview?.comments?.length ?? 0) >= PAGE;
  return { atMs: known.length ? Math.max(...known) : null, pushKnown: Number.isFinite(seen), truncated };
}

/** PURE. What the merge gate still wants at this head: { missing: [role], changes: [role], notes: [fixed words] }. SO first, Tech Lead last. */
export function reviewState(facts) {
  const rr = facts.roleReview ?? {};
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
  if (!facts.mergeApproval?.readable) notes.push('merge-approval unreadable');
  else if (facts.mergeApproval.state === 'missing') notes.push('merge-approval has not run');
  for (const c of changes) missing.delete(c);   // a standing request is the owner's move, not a missing review
  const rank = (r) => (r === 'Second Opinion' ? 0 : r === 'Tech Lead' ? 2 : 1);
  return { missing: [...missing].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)), changes: [...new Set(changes)].sort(), notes };
}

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
 * PURE. Every stalled PR as { pr, text }. A PR whose facts could not be read is listed, never dropped.
 * `items`: the sweep's results ({ ok, number, draft, facts, blocker }); `ownerLabel(number)`: a collaborator label or null.
 */
export function stalledEntries(items, nowMs, { ownerLabel = () => null } = {}) {
  const out = [];
  for (const it of [...items].sort((a, b) => a.number - b.number)) {
    if (!it.ok) { out.push({ pr: it.number, text: `#${it.number}${it.draft ? ' draft' : ''}: could not be read` }); continue; }
    const { atMs, pushKnown, truncated } = lastActivity(it.facts);
    const hours = atMs == null ? null : Math.floor((nowMs - atMs) / 3600000);
    if (hours != null && hours < STALL_HOURS) continue;
    const marks = [it.facts.isDraft ? 'draft' : null, it.facts.labels?.includes('consult-hold') || it.facts.labels?.includes('no-auto-enqueue') || it.facts.labels?.includes('awaiting-pi') || it.facts.labels?.includes('joint-gv') ? 'held' : null].filter(Boolean);
    const age = hours == null ? 'age unknown' : `${hours} h`;
    const doubt = [pushKnown ? null : 'push time unknown', truncated ? 'history may be incomplete' : null].filter(Boolean);
    out.push({ pr: it.number, text: `#${it.number} ${age}${marks.length ? ` [${marks.join(', ')}]` : ''}: ${waitsOn(it, ownerLabel(it.number))}${doubt.length ? ` (${doubt.join('; ')})` : ''}` });
  }
  return out;
}

/**
 * PURE. The messages still to send today: [{ prs, body }]. `state` is the ledger's `digest`; PRs already confirmed sent today are left out,
 * so a run stopped by the valve or a failed send carries on where it was. Nothing is truncated: more PRs mean more parts.
 */
export function digestParts(entries, state, nowMs, { linesPerPart = LINES_PER_PART } = {}) {
  const { day } = easternDayHour(nowMs);
  const sent = new Set(state?.day === day ? state.sent ?? [] : []);
  const todo = entries.filter((e) => !sent.has(e.pr));
  const parts = [];
  const total = Math.ceil(todo.length / linesPerPart);
  for (let i = 0; i < todo.length; i += linesPerPart) {
    const chunk = todo.slice(i, i + linesPerPart);
    const head = `PR doctor daily stalled list (t/2999), ${day}${sent.size ? ', continued' : ''}: ${todo.length} PR(s) with no push and no review for ${STALL_HOURS} h${total > 1 ? `, part ${parts.length + 1} of ${total}` : ''}.`;
    parts.push({ prs: chunk.map((e) => e.pr), body: [head, ...chunk.map((e) => e.text)].join('\n') });
  }
  return parts;
}

/** PURE. The `digest` field after this run: what was confirmed sent today, and whether that is everything. */
export function nextDigestState(state, entries, sentNow, nowMs) {
  const { day } = easternDayHour(nowMs);
  const sent = [...new Set([...(state?.day === day ? state.sent ?? [] : []), ...sentNow])].sort((a, b) => a - b);
  const done = new Set(sent);
  return { day, sent, complete: entries.every((e) => done.has(e.pr)) };
}

/** PURE. The ledger is untrusted input: null when the `digest` field has the expected shape. */
export function digestProblem(d) {
  if (d === undefined) return null;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'digest is not an object';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.day ?? '') || typeof d.complete !== 'boolean') return 'digest has an unexpected shape';
  if (!Array.isArray(d.sent) || !d.sent.every((n) => Number.isInteger(n) && n > 0)) return 'digest.sent is not a list of PR numbers';
  return null;
}
