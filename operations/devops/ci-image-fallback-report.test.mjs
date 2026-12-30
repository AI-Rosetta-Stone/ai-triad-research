// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3213. Run: node --test operations/devops/ci-image-fallback-report.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe } from './ci-image-probe.mjs';
import { dayStates, daysToRead, openTickets, parseWarning, readDay, reportLine, run, ticketText, trailing } from './ci-image-fallback-report.mjs';
import { readImageLine, run as batching } from './pr-budget-report.mjs';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const O = { repo: 'o/r', send: true, sender: 's', assignee: 'a', parent: 't/2381', seconds: 240, day: null };
const used = (image) => ({ image, source: 'mirror.gcr.io/x', reason: 'rate limited (429)', kind: 'used' });
const unhealthy = (image) => ({ ...used(image), kind: 'unhealthy' });
const job = (warnings, url = 'u') => ({ url, warnings });
const day = (state) => ({ complete: true, images: { buildkit: { state, jobs: 2, used: 1, unhealthy: 0, source: 'm', reason: 'r', links: ['u'] } } });
const stateOf = (...states) => ({ days: Object.fromEntries(states.map((s, i) => [`2026-12-${20 + i}`, day(s)])), tickets: {} });

test('the warning text is read from what the probe really prints, and from the pull line', () => {
  const lines = probe({ data: { images: [{ id: 'buildkit', digest: 'sha256:1', sources: [{ registry: 'mirror.gcr.io', repository: 'moby/buildkit' }] }] }, frontends: ['docker/dockerfile:1'], exec: () => ({ status: 1, stdout: '', stderr: 'manifest unknown' }), log: () => {} });
  assert.deepEqual(lines.map((l) => [parseWarning(l).image, parseWarning(l).kind]), [['buildkit', 'unhealthy'], ['dockerfile-frontend', 'unhealthy']]);
  const pulled = parseWarning('CI-IMAGE-FALLBACK buildkit preferred mirror.gcr.io/moby/buildkit failed (cache miss or not found (manifest unknown)); pulled from docker.io/moby/buildkit');
  assert.deepEqual(pulled, { image: 'buildkit', source: 'mirror.gcr.io/moby/buildkit', reason: 'cache miss or not found (manifest unknown)', kind: 'used' });
  assert.equal(parseWarning('CI-IMAGE-SKIP planned'), null);
});

test('change 1: everything read and no job probed is not-used; change 2: a seen fallback beats unreadable evidence; change 3: jobs are counted, by kind', () => {
  assert.equal(dayStates({ images: ['binfmt'], jobs: [], complete: true }).binfmt.state, 'not-used');
  assert.equal(dayStates({ images: ['binfmt'], jobs: [], complete: false }).binfmt.state, 'unknown');
  assert.equal(dayStates({ images: ['b'], jobs: [job([]), job(null)], complete: true }).b.state, 'unknown');
  assert.equal(dayStates({ images: ['b'], jobs: [job([])], complete: true }).b.state, 'clean');
  const s = dayStates({ images: ['b'], jobs: [job([used('b'), unhealthy('b'), unhealthy('b')]), job([unhealthy('b')]), job(null), job([])], complete: false }).b;
  assert.deepEqual([s.state, s.used, s.unhealthy, s.jobs], ['fallback', 1, 2, 4]);
});

test('change 4: the last full UTC day and every unstored or incomplete day before it; a run still going leaves the day unread', async () => {
  assert.deepEqual(daysToRead({}, NOW), ['2026-12-29', '2026-12-28', '2026-12-27']);
  assert.deepEqual(daysToRead({ '2026-12-29': { complete: true }, '2026-12-28': { complete: false } }, NOW).slice(0, 2), ['2026-12-28', '2026-12-27']);
  const api = async (p) => (p.includes('/workflows/ci.yml/') ? { total_count: 1, workflow_runs: [{ id: 1, status: 'in_progress' }] }
    : p.includes('/workflows/') ? { total_count: 0, workflow_runs: [] } : { total_count: 0, jobs: [] });
  assert.equal((await readDay({ api, repo: 'o/r', day: '2026-12-29', warn: () => {} })).complete, false);
});

