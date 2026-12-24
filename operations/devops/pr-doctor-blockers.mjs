// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2863: PURE. Blockers that the PR doctor can PROVE from facts it already holds, said in its ping and skip reason so the owner does not have to
// find them in the gate logs. Alert only: nothing here approves, enqueues or changes a gate. The two conditions use the gates' own functions.
//   - a feat/ PR below the landing-vehicle minimum (vehicleVerdict `feature_too_small`);
//   - an unmet or unreadable `Requires:` line (requiresVerdict), from reviewer-App approvals at the exact head.
// A fact that was not read is reported as "could not be evaluated", never as met or unmet.

import { classifyBranch, vehicleVerdict } from './landing-vehicle.mjs';
import { isDependabotAuthor } from './pr-budget.mjs';
import { requiresVerdict } from './role-review-verdicts.mjs';
import { parseTier } from './t1-approval-guard-predicate.mjs';

/** Text from a PR body can reach a ping: one line, no code marks, capped. */
const clean = (s) => String(s).replace(/[`\r\n]+/g, ' ').slice(0, 300);
const unread = (what, why) => `${what} could not be evaluated: ${why}.`;

function vehicleNote({ facts, meta }, nowIso) {
  const what = 'The landing-vehicle rule';
  if (!meta.headRef) return unread(what, 'the head branch was not read');
  if (classifyBranch(meta.headRef).kind !== 'feature') return null;
  if (facts.body === undefined) return unread(what, 'the PR description was not read');
  const v = vehicleVerdict({ pr: { headRefName: meta.headRef, author: meta.authorLogin, body: facts.body, createdAt: meta.createdAt }, nowIso });
  return v.reason === 'feature_too_small' ? `Blocked from enqueue (feature_too_small): ${clean(v.detail)}.` : null;
}

function requiresNote({ facts, meta }) {
  const what = 'The `Requires:` roles';
  const rr = facts.roleReview;
  if (facts.body === undefined) return unread(what, 'the PR description was not read');
  if (!Array.isArray(rr?.reviews) || !rr.reviewerAppLogin) return unread(what, 'the reviews were not read');
  // As merge-approval does: at T0 and for Dependabot only the description's own line holds the PR.
  const isT0 = parseTier(facts.body) === 'T0';
  const v = requiresVerdict({ reviews: rr.reviews, headSha: meta.headSha, reviewerAppLogin: rr.reviewerAppLogin, description: facts.body, includeApprovals: !isT0 && !isDependabotAuthor(meta.authorLogin) });
  if (v.ok) return null;
  const parts = [];
  if (v.missing.length) {
    const who = v.fromDescription && v.fromApprovals
      ? 'the PR description or its Tech Lead approval'
      : v.fromDescription ? 'the PR description' : 'its Tech Lead approval';
    parts.push(`${who} requires ${v.required.join(', ')}; no reviewer-App approval at ${String(meta.headSha ?? '').slice(0, 9)} from: ${v.missing.join(', ')}`);
  }
  if (v.unknown.length) parts.push(`${v.unknown.length} unknown role name(s)`);
  return `Unmet \`Requires:\`: ${parts.join('; ')}.`;
}

/** The proven (or unevaluable) blockers of one classified item, one line each. Never throws: a check that did is named in the line and passed to `warn` (t/3085). */
export function blockerNotes(item, nowMs, warn = () => {}) {
  const out = [];
  for (const [what, note] of [['The landing-vehicle rule', vehicleNote], ['The `Requires:` roles', requiresNote]]) {
    try {
      const line = note(item, new Date(nowMs).toISOString());
      if (line) out.push(line);
    } catch (e) {
      const why = clean(e?.message ?? e);
      warn(`${what} threw: ${why}; reported as "could not be evaluated" (t/2863)`);
      out.push(unread(what, why));
    }
  }
  return out;
}

/** Appends each non-draft PR's blocker lines to its planned actions (`blockers`, rendered by the ping templates) and to its skip reasons. */
export function annotateBlockers(items, actions, skipped, nowMs, warnings = []) {
  for (const item of items) {
    if (!item.ok || !item.meta || !item.facts || item.facts.isDraft) continue;
    const notes = blockerNotes(item, nowMs, (note) => warnings.push({ pr: item.number, note }));   // the sweep logs each as a WARN
    if (!notes.length) continue;
    for (const a of actions) if (a.pr === item.number) a.blockers = notes;
    for (const s of skipped) if (s.pr === item.number) s.reason = `${s.reason} | ${notes.join(' | ')}`;
  }
}
