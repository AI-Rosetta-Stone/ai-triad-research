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
export const MAX_KEPT = 10_000;           // entries or unread PR numbers the ledger holds: far above what the 10-page PR list can return
/** Why the list could not be made: the ledger keeps the code, never text. */
export const NEEDS = Object.freeze({
  list: 'the open PRs could not be listed or the API budget was refused',
  time: 'the run budget ran out before every PR was read',
  stage: 'the open PRs could not be read within the limits of the list',
  unchecked: 'some PRs could not be checked yet',
});
const FAR_FUTURE_PUSH = '9999-12-31T23:59:59Z';   // as merge-approval does: a comment can block, never approve

const etFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
/** PURE. The US Eastern calendar day and hour of an instant. */
export function easternDayHour(nowMs) {
  const p = Object.fromEntries(etFmt.formatToParts(new Date(nowMs)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** PURE. Is something still to be sent or read today? */
export function digestDue(state, nowMs) {
  const { day, hour } = easternDayHour(nowMs);
  if (hour < DIGEST_HOUR_ET) return false;
  if (state?.day !== day) return true;
  if (state.tries >= MAX_DIGEST_TRIES) return false;
  return !(state.listed && !state.pending.length && !state.unread.length);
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

/** PURE. What the merge gate still wants at this head: { missing: [role], changes: [role], notes: [codes] }. SO first, Tech Lead last. */
export function reviewState(facts) {
  const rr = historyOf(facts);
  const login = rr.reviewerAppLogin;
  const reviews = (rr.reviews ?? []).filter((r) => r.login === login || BLOCKING_REVIEW_ASSOCIATIONS.includes(r.authorAssociation));
  const comments = (rr.comments ?? []).filter((c) => c.login === login);
  const slots = latestRoleVerdicts({ reviews, comments, reviewerAppLogin: login, headSha: rr.headSha, lastPushAt: FAR_FUTURE_PUSH, mode: 'gate' });
  const approved = new Set();
  const changes = [];
  const changesAt = [];   // t/2999 B: when each standing request was made, and whether it is bound to this head
  for (const s of slots.values()) {
    if (s.kind === 'approved' && s.atHead) approved.add(normalizeRole(s.role));
    if (s.kind === 'changes_requested' && Number.isFinite(Date.parse(s.at ?? ''))) changesAt.push({ atMs: Date.parse(s.at), atHead: !!s.atHead });
    if (s.kind === 'changes_requested') changes.push(s.source === 'human-review' || String(s.role).startsWith('@') ? 'a maintainer' : knownRole(s.role));
  }
  const has = (role) => approved.has(normalizeRole(role));
  const missing = new Set();
  const notes = [];
  const rq = requiresVerdict({ reviews, headSha: rr.headSha, reviewerAppLogin: login, description: facts.body ?? '' });
  for (const r of rq.missing) missing.add(knownRole(r));
  if (rq.unknown.length) notes.push('requires-unrecognised');
  const tier = parseTier(facts.body ?? '') ?? 'T1';
  if (tier === 'T2') {
    if (!has('Second Opinion') && !has('PI via ticket')) missing.add('Second Opinion');
    if (!has('Tech Lead')) missing.add('Tech Lead');
  } else if (tier === 'T1' && !T1_REVIEWER_ROLES.some(has)) missing.add('a T1 reviewer');
  const failed = facts.mergeApproval?.failedRules ?? [];
  if (failed.includes('A gate-files') && !has('Tech Lead') && !has('Security')) missing.add('Security');
  if (failed.includes('D design-gate')) missing.add('Design');
  if (!facts.mergeApproval?.readable) notes.push('approval-unreadable');
  else if (facts.mergeApproval.state === 'missing') notes.push('approval-missing');
  for (const c of changes) missing.delete(c);   // a standing request is the owner's move, not a missing review
  const rank = (r) => (r === 'Second Opinion' ? 0 : r === 'Tech Lead' ? 2 : 1);
  return { missing: [...missing].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)), changes: [...new Set(changes)].sort(), changesAt, notes };
}

const HOLD_LABELS = ['consult-hold', 'no-auto-enqueue', 'awaiting-pi', 'joint-gv'];
const ROLE_WORDS = ['Second Opinion', 'Tech Lead', 'Quality', 'Security', 'Design', 'PI via ticket', 'a T1 reviewer', 'a maintainer', 'an unrecognised role'];
/** PURE. A role name from the fixed list, never the text somebody typed. */
function knownRole(role) { return ROLE_WORDS.find((k) => normalizeRole(k) === normalizeRole(role)) ?? 'an unrecognised role'; }

const NOTE_WORDS = { 'requires-unrecognised': 'unrecognised Requires line', 'approval-unreadable': 'merge-approval unreadable', 'approval-missing': 'merge-approval has not run' };
const FLAGS = ['draft', 'held', 'conflict', 'red', 'push-unknown', 'incomplete', 'unreadable', 'active'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * PURE. One stalled PR as the ledger keeps it: numbers, a collaborator id and words from fixed lists, never PR text. So an entry that could
 * not be delivered is sent later as it was, and a tampered ledger cannot put words into a ping.
 */
export function entryOf(item, nowMs, owner = null) {
  const base = { pr: item.number, hours: null, flags: item.draft ? ['draft'] : [], changes: [], missing: [], notes: [], owner: null };
  if (!item.ok) return { ...base, flags: [...base.flags, 'unreadable'] };
  const { facts } = item;
  const { atMs, pushKnown, incomplete } = lastActivity(facts);
  const s = reviewState(facts);
  const flags = [
    facts.isDraft ? 'draft' : null, HOLD_LABELS.some((l) => facts.labels?.includes(l)) ? 'held' : null, facts.isConflicting ? 'conflict' : null,
    item.blocker?.class === 'required-check-failed' ? 'red' : null, pushKnown ? null : 'push-unknown', incomplete ? 'incomplete' : null,
  ].filter(Boolean);
  return { ...base, hours: atMs == null ? null : Math.max(0, Math.floor((nowMs - atMs) / 3600000)), flags, changes: s.changes, missing: s.missing, notes: s.notes, owner: UUID.test(owner ?? '') ? owner : null };
}

/** PURE. Does this entry belong on the list? Unreadable or incomplete always does; else only when nothing moved for STALL_HOURS. */
export const isStalled = (e) => e.flags.includes('unreadable') || e.flags.includes('incomplete') || e.hours == null || e.hours >= STALL_HOURS;

/** PURE. An entry's line. `names` maps a collaborator id to its name. */
export function entryText(e, names = {}) {
  const has = (f) => e.flags.includes(f);
  if (has('unreadable')) return `#${e.pr}${has('draft') ? ' draft' : ''}: could not be read`;
  const who = e.owner ? `owner ${names[e.owner] ?? e.owner}` : 'owner unknown';
  const parts = [];
  if (has('conflict')) parts.push(`merge conflict (${who})`);
  if (e.changes.length) parts.push(`changes requested by ${e.changes.join(', ')} (${who})`);
  if (has('red')) parts.push(`red required check (${who})`);
  if (e.missing.length) parts.push(`review from ${e.missing.join(', ')}`);
  if (!parts.length) parts.push(who);
  const marks = ['draft', 'held'].filter(has);
  const age = e.hours == null ? 'age unknown' : has('push-unknown') ? `no review for ${e.hours} h` : `${e.hours} h`;
  const doubt = [has('push-unknown') ? 'push time unknown' : null, has('incomplete') ? 'history incomplete' : null].filter(Boolean);
  return `#${e.pr} ${age}${marks.length ? ` [${marks.join(', ')}]` : ''}: ${[...parts, ...e.notes.map((n) => NOTE_WORDS[n])].join('; ')}${doubt.length ? ` (${doubt.join('; ')})` : ''}`;
}

/**
 * PURE. The list after this run's reads. An entry not yet confirmed delivered stays exactly as first listed, with its day; what is true of it
 * now goes beside it in `now`. `entries` are the stalled ones read this run, `unread` the PRs there was no time for, `open` the open PR
 * numbers (null when the list was not read).
 */
export function planDigest(state, { entries, unread, open }, nowMs) {
  const { day } = easternDayHour(nowMs);
  const same = state?.day === day;
  const read = new Map(entries.map((e) => [e.pr, e]));
  const left = (state?.pending ?? []).map((p) => {
    if (read.has(p.pr)) return { ...p, now: read.get(p.pr) };
    return p.day !== day && open?.has(p.pr) && !unread.includes(p.pr) && !p.flags.includes('active') ? { ...p, flags: [...p.flags, 'active'] } : p;
  });
  const have = new Set(left.map((p) => p.pr));
  const fresh = entries.filter((e) => !have.has(e.pr)).map((e) => ({ ...e, day }));
  return {
    day, listed: true, pending: [...left, ...fresh], unread, sent: same ? state.sent : 0, tries: same ? state.tries : 0,
    ...(state?.inflight ? { inflight: true } : {}), ...(same && state.failedDay ? { failedDay: state.failedDay, told: state.told } : {}), ...(state?.owed ? { owed: state.owed } : {}),
  };
}

/** PURE. The messages still to send: [{ prs, body }]. Nothing is truncated: more PRs mean more parts. */
export function digestParts(plan, { open = null, names = {}, linesPerPart = LINES_PER_PART } = {}) {
  const carried = plan.pending.filter((p) => p.day !== plan.day).length;
  const lines = plan.pending.map((p) => {
    const late = [
      p.day !== plan.day ? `first listed ${p.day}, not delivered then` : null,
      open && !open.has(p.pr) ? 'closed or merged since' : p.flags.includes('active') ? 'active since' : null,
    ].filter(Boolean);
    const current = p.now ? ` | now: ${entryText(p.now, names).replace(/^#\d+ /, '')}` : '';
    return { pr: p.pr, text: `${entryText(p, names)}${late.length ? ` (${late.join('; ')})` : ''}${current}` };
  });
  const parts = [];
  const total = Math.ceil(lines.length / linesPerPart);
  for (let i = 0; i < lines.length; i += linesPerPart) {
    const chunk = lines.slice(i, i + linesPerPart);
    const head = `PR doctor daily stalled list (t/2999), ${plan.day}${plan.sent ? ', continued' : ''}: ${lines.length} PR(s) with no push and no review for ${STALL_HOURS} h still to report${carried ? ` (${carried} from earlier days)` : ''}${total > 1 ? `, part ${parts.length + 1} of ${total}` : ''}.${plan.unread.length ? ` ${plan.unread.length} PR(s) NOT checked yet.` : ''}${plan.inflight ? ' May repeat an earlier message.' : ''}`;
    parts.push({ prs: chunk.map((l) => l.pr), body: [head, ...chunk.map((l) => l.text)].join('\n') });
  }
  return parts;
}

/** PURE. One more failure to report. Kept per cause with its first and last day, so a new one never replaces an older one. */
export const addOwed = (owed, code, day) => ({ ...owed, [code]: { first: owed?.[code]?.first ?? day, last: day } });

/** PURE. The words of the one notice that reports everything owed. */
export const owedText = (owed, day) => Object.entries(owed).map(([code, { first, last }]) => `${NEEDS[code]}${first === day ? '' : first === last ? `, on ${first}` : `, from ${first} to ${last}`}`).join('; ');

/** PURE. The state to save BEFORE a send: if the run dies, the send counts as an unconfirmed try and its message is marked a possible repeat. */
export const beforeSend = (state) => ({ ...state, inflight: true, tries: state.tries + 1 });

/** PURE. The state to save after a send; only a confirmed one removes its entries and gives the try back. */
export function afterSend(state, prs, confirmed) {
  const { inflight, ...rest } = state;
  if (!confirmed) return rest;
  const done = new Set(prs);
  return { ...rest, pending: rest.pending.filter((p) => !done.has(p.pr)), sent: rest.sent + prs.length, tries: rest.tries - 1 };
}

/** PURE. The ledger is untrusted input: null when the `digest` field has the expected shape. Every word in it must be from a fixed list. */
export function digestProblem(d) {
  if (d === undefined) return null;
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const count = (n) => Number.isInteger(n) && n >= 0;
  const pr = (n) => Number.isInteger(n) && n > 0;
  const list = (a, ok) => Array.isArray(a) && a.length <= MAX_KEPT && a.every(ok);
  const from = (words) => (w) => words.includes(w);
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'digest is not an object';
  if (!DAY.test(d.day ?? '') || typeof d.listed !== 'boolean' || !count(d.sent) || !count(d.tries) || !list(d.unread, pr)) return 'digest has an unexpected shape';
  if (d.failedDay !== undefined && !DAY.test(d.failedDay)) return 'digest has an unexpected shape';
  if (d.told !== undefined && !list(d.told, from(Object.keys(NEEDS)))) return 'digest has an unexpected shape';
  if (d.owed !== undefined && !(d.owed && typeof d.owed === 'object' && !Array.isArray(d.owed) && Object.entries(d.owed).every(([code, v]) => Object.hasOwn(NEEDS, code) && DAY.test(v?.first ?? '') && DAY.test(v?.last ?? '')))) return 'digest has an unexpected shape';
  const facts = (p) => p && pr(p.pr) && (p.hours === null || count(p.hours)) && list(p.flags, from(FLAGS)) && list(p.changes, from(ROLE_WORDS))
    && list(p.missing, from(ROLE_WORDS)) && list(p.notes, from(Object.keys(NOTE_WORDS))) && (p.owner === null || UUID.test(p.owner));
  const entry = (p) => facts(p) && DAY.test(p.day ?? '') && (p.now === undefined || (facts(p.now) && p.now.pr === p.pr));
  return list(d.pending, entry) ? null : 'digest.pending is not a list of stalled entries';
}