test('a failed or capped read makes the day incomplete with a WARN, never clean; skipped steps and other steps are not jobs that probed', async () => {
  const warnings = [];
  const steps = (name, conclusion = 'success') => [{ name, conclusion }];
  const api = async (p) => {
    if (p.includes('/workflows/base-image.yml/')) throw new Error('HTTP 502');
    if (p.includes('/workflows/ci.yml/')) return { total_count: 1, workflow_runs: [{ id: 1, status: 'completed' }] };
    if (p.includes('/workflows/')) return { total_count: 0, workflow_runs: [] };
    if (p.includes('/jobs?')) return { total_count: 3, jobs: [{ id: 7, html_url: 'j7', steps: steps('Pre-pull (ci-image-sources)') }, { id: 8, steps: steps('Pre-pull (ci-image-sources)', 'skipped') }, { id: 9, steps: steps('tests') }] };
    return [{ message: 'WARN: CI-IMAGE-FALLBACK buildkit preferred m/b failed (timed out); pulled from d/b' }, { message: 'other' }];
  };
  const r = await readDay({ api, repo: 'o/r', day: '2026-12-29', warn: (w) => warnings.push(w) });
  assert.equal(r.complete, false);
  assert.deepEqual(r.jobs.map((j) => [j.url, j.warnings.length]), [['j7', 1]]);
  assert.match(warnings[0], /^WARN: .*base-image\.yml runs.*cannot be called clean/);
  const capped = async (p) => (p.includes('/workflows/ci.yml/') ? { total_count: 5000, workflow_runs: Array.from({ length: 100 }, (_, i) => ({ id: i, status: 'completed' })) } : { total_count: 0, workflow_runs: [], jobs: [] });
  assert.equal((await readDay({ api: capped, repo: 'o/r', day: 'd', warn: () => {} })).complete, false);
});

test('3 days running opens one ticket; 2, or 3 with a clean day between, opens none; unknown and not-used days are passed over', async () => {
  const open = async (state, status = 'Open') => {
    const calls = [];
    const appRun = async (app, command, input) => { calls.push([command, input]); return command === 'get' ? { status } : { id: 't/9' }; };
    const notes = await openTickets({ images: ['buildkit'], state, appRun, o: O, warn: () => {} });
    return { notes, created: calls.filter((c) => c[0] === 'create').length, calls };
  };
  assert.equal((await open(stateOf('fallback', 'fallback'))).created, 0);
  assert.equal((await open(stateOf('fallback', 'clean', 'fallback', 'fallback'))).created, 0);
  const three = await open(stateOf('fallback', 'unknown', 'fallback', 'not-used', 'fallback'));
  assert.equal(three.created, 1);
  assert.match(three.calls.find((c) => c[0] === 'comment')[1].body, /1 job\(s\) pulled from another source/);
  const had = { ...stateOf('fallback', 'fallback', 'fallback'), tickets: { buildkit: 't/5' } };
  assert.equal((await open(had, 'InProgress')).created, 0);
  assert.equal((await open(had, 'Done')).created, 1);
});

test('a failed ticket write is named in the line', async () => {
  const notes = await openTickets({ images: ['buildkit'], state: stateOf('fallback', 'fallback', 'fallback'), appRun: async () => { throw new Error('down'); }, o: O, warn: () => {} });
  assert.match(notes[0], /TICKET FAILED/);
});

test('3 unknown days are a fault of the count; not-used days never are', () => {
  assert.equal(trailing(stateOf('unknown', 'not-used', 'unknown', 'unknown').days, 'buildkit', 'unknown', ['not-used']).length, 3);
  assert.equal(trailing(stateOf('not-used', 'not-used', 'not-used').days, 'buildkit', 'unknown', ['not-used']).length, 0);
  assert.match(reportLine({ day: 'd', states: { buildkit: { state: 'unknown' }, odd: { state: 'fallback', used: 1, unhealthy: 0, jobs: 1 } }, known: ['buildkit'], notes: [], faults: ['buildkit'] }),
    /odd \(1 used, 0 unhealthy, of 1 jobs\); not fully read: buildkit; WARN: this count has been unreadable 3 days running for buildkit; WARN: unknown image name\(s\): odd/);
});

