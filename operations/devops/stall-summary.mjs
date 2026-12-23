// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2737 (t/2350, PI 2026-12-16): the single stalled/owed line of the daily batching report.
//   stalled: N waits over for more than 2 h with no update; owed: <collaborator> N (oldest Xh), ...
// Both numbers come from the ticket-nudge app's INTERFACE (`stalled {hours}` per t/2870, `owed {collaborator}` per t/2349), never from its private
// state file. The line is built from injected sources, so every failure path is testable. The rule that matters: a source that failed, is
// incomplete or is stale NEVER prints as 0. It says "check failed" (or "STALE"), and the report still goes out.

export const STALL_HOURS = 2;
export const STALE_AFTER_MS = 30 * 60 * 1000; // the waits task runs every 15 minutes; two missed passes make the snapshot stale

const HOUR = 3600000;
const isCount = (n) => Number.isInteger(n) && n >= 0;
const hoursText = (ms) => (ms < HOUR ? `${Math.max(1, Math.round(ms / 60000))}m` : `${Math.round(ms / HOUR)}h`);

/**
 * PURE. The stalled half. `stalled` is { ok: true, count, snapshotAt } or { ok: false, reason }. A missing or malformed answer, a non-integer
 * count or a missing snapshot time is a failed check, never a zero.
 */
export function stalledText(stalled, nowMs, hours = STALL_HOURS) {
  if (!stalled || stalled.ok !== true) return `stalled: check failed (${String(stalled?.reason ?? 'no answer').slice(0, 160)})`;
  if (!isCount(stalled.count)) return 'stalled: check failed (the count was not a whole number)';
  if (!Number.isFinite(stalled.snapshotAt)) return 'stalled: check failed (the answer has no snapshot time, so its freshness is unknown)';
  const base = `stalled: ${stalled.count} wait(s) over for more than ${hours} h with no update`;
  const age = nowMs - stalled.snapshotAt;
  return age > STALE_AFTER_MS ? `${base} (STALE: the snapshot is ${hoursText(age)} old, the real number may differ)` : base;
}

/**
 * PURE. The owed half. `owed` is { ok: true, items: [{ name, count, oldestMs }], unreadable } or { ok: false, reason }; `unreadable` is how many
 * collaborators could not be read (a partial read says so and never hides the gap). Largest first.
 */
export function owedText(owed, nowMs) {
  if (!owed || owed.ok !== true || !Array.isArray(owed.items)) return `owed: check failed (${String(owed?.reason ?? 'no answer').slice(0, 160)})`;
  if (!Number.isFinite(owed.snapshotAt)) return 'owed: check failed (the answer has no snapshot time, so its freshness is unknown)';
  const items = owed.items.filter((i) => isCount(i.count) && i.count > 0).sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)));
  const unknown = (Array.isArray(owed.unreadable) ? owed.unreadable : []).filter((u) => isCount(u.count) && u.count > 0);
  const gap = unknown.length ? `; ${unknown.reduce((n, u) => n + u.count, 0)} more owed by ${unknown.length} id(s) the roster does not know (${unknown.map((u) => u.name ?? u.id).join(', ')})` : '';
  const age = nowMs - owed.snapshotAt;
  const stale = age > STALE_AFTER_MS ? ` (STALE: the snapshot is ${hoursText(age)} old, the real list may differ)` : '';
  if (!items.length) return `owed: none${gap}${stale}`;
  return `owed: ${items.map((i) => `${i.name} ${i.count}${Number.isFinite(i.oldestMs) ? ` (oldest ${hoursText(Math.max(0, nowMs - i.oldestMs))})` : ''}`).join(', ')}${gap}${stale}`;
}

/** PURE. The one line. */
export const stallLine = ({ stalled, owed }, nowMs) => `${stalledText(stalled, nowMs)}; ${owedText(owed, nowMs)}`;

/**
 * IMPURE through the injected `appRun(app, command, input)`. Two calls, both through the ticket-nudge interface and nothing else (t/2870, t/2873):
 *   stalled {hours}  ->  { ok, snapshotAt, count, items }
 *   owed {all: true} ->  { ok, snapshotAt, count, collaborators: [{ id, name, count, oldestSince (epoch ms) }], unreadable: [{ id, name, count, ... }] }
 * Never throws: every failure is returned as { ok: false, reason }.
 */
export async function readStallSources({ appRun, hours = STALL_HOURS }) {
  const failed = (e) => ({ ok: false, reason: String(e?.message ?? e).split(String.fromCharCode(10))[0] });
  const stalled = await Promise.resolve().then(() => appRun('ticket-nudge', 'stalled', { hours })).then(
    (r) => (r && r.ok !== false && Number.isFinite(r.snapshotAt) ? { ok: true, count: r.count, snapshotAt: r.snapshotAt } : { ok: false, reason: r?.reason ?? 'the stalled answer had no snapshotAt' }),
    failed);
  const owed = await Promise.resolve().then(() => appRun('ticket-nudge', 'owed', { all: true })).then((r) => {
    if (!r || r.ok === false) return { ok: false, reason: r?.reason ?? 'no answer' };
    if (!Number.isFinite(r.snapshotAt) || !Array.isArray(r.collaborators)) return { ok: false, reason: 'the owed answer had no snapshotAt or no collaborator list' };
    const items = r.collaborators.map((c) => ({ name: c.name, count: c.count, oldestMs: c.oldestSince }));
    if (items.some((i) => !isCount(i.count))) return { ok: false, reason: 'an owed count was not a whole number' };
    return { ok: true, snapshotAt: r.snapshotAt, items, unreadable: Array.isArray(r.unreadable) ? r.unreadable : [] };
  }, failed);
  return { stalled, owed };
}
