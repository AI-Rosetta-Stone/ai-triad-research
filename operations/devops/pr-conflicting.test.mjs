// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2086: enqueue-pr refuses a CONFLICTING PR first, with its own reason, ahead of the vehicle and window rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { enqueuePR, conflictVerdict, readMergeable, CONFLICTING_TEXT } from './enqueue-pr.mjs';
import { HUMAN_REFUSAL_REASONS, postNeedsHuman } from './t1-enqueue-sweep.mjs';
import { HUMAN_CLEARABLE_REFUSALS, classifyEnqueueFailure, needsPersonComment } from './dependabot-enqueue-sweep.mjs';

const CURRENT = () => ({ ok: true, reason: 'current', mainSha: 'f'.repeat(40), paths: ['operations/devops/enqueue-pr.mjs'] });
const WANTED_TEXT = 'PR is CONFLICTING: reviews cannot re-trigger merge-approval; merge main and push';

// A gh whose `pr view --json mergeable` answers from a script: each entry is a mergeable value or 'throw'.
function mergeableGh(script) {
  const calls = [];
  const fn = (args) => {
    calls.push(args);
    assert.ok(args.join(' ').includes('--json mergeable'), `only the mergeable read may happen here, got: ${args.join(' ')}`);
    const next = script[Math.min(calls.length - 1, script.length - 1)];
    if (next === 'throw') throw new Error('gh: HTTP 502\nsecond line');
    return JSON.stringify({ mergeable: next });
  };
  fn.calls = calls;
  return fn;
}

test('t/2086 pure: only CONFLICTING refuses; MERGEABLE, UNKNOWN, null and junk proceed', () => {
  assert.deepEqual(conflictVerdict('CONFLICTING'), { allow: false, reason: 'pr_conflicting', detail: WANTED_TEXT });
  assert.equal(CONFLICTING_TEXT, WANTED_TEXT);
  assert.equal(conflictVerdict('conflicting').allow, false, 'case does not matter');
  for (const m of ['MERGEABLE', 'UNKNOWN', null, undefined, '', 'something']) assert.equal(conflictVerdict(m).allow, true, String(m));
});

test('t/2086: a CONFLICTING PR refuses with pr_conflicting EVEN WHEN the vehicle (window) rule would refuse too, and the vehicle check never runs', async () => {
  let vehicleCalls = 0;
  const vehicle = async () => { vehicleCalls++; return { allow: false, reason: 'second_train_in_window', detail: 'a second train this close' }; };
  const gh = mergeableGh(['CONFLICTING']);
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh, currency: CURRENT, vehicle }), (err) => {
    assert.equal(err.name, 'ActionableError');
    assert.equal(err.reason, 'pr_conflicting');
    assert.match(err.message, /refusing to arm\/enqueue #42 on o\/r \(pr_conflicting\)/);
    assert.ok(err.message.includes(WANTED_TEXT), err.message);
    assert.match(err.message, /Goal:[\s\S]*Problem:[\s\S]*Location:[\s\S]*Next steps:/);
    return true;
  });
  assert.equal(vehicleCalls, 0, 'refused before the vehicle (and its window rule)');
  assert.equal(gh.calls.length, 1);
});

test('t/2086: MERGEABLE is unchanged (the vehicle check runs next)', async () => {
  let vehicleCalls = 0;
  const gh = mergeableGh(['MERGEABLE']);
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh, currency: CURRENT, vehicle: async () => { vehicleCalls++; return { allow: false, reason: 'not_a_vehicle', detail: 'x' }; } }),
    (err) => err.reason === 'not_a_vehicle');
  assert.equal(vehicleCalls, 1);
  assert.equal(gh.calls.length, 1);
});

test('t/2086: UNKNOWN is read once more after the wait; UNKNOWN then CONFLICTING refuses, UNKNOWN twice proceeds', async () => {
  const waits = [];
  const wait = async (ms) => { waits.push(ms); };
  const g1 = mergeableGh(['UNKNOWN', 'CONFLICTING']);
  assert.equal(await readMergeable('o/r', 42, { gh: g1, sleepMs: 1234, wait }), 'CONFLICTING');
  assert.equal(g1.calls.length, 2); assert.deepEqual(waits, [1234]);

  const g2 = mergeableGh(['UNKNOWN', 'UNKNOWN']);
  assert.equal(await readMergeable('o/r', 42, { gh: g2, sleepMs: 1, wait }), 'UNKNOWN');
  assert.equal(g2.calls.length, 2, 'retried once, not forever');
  assert.equal(conflictVerdict('UNKNOWN').allow, true, 'then proceeds as today');

  const g3 = mergeableGh(['MERGEABLE']);
  assert.equal(await readMergeable('o/r', 42, { gh: g3, sleepMs: 1, wait }), 'MERGEABLE');
  assert.equal(g3.calls.length, 1, 'no retry when it is known');

  let vehicleCalls = 0;
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh: mergeableGh(['UNKNOWN', 'CONFLICTING']), currency: CURRENT, vehicle: async () => { vehicleCalls++; return { allow: true }; } }), (err) => err.reason === 'pr_conflicting');
  assert.equal(vehicleCalls, 0);
});