test('run: a stored fallback survives a re-read that cannot see it; a low budget reads nothing and says the count is missing; dry run saves nothing', async () => {
  let saved = 0;
  const base = { images: ['buildkit'], now: NOW, warn: () => {}, save: () => { saved += 1; }, appRun: async () => ({ id: 't/9' }), budget: async () => ({ ok: true }) };
  const api = async (p) => { if (p.includes('ci.yml')) throw new Error('HTTP 502'); return { total_count: 0, workflow_runs: [] }; };
  const was = { complete: false, images: { buildkit: { state: 'fallback', used: 1, unhealthy: 0, jobs: 1 } } };
  const r = await run({ ...O, day: '2026-12-29' }, { ...base, api, load: () => ({ days: { '2026-12-29': was }, tickets: {} }) });
  assert.equal(r.state.days['2026-12-29'].images.buildkit.state, 'fallback');
  const low = await run(O, { ...base, api, budget: async () => ({ ok: false, reason: 'low' }), load: () => ({}) });
  assert.equal(low.line, 'image fallbacks 2026-12-29 (UTC): count missing (not read)');
  saved = 0;
  await run({ ...O, send: false, day: '2026-12-29' }, { ...base, api, load: () => ({}) });
  assert.equal(saved, 0);
});

test('change 6: when the image count fails or is killed, the batching report still goes out and says the count is missing', async () => {
  const sent = [];
  const warned = [];
  const deps = {
    now: NOW, log: () => {}, warn: (m) => warned.push(m), writeOut: () => {}, fetch: () => ({ prs: [], calls: 0 }), readStall: async () => ({ stalled: { ok: false }, owed: { ok: false } }),
    appRun: async (app, command, input) => { sent.push(input.body); },
    readImages: () => readImageLine({ repo: 'o/r', daemon: 'http://127.0.0.1:1', sender: 's' }, { exec: async () => { throw Object.assign(new Error('x'), { killed: true }); } }),
  };
  await batching({ repo: 'o/r', send: true, sender: 's', tl: 'tl', out: null }, deps);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /image fallbacks: count missing \(no answer in 240 s\)/);
  assert.match(warned.join('\n'), /WARN: pr-budget-report: the image-fallback count failed/);
  assert.equal(await readImageLine({ repo: 'o/r' }, { exec: async () => ({ stdout: 'x\n{"line":"ok"}\n', stderr: '' }) }), 'ok');
});

test('change 5: a run counts dockerfile-frontend although image-sources.json lacks it, and names an image it does not know', async () => {
  const api = async (p) => (p.includes('/workflows/ci.yml/') ? { total_count: 1, workflow_runs: [{ id: 1, status: 'completed' }] }
    : p.includes('/workflows/') ? { total_count: 0, workflow_runs: [] }
      : p.includes('/annotations') ? [{ message: 'CI-IMAGE-FALLBACK newimage preferred m failed (r); pulled from x' }]
        : { total_count: 1, jobs: [{ id: 7, html_url: 'u', steps: [{ name: 'Pre-pull (ci-image-sources)', conclusion: 'success' }] }] });
  const { line, state } = await run({ ...O, send: false, day: '2026-12-29' }, { images: ['buildkit'], api, now: NOW, warn: () => {}, load: () => ({}), save: () => {}, budget: async () => ({ ok: true }) });
  assert.equal(state.days['2026-12-29'].images['dockerfile-frontend'].state, 'clean');
  assert.match(line, /WARN: unknown image name\(s\): newimage/);
});

