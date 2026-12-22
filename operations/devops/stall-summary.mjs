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

/** PURE. `2026-12-22 03:05 EST` (the app's fmtEastern text) to epoch ms; null when it is not that shape (EST is UTC-5, EDT UTC-4). */
export function parseEastern(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) (EST|EDT)$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, z] = m;
  return Date.UTC(+y, +mo - 1, +d, +h, +mi) + (z === 'EST' ? 5 : 4) * HOUR;
}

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
  const items = owed.items.filter((i) => isCount(i.count) && i.count > 0).sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)));
  const gap = owed.unreadable > 0 ? `; ${owed.unreadable} collaborator(s) could not be read, so this list may be incomplete` : '';
  if (!items.length) return `owed: none${gap}`;
  return `owed: ${items.map((i) => `${i.name} ${i.count}${Number.isFinite(i.oldestMs) ? ` (oldest ${hoursText(Math.max(0, nowMs - i.oldestMs))})` : ''}`).join(', ')}${gap}`;
}

/** PURE. The one line. */
export const stallLine = ({ stalled, owed }, nowMs) => `${stalledText(stalled, nowMs)}; ${owedText(owed, nowMs)}`;

/**
 * IMPURE through the injected `appRun(app, command, input)` and `listPeople()` (the collaborators to ask `owed` about: [{ id, name }]; asked by id because two collaborators can share a name). Never throws:
 * every failure is returned as { ok: false, reason } or counted in `unreadable`.
 */
export async function readStallSources({ appRun, listPeople, hours = STALL_HOURS }) {
  const stalled = await Promise.resolve().then(() => appRun('ticket-nudge', 'stalled', { hours })).then(
    (r) => (r && r.ok !== false && Number.isFinite(r.snapshotAt) ? { ok: true, count: r.count, snapshotAt: r.snapshotAt } : { ok: false, reason: r?.reason ?? 'the stalled answer had no snapshotAt' }),
    (e) => ({ ok: false, reason: String(e?.message ?? e).split('\n')[0] }));
  let people;
  try { people = await listPeople(); } catch (e) { return { stalled, owed: { ok: false, reason: `collaborator list: ${String(e?.message ?? e).split('\n')[0]}` } }; }
  const items = [];
  let unreadable = 0;
  for (const { id, name } of people) {
    try {
      const r = await appRun('ticket-nudge', 'owed', { collaborator: id });
      if (!r || !isCount(r.count) || !Array.isArray(r.owed)) { unreadable++; continue; }
      const times = r.owed.map((o) => parseEastern(o.since));
      if (times.some((t) => t == null)) { unreadable++; continue; }
      if (r.count > 0) items.push({ name, count: r.count, oldestMs: Math.min(...times) });
    } catch { unreadable++; }
  }
  return { stalled, owed: { ok: true, items, unreadable } };
}
