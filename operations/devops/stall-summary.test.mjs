// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2737: the stalled/owed line of the daily batching report. A failed, incomplete or stale source never prints as zero.
// Sources: ticket-nudge `stalled {hours}` (t/2870) and `owed {all: true}` (t/2873). Run: node --test operations/devops/stall-summary.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { owedText, readStallSources, stalledText, stallLine, STALE_AFTER_MS } from './stall-summary.mjs';

const NOW = Date.parse('2026-12-22T15:00:00Z');
const fresh = { ok: true, count: 3, snapshotAt: NOW - 60000 };
const owedOk = (items, unreadable = [], snapshotAt = NOW - 60000) => ({ ok: true, snapshotAt, items, unreadable });

test('the line: counts, the oldest age, the largest owner first', () => {
  const line = stallLine({ stalled: fresh, owed: owedOk([{ name: 'DevOps Lead', count: 2, oldestMs: NOW - 5 * 3600000 }, { name: 'Tech Lead', count: 4, oldestMs: NOW - 30 * 3600000 }]) }, NOW);
  assert.equal(line, 'stalled: 3 wait(s) over for more than 2 h with no update; owed: Tech Lead 4 (oldest 30h), DevOps Lead 2 (oldest 5h)');
});

test('ZERO: a good read of nothing says 0 and owed: none', () => {
  assert.equal(stallLine({ stalled: { ok: true, count: 0, snapshotAt: NOW }, owed: owedOk([], [], NOW) }, NOW), 'stalled: 0 wait(s) over for more than 2 h with no update; owed: none');
});

test('FAILURE: a failed source never prints 0, each half on its own', () => {
  const l = stallLine({ stalled: { ok: false, reason: 'waits.json missing' }, owed: { ok: false, reason: 'roster down' } }, NOW);
  assert.equal(l, 'stalled: check failed (waits.json missing); owed: check failed (roster down)');
  assert.doesNotMatch(l, /: 0\b/);
  for (const bad of [undefined, null, {}, { ok: true }, { ok: true, count: -1, snapshotAt: NOW }, { ok: true, count: 1.5, snapshotAt: NOW }, { ok: true, count: 'x', snapshotAt: NOW }]) {
    assert.match(stalledText(bad, NOW), /^stalled: check failed/, JSON.stringify(bad));
  }
  for (const bad of [undefined, null, {}, { ok: true, items: 'x', snapshotAt: NOW }]) assert.match(owedText(bad, NOW), /^owed: check failed/, JSON.stringify(bad));
  assert.match(stalledText({ ok: true, count: 0 }, NOW), /no snapshot time/, 'a missing snapshot time is a failure, never a fresh zero');
  assert.match(owedText({ ok: true, items: [] }, NOW), /no snapshot time/);
});

test('FRESHNESS: a snapshot older than 30 minutes is marked STALE, for both halves; exactly 30 minutes is not', () => {
  assert.doesNotMatch(stalledText({ ok: true, count: 0, snapshotAt: NOW - STALE_AFTER_MS }, NOW), /STALE/);
  assert.match(stalledText({ ok: true, count: 0, snapshotAt: NOW - STALE_AFTER_MS - 1 }, NOW), /STALE: the snapshot is \d+m old/);
  assert.match(stalledText({ ok: true, count: 2, snapshotAt: NOW - 5 * 3600000 }, NOW), /STALE: the snapshot is 5h old/);
  assert.doesNotMatch(owedText(owedOk([], [], NOW - STALE_AFTER_MS), NOW), /STALE/);
  assert.match(owedText(owedOk([{ name: 'A', count: 1, oldestMs: NOW - 3600000 }], [], NOW - 5 * 3600000), NOW), /^owed: A 1 \(oldest 1h\) \(STALE: the snapshot is 5h old/);
});

test('UNKNOWN IDs: decider ids the roster does not know are reported with their count, never dropped', () => {
  const t = owedText(owedOk([], [{ id: 'x1', name: 'ghost', count: 2 }, { id: 'human', name: 'human', count: 1 }]), NOW);
  assert.equal(t, 'owed: none; 3 more owed by 2 id(s) the roster does not know (ghost, human)');
  assert.match(owedText(owedOk([{ name: 'A', count: 1, oldestMs: NOW - 3600000 }], [{ id: 'x', count: 4 }]), NOW), /^owed: A 1 \(oldest 1h\); 4 more owed by 1 id\(s\)/);
});

test('readStallSources: two calls through the ticket-nudge interface, stalled with the hours and owed with all:true; the shape is mapped', async () => {
  const calls = [];
  const appRun = async (app, cmd, input) => {
    calls.push([app, cmd, JSON.stringify(input)]);
    if (cmd === 'stalled') return { ok: true, count: 1, snapshotAt: NOW, hours: 2, items: [{ ticket: 't/9', overAt: NOW - 9 * 3600000 }] };
    return { ok: true, snapshotAt: NOW - 1000, count: 3, collaborators: [{ id: 'a', name: 'A', count: 2, oldestSince: NOW - 7200000, tickets: ['t/1', 't/2'] }], unreadable: [{ id: 'z', name: 'z', count: 1, oldestSince: NOW }] };
  };
  const r = await readStallSources({ appRun });
  assert.deepEqual(calls, [['ticket-nudge', 'stalled', '{"hours":2}'], ['ticket-nudge', 'owed', '{"all":true}']]);
  assert.deepEqual(r.stalled, { ok: true, count: 1, snapshotAt: NOW });
  assert.deepEqual(r.owed, { ok: true, snapshotAt: NOW - 1000, items: [{ name: 'A', count: 2, oldestMs: NOW - 7200000 }], unreadable: [{ id: 'z', name: 'z', count: 1, oldestSince: NOW }] });
});

test('readStallSources: failed commands, ok:false answers (as today, before the waits restart) and malformed answers are failures, never zero, never thrown', async () => {
  const down = async () => { throw new Error('daemon unreachable\nstack'); };
  let r = await readStallSources({ appRun: down });
  assert.deepEqual(r.stalled, { ok: false, reason: 'daemon unreachable' });
  assert.deepEqual(r.owed, { ok: false, reason: 'daemon unreachable' });
  const noPass = { ok: false, reason: 'the waits snapshot has no completed pass recorded yet (waits.json has no passAt)' };
  r = await readStallSources({ appRun: async () => noPass });
  assert.deepEqual(r.stalled, noPass);
  assert.deepEqual(r.owed, noPass);
  r = await readStallSources({ appRun: async (a, c) => (c === 'stalled' ? { ok: true, count: 0 } : { ok: true, count: 0, collaborators: [] }) });
  assert.equal(r.stalled.ok, false, 'no snapshotAt');
  assert.equal(r.owed.ok, false, 'no snapshotAt and no list');
  r = await readStallSources({ appRun: async (a, c) => (c === 'stalled' ? { ok: true, count: 0, snapshotAt: NOW } : { ok: true, snapshotAt: NOW, collaborators: [{ id: 'a', name: 'A', count: 'x' }] }) });
  assert.deepEqual(r.owed, { ok: false, reason: 'an owed count was not a whole number' });
});