test('t/3667: a day is started only if it can finish: 80 s days give two of the three, 100 s days one', async () => {
  const api = async (p) => (p.includes('/workflows/') ? { total_count: 0, workflow_runs: [] } : { total_count: 0, jobs: [] });
  for (const [seconds, read] of [[80, 2], [100, 1], [20, 3]]) {
    let t = 0;
    const warned = [];
    const { state } = await run({ ...O, send: false }, { images: ['buildkit'], api, now: NOW, clock: () => t, warn: (m) => warned.push(m), load: () => ({}), save: () => {}, budget: async () => { t += seconds * 1000; return { ok: true }; } });
    assert.equal(Object.keys(state.days).length, read, `${seconds} s days`);
    assert.equal(warned.some((m) => /out of time/.test(m)), read < 3);
  }
});

test('t/3759: an older day that runs out of time is dropped; the newest day is still reported, its ticket opened, and the requests aborted', async () => {
  const signals = [];
  const api = async (p, signal) => {
    if (p.includes('2026-12-28')) { signals.push(signal); return new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted')))); }   // answers only when aborted
    if (p.includes('/workflows/ci.yml/')) return { total_count: 1, workflow_runs: [{ id: 1, status: 'completed' }] };
    if (p.includes('/workflows/')) return { total_count: 0, workflow_runs: [] };
    if (p.includes('/jobs?')) return { total_count: 1, jobs: [{ id: 7, html_url: 'j7', steps: [{ name: 'x (ci-image-sources)', conclusion: 'success' }] }] };
    return [{ message: 'CI-IMAGE-FALLBACK buildkit preferred m/b failed (timed out); pulled from d/b' }];
  };
  const older = { complete: false, images: { buildkit: { state: 'fallback', used: 1, unhealthy: 0, jobs: 1, source: 'm', reason: 'r', links: ['u'] } } };
  const warned = [];
  const saves = [];
  const created = [];
  const { line, state } = await run({ ...O, send: true, seconds: 1 }, {
    images: ['buildkit'], api, now: NOW, warn: (m) => warned.push(m), budget: async () => ({ ok: true }),
    load: () => ({ days: { '2026-12-28': structuredClone(older), '2026-12-27': structuredClone(older) }, tickets: {} }),
    save: (s) => saves.push(structuredClone(s)),
    appRun: async (app, command) => { if (command === 'create') created.push(command); return { id: 't/9' }; },
  });
  assert.match(line, /^image fallbacks 2026-12-29 \(UTC\): buildkit \(1 used/);
  assert.match(line, /buildkit: 3 days running, opened t\/9/);
  assert.equal(created.length, 1);
  for (const s of [...saves, state]) assert.deepEqual(s.days['2026-12-28'], older, 'nothing saved for the abandoned day');
  assert.ok(signals.length > 0 && signals.every((s) => s.aborted), 'its requests are aborted');
  assert.deepEqual(warned.map((m) => /out of time while reading 2026-12-28/.test(m)), [true], 'one WARN, not one per aborted request');
});

test('t/3759: with the newest day already stored, a backfill that runs out of time still reports the newest day', async () => {
  const api = async () => new Promise(() => {});
  const { line } = await run({ ...O, send: false, seconds: 0.5 }, {
    images: ['buildkit'], api, now: NOW, warn: () => {}, budget: async () => ({ ok: true }), save: () => {},
    load: () => ({ days: { '2026-12-29': { complete: true, images: { buildkit: { state: 'clean', jobs: 2 } } } }, tickets: {} }),
  });
  assert.equal(line, 'image fallbacks 2026-12-29 (UTC): none seen');
});

test('t/3212: the repeated-failure ticket for an image we would copy names t/3212, and no other image does', () => {
  const stored = stateOf('fallback', 'fallback', 'fallback').days;
  assert.match(ticketText('buildkit', Object.keys(stored), stored), /reopen t\/3212/);
  const other = Object.fromEntries(Object.entries(stored).map(([d, v]) => [d, { ...v, images: { 'dockerfile-frontend': v.images.buildkit } }]));
  assert.doesNotMatch(ticketText('dockerfile-frontend', Object.keys(other), other), /t\/3212/);
});