test('t/2086: an unreadable mergeable state WARNs and proceeds to the later checks (never a silent pass, never a refusal for the wrong reason)', async () => {
  const warns = [];
  const orig = console.warn; console.warn = (...a) => warns.push(a.join(' '));
  try {
    assert.equal(await readMergeable('o/r', 42, { gh: mergeableGh(['throw']), sleepMs: 0 }), null);
  } finally { console.warn = orig; }
  assert.equal(warns.length, 1);
  assert.match(warns[0], /^WARN: enqueue-pr could not read the mergeable state of #42 on o\/r \(gh: HTTP 502\); the conflict check is skipped/, 'first line of the error only');
});

test('t/2086 pin (Quality p/262#219): the mergeable read names the PR AND its repo, exactly (a read without -R asks the cwd repo, not the PR\'s)', async () => {
  const gh = mergeableGh(['MERGEABLE']);
  await readMergeable('o/r', 42, { gh, sleepMs: 0, wait: async () => {} });
  assert.deepEqual(gh.calls, [['pr', 'view', '42', '-R', 'o/r', '--json', 'mergeable']]);

  const viaEnqueue = mergeableGh(['CONFLICTING']);
  await assert.rejects(() => enqueuePR('ai-triad/other-repo', 7, { sleepMs: 0, gh: viaEnqueue, currency: CURRENT, vehicle: async () => ({ allow: true }) }), (err) => err.reason === 'pr_conflicting');
  assert.deepEqual(viaEnqueue.calls, [['pr', 'view', '7', '-R', 'ai-triad/other-repo', '--json', 'mergeable']], 'enqueuePR passes ITS repo and PR number');
});

test('t/2086 pin (Quality p/262#219): enqueuePR hands its sleepMs to the UNKNOWN re-read (it does not wait the 5000 ms default)', async () => {
  // readMergeable's own default wait is the module's real sleep; time the real call: a 20 ms sleepMs must finish far inside 5000 ms.
  const started = Date.now();
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 20, gh: mergeableGh(['UNKNOWN', 'CONFLICTING']), currency: CURRENT, vehicle: async () => ({ allow: true }) }), (err) => err.reason === 'pr_conflicting');
  const took = Date.now() - started;
  assert.ok(took >= 15 && took < 2000, `waited about the given sleepMs (20 ms), took ${took} ms`);
});

test('t/2086 sweeps: pr_conflicting is a person-clearable refusal in BOTH sweeps, classified from the enqueue-pr message, with its own wording', async () => {
  assert.ok(HUMAN_REFUSAL_REASONS.includes('pr_conflicting'));
  assert.ok(HUMAN_CLEARABLE_REFUSALS.includes('pr_conflicting'));
  assert.deepEqual([...HUMAN_REFUSAL_REASONS].sort(), [...HUMAN_CLEARABLE_REFUSALS].sort());

  let thrown;
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh: mergeableGh(['CONFLICTING']), currency: CURRENT, vehicle: async () => ({ allow: true }) }), (err) => { thrown = err; return true; });
  assert.deepEqual(classifyEnqueueFailure(thrown), { kind: 'policy', reason: 'pr_conflicting' });

  const dep = needsPersonComment({ reason: 'pr_conflicting', headSha: 'abc123' });
  assert.match(dep, /CONFLICTING/); assert.doesNotMatch(dep, /workflow or a gate script/);

  const posted = [];
  postNeedsHuman('o/r', { number: 42, headRefOid: 'a'.repeat(40), reviewId: 7 }, 'pr_conflicting', { ghFn: (args) => { posted.push(args.join(' ')); return ''; } });
  assert.equal(posted.length, 1);
  assert.match(posted[0], /pr_conflicting/); assert.match(posted[0], /CONFLICTING with main[^\n]*merges main and pushes/); assert.doesNotMatch(posted[0], /See the sweep log/);
});
