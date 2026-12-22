// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2737: the stalled/owed line of the daily batching report. A failed, incomplete or stale source never prints as zero.
// Run: node --test operations/devops/stall-summary.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { owedText, parseEastern, readStallSources, stalledText, stallLine, STALE_AFTER_MS } from './stall-summary.mjs';

const NOW = Date.parse('2026-12-22T15:00:00Z');
const fresh = { ok: true, count: 3, snapshotAt: NOW - 60000 };

test('parseEastern: EST and EDT, and anything else is null', () => {
  assert.equal(parseEastern('2026-12-22 03:05 EST'), Date.parse('2026-12-22T08:05:00Z'));
  assert.equal(parseEastern('2026-07-01 03:05 EDT'), Date.parse('2026-07-01T07:05:00Z'));
  for (const bad of ['', null, undefined, '2026-12-22 03:05', '12/22/2026 3:05 AM EST', '2026-12-22 03:05 PST']) assert.equal(parseEastern(bad), null, String(bad));
});

test('the line: counts, the oldest age, the largest owner first', () => {
  const line = stallLine({ stalled: fresh, owed: { ok: true, unreadable: 0, items: [{ name: 'DevOps Lead', count: 2, oldestMs: NOW - 5 * 3600000 }, { name: 'Tech Lead', count: 4, oldestMs: NOW - 30 * 3600000 }] } }, NOW);
  assert.equal(line, 'stalled: 3 wait(s) over for more than 2 h with no update; owed: Tech Lead 4 (oldest 30h), DevOps Lead 2 (oldest 5h)');
});

test('ZERO: a good read of nothing says 0 and owed: none', () => {
  assert.equal(stallLine({ stalled: { ok: true, count: 0, snapshotAt: NOW }, owed: { ok: true, items: [], unreadable: 0 } }, NOW), 'stalled: 0 wait(s) over for more than 2 h with no update; owed: none');
});

test('FAILURE: a failed source never prints 0, each half on its own', () => {
  const l = stallLine({ stalled: { ok: false, reason: 'waits.json missing' }, owed: { ok: false, reason: 'roster down' } }, NOW);
  assert.equal(l, 'stalled: check failed (waits.json missing); owed: check failed (roster down)');
  assert.doesNotMatch(l, /: 0\b/);
  for (const bad of [undefined, null, {}, { ok: true }, { ok: true, count: -1, snapshotAt: NOW }, { ok: true, count: 1.5, snapshotAt: NOW }, { ok: true, count: 'x', snapshotAt: NOW }]) {
    assert.match(stalledText(bad, NOW), /^stalled: check failed/, JSON.stringify(bad));
  }
  assert.match(owedText({ ok: true, items: 'x' }, NOW), /^owed: check failed/);
  assert.match(stalledText({ ok: true, count: 0 }, NOW), /no snapshot time/, 'a missing snapshot time is a failure, never a fresh zero');
});

test('FRESHNESS: a snapshot older than 30 minutes is marked STALE; exactly 30 minutes is not', () => {
  assert.doesNotMatch(stalledText({ ok: true, count: 0, snapshotAt: NOW - STALE_AFTER_MS }, NOW), /STALE/);
  assert.match(stalledText({ ok: true, count: 0, snapshotAt: NOW - STALE_AFTER_MS - 1 }, NOW), /STALE: the snapshot is \d+m old/);
  assert.match(stalledText({ ok: true, count: 2, snapshotAt: NOW - 5 * 3600000 }, NOW), /STALE: the snapshot is 5h old/);
});

test('PARTIAL: unreadable collaborators are named in the line, even when the rest is empty', () => {
  assert.equal(owedText({ ok: true, items: [], unreadable: 2 }, NOW), 'owed: none; 2 collaborator(s) could not be read, so this list may be incomplete');
  assert.match(owedText({ ok: true, items: [{ name: 'A', count: 1, oldestMs: NOW - 3600000 }], unreadable: 1 }, NOW), /^owed: A 1 \(oldest 1h\); 1 collaborator\(s\) could not be read/);
});

test('readStallSources: reads through the app interface; a failing command, bad answers and unparseable times are failures or unreadable, not zero', async () => {
  const calls = [];
  const appRun = async (app, cmd, input) => {
    calls.push([app, cmd, JSON.stringify(input)]);
    if (cmd === 'stalled') return { ok: true, count: 1, snapshotAt: NOW, hours: 2, items: [{ ticket: 't/9', overAt: NOW - 9 * 3600000 }] };
    if (input.collaborator === 'idA') return { count: 2, owed: [{ ticket: 't/1', since: '2026-12-22 03:05 EST' }, { ticket: 't/2', since: '2026-12-21 20:00 EST' }] };
    if (input.collaborator === 'idB') throw new Error('boom');
    if (input.collaborator === 'idC') return { count: 1, owed: [{ ticket: 't/3', since: 'yesterday' }] };
    if (input.collaborator === 'idD') return { nonsense: true };
    return { count: 0, owed: [] };
  };
  const r = await readStallSources({ appRun, listPeople: async () => ['A', 'B', 'C', 'D', 'E'].map((n) => ({ id: `id${n}`, name: n })) });
  assert.deepEqual(calls[0], ['ticket-nudge', 'stalled', '{"hours":2}']);
  assert.deepEqual(r.stalled, { ok: true, count: 1, snapshotAt: NOW });
  assert.deepEqual(r.owed, { ok: true, unreadable: 3, items: [{ name: 'A', count: 2, oldestMs: Date.parse('2026-12-22T01:00:00Z') }] });
});

test('readStallSources: a failing stalled command or collaborator list is reported, never thrown, never zero', async () => {
  const down = async () => { throw new Error('daemon unreachable\nstack'); };
  const r = await readStallSources({ appRun: down, listPeople: async () => { throw new Error('org chart down'); } });
  assert.deepEqual(r.stalled, { ok: false, reason: 'daemon unreachable' });
  assert.deepEqual(r.owed, { ok: false, reason: 'collaborator list: org chart down' });
  const noSnap = await readStallSources({ appRun: async (a, c) => (c === 'stalled' ? { ok: true, count: 0 } : { count: 0, owed: [] }), listPeople: async () => [] });
  assert.equal(noSnap.stalled.ok, false, 'an answer without snapshotAt is a failed check');
  const refused = await readStallSources({ appRun: async (a, c) => (c === 'stalled' ? { ok: false, reason: 'waits.json unreadable' } : { count: 0, owed: [] }), listPeople: async () => [] });
  assert.deepEqual(refused.stalled, { ok: false, reason: 'waits.json unreadable' });
});
