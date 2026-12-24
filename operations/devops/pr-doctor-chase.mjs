// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2999 (D-251), parts A and B. PURE: facts, the ledger, the owners and the clock in; the pings that are due out, in send order.
//   A. A T2 PR with `consult-hold`, draft or not, waiting over REVIEW_WAIT_HOURS at its head for a review the gate still wants: ping that
//      reviewer (Second Opinion first in the queue), the Tech Lead only when nobody else is missing. Repeated every REPING_HOURS.
//   B. A standing change request and no push since: ping the owner every REPING_HOURS; after CHANGES_ESCALATE_HOURS one Tech Lead ping per
//      head. Ready PRs, and drafts only when they carry `consult-hold`. The ledger keys are the sweep's own, so it never pings beside it.
// Pings only. A message holds numbers, a 7-character head, role names from fixed lists and fixed words.
// "Waiting since" is GitHub's record of the push of this head (or, when unknown, the first run that SAW the head waiting, a lower bound),
// or the time the CURRENT `consult-hold` was applied if later. Never a commit date, never an earlier hold. When the current hold's start is
// unknown, A waits. When the review history is incomplete, neither A nor B decides anything: a later review may have answered an older one.

import { COLLABORATORS, REPING_HOURS, REVIEW_WAIT_HOURS, keyOf, ownerWhyOf } from './pr-doctor-decide.mjs';
import { parseTier } from './t1-approval-guard-predicate.mjs';
import { reviewState } from './pr-doctor-stalled.mjs';

export const CHANGES_ESCALATE_HOURS = 24;
export const UNCONFIRMED_TRIES = 3;          // then nothing to that recipient for that PR and head until REPING_HOURS pass

const hours = (ms, nowMs) => (nowMs - ms) / 3600000;
const sha7 = (s) => String(s ?? '').slice(0, 7);
export const seenKey = (pr, head) => `#${pr}@${String(head).slice(0, 9)}:held-review`;
export const isHeld = (labels) => (labels ?? []).includes('consult-hold');

/** PURE. May a ping go under `key` now? Not if it went within REPING_HOURS, nor after UNCONFIRMED_TRIES unconfirmed sends in that time. */
export function mayPing(ledger, key, triesKey, nowMs) {
  const sent = ledger.keys?.[key];
  if (sent && hours(Date.parse(sent.at), nowMs) < REPING_HOURS) return false;
  const tried = ledger.keys?.[triesKey];
  return !(tried && tried.count % UNCONFIRMED_TRIES === 0 && hours(Date.parse(tried.at), nowMs) < REPING_HOURS);
}

/**
 * PURE. `items`: { ok, number, draft, facts, meta } for the candidates read; `owners`: Map(number -> { to, why, fallback }) for those with a
 * change request. Returns { pings, seen, notes }: pings in send order ({ pr, to, template, key, triesKey, class, sha7, need, ownerWhy }),
 * `seen` the episode keys to record (heads whose push time is unknown), `notes` what could not be decided.
 */
export function chaseDue(items, { ledger, nowMs, owners = new Map(), alreadyPlanned = new Set() }) {
  const pings = [];
  const seen = [];
  const notes = [];
  const add = (rank, { pr, head, cls, to, template, part, need, ownerWhy, age }) => {
    const key = keyOf(pr, head, cls, part);
    const triesKey = keyOf(pr, head, cls, `unconfirmed-${to}`);
    if (alreadyPlanned.has(key) || !mayPing(ledger, key, triesKey, nowMs)) return;
    pings.push({ rank, age, pr, to, template, key, triesKey, class: cls, sha7: sha7(head), need, ownerWhy });
  };
  for (const it of items) {
    if (!it.ok) continue;
    const { number: pr, facts } = it;
    const head = facts.roleReview?.headSha;
    const held = isHeld(facts.labels);
    if (facts.isDraft && !held) continue;   // work in progress: the daily list only
    const state = reviewState(facts);
    const pushed = Date.parse(facts.pushedAt ?? '');
    if (facts.historyIncomplete) { notes.push({ pr, note: 'review history incomplete: who is missing or asked for changes is unknown, no reviewer or owner ping' }); continue; }

    // A: a missing review on a held T2 PR
    if (held && (parseTier(facts.body ?? '') ?? 'T1') === 'T2') {
      const holdAt = Date.parse(facts.holdSince ?? '');
      if (!Number.isFinite(holdAt)) notes.push({ pr, note: 'the start of the current consult-hold is unknown: no reviewer ping' });
      else {
        if (state.notes.length) notes.push({ pr, note: `reviewer list may be incomplete (${state.notes.join(', ')})` });
        const first = Date.parse(ledger.episodes?.[seenKey(pr, head)] ?? '');
        if (!Number.isFinite(pushed)) seen.push(seenKey(pr, head));
        const base = Number.isFinite(pushed) ? pushed : first;
        const since = Math.max(base, holdAt);   // NaN while the head's wait has not been seen yet
        const waited = Number.isFinite(since) ? hours(since, nowMs) : 0;
        if (waited > REVIEW_WAIT_HOURS) {
          const others = state.missing.filter((r) => r !== 'Tech Lead');
          for (const role of others.length ? others : state.missing) {
            const to = COLLABORATORS[role];
            if (!to) { notes.push({ pr, note: `no collaborator for the role ${role}: nobody pinged for it` }); continue; }
            add(role === 'Second Opinion' ? 0 : 1, { pr, head, cls: 'held-review', to, template: 'ping-reviewer', part: `ping-ping-reviewer-${to}`, age: waited, need: `held T2 PR, no ${role} approval at this head for ${Math.floor(waited)} h` });
          }
        }
      }
    }

    // B: changes requested, nothing pushed since
    const standing = state.changesAt.filter((c) => c.atHead || (Number.isFinite(pushed) && c.atMs > pushed));
    if (!standing.length) continue;
    const age = hours(Math.min(...standing.map((c) => c.atMs)), nowMs);
    const owner = owners.get(pr);
    if (age > REVIEW_WAIT_HOURS && owner?.to) add(2, { pr, head, cls: 'changes-requested-stale', to: owner.to, template: 'ping-owner', part: `ping-ping-owner-${owner.to}`, age, ownerWhy: ownerWhyOf(owner), need: `changes were requested ${Math.floor(age)} h ago and nothing was pushed since.` });
    if (age >= CHANGES_ESCALATE_HOURS) {
      const to = COLLABORATORS['Tech Lead'];
      const key = keyOf(pr, head, 'changes-requested-stale', 'ping-ping-tl-escalation');
      if (!ledger.keys?.[key]) add(3, { pr, head, cls: 'changes-requested-stale', to, template: 'ping-changes-tl', part: 'ping-ping-tl-escalation', age, need: `${Math.floor(age)} h` });
    }
  }
  pings.sort((a, b) => a.rank - b.rank || b.age - a.age || a.pr - b.pr);
  return { pings, seen, notes };
}
