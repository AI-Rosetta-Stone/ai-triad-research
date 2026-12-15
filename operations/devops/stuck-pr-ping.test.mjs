// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/535: stuck-PR alert -> one Interweave ping per owner per run. Arms: blocker parsing; owner
// resolution in each branch (title/branch ticket, body ticket, files, Dependabot, human, archived,
// none); one message per owner listing only NEW keys; a new head or blocker is a new key; TL
// escalation after 2 days, once, one message; dry-run sends nothing and writes no ledger; a failed
// send is not recorded; a bridge QueryError sends nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  latestBlocker, resolveOwner, citedTickets, planRun, recordSent, keyOf, run, parseArgs,
  DEVOPS_LEAD, TECH_LEAD, SENDER, HEADER, ESCALATE_AFTER_MS, safeRemedy, TRAIN_OWNERS, MULTI_OWNER_TRAINS, trainArea, HOLD_LABELS, holdLabelOf, QUEUE_RESOLVED_CLASSES, queuedStateOf,
  HOLD_NAG_LABELS, HOLD_NAG_UNHELD_INTERVAL_MS, HOLD_NAG_HELD_INTERVAL_MS, HOLD_NAG_SLACK_MS, heldLineOf, holdAppliedAt, holdKeyOf, planHoldNags } from './stuck-pr-ping.mjs';
import { ENQUEUE_REMEDY } from './stuck-pr-classifier.mjs';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const ARCHIVED = '33333333-3333-3333-3333-333333333333';
const known = new Set([A, B, DEVOPS_LEAD, TECH_LEAD]);
const NOW = Date.parse('2026-11-24T22:00:00Z');
const pr = (n, over = {}) => ({ number: n, title: `PR ${n}`, body: '', branch: `feat/x${n}`, head: `${n}`.padEnd(40, 'a'), author: 'jpsnover', ...over });
const blocker = (cls = 'merge-conflict', remedy = null) => ({ class: cls, sha: 'a'.repeat(40), remedy });

test('latestBlocker: the newest alert marker wins, with its Remedy line', () => {
  const c = [
    { body: 'chatter' },
    { body: 'Blocker: `ci-red`\n<!-- stuck-pr-alert:ci-red:abcdef1 -->' },
    { body: 'Blocker: `merge-conflict`\nRemedy: rebase onto main.\n<!-- stuck-pr-alert:merge-conflict:0123456789abcdef -->' },
  ];
  assert.deepEqual(latestBlocker(c), { class: 'merge-conflict', sha: '0123456789abcdef', remedy: 'rebase onto main.' });
  assert.equal(latestBlocker([{ body: 'no marker' }]), null);
  assert.equal(latestBlocker(undefined), null);
});

test('resolveOwner: the title/branch ticket beats the body; its agent assignee is the owner', () => {
  const tickets = { 501: { id: A, kind: 'agent' }, 502: { id: B, kind: 'agent' } };
  const r = resolveOwner(pr(1, { branch: 'devops/t501-x', body: 'see t/502' }), { ticketAssignee: (n) => tickets[n] ?? null, fileOwners: null, known });
  assert.deepEqual(r, { to: A, why: 'title/branch cites t/501', fallback: false });
});

test('resolveOwner: with no title/branch ticket, the body ticket decides', () => {
  const r = resolveOwner(pr(1, { branch: 'feat/x', body: 'Fixes t/502.' }), { ticketAssignee: (n) => (n === 502 ? { id: B, kind: 'agent' } : null), fileOwners: null, known });
  assert.equal(r.to, B);
});

test('resolveOwner: no ticket ref -> the majority owner of the changed files', () => {
  const r = resolveOwner(pr(1, { branch: 'feat/x' }), { ticketAssignee: () => null, fileOwners: [A, A, B], known });
  assert.equal(r.to, A);
  assert.match(r.why, /owns 2\/3 changed files/);
});

for (const [label, p, opts, re] of [
  ['Dependabot PR', pr(1, { author: 'app/dependabot', branch: 'dependabot/npm/x' }), {}, /Dependabot/],
  ['ticket assigned to the human (never pinged)', pr(1, { branch: 'feat/t501' }), { ticketAssignee: () => ({ id: 'human', kind: 'human' }) }, /never pinged/],
  ['archived/unknown assignee', pr(1, { branch: 'feat/t501' }), { ticketAssignee: () => ({ id: ARCHIVED, kind: 'agent' }) }, /not a live collaborator/],
  ['cited ticket has no assignee', pr(1, { branch: 'feat/t501' }), { ticketAssignee: () => null }, /none assigned/],
  ['no ticket and no majority owner', pr(1), { fileOwners: [A, B] }, /no majority owner/],
  ['no ticket and files not looked up', pr(1), { fileOwners: null }, /no majority owner/],
]) {
  test(`resolveOwner -> DevOps Lead: ${label}`, () => {
    const r = resolveOwner(p, { ticketAssignee: () => null, fileOwners: null, known, ...opts });
    assert.equal(r.to, DEVOPS_LEAD);
    assert.equal(r.fallback, true);
    assert.match(r.why, re);
  });
}

test('citedTickets: tier tokens are not tickets (`ci(t1-approval-guard)`, `(Tier: T2)`); the branch ticket stays', () => {
  const r = citedTickets(pr(5283, { title: 'ci(t1-approval-guard): use the shared retry (Tier: T2)', branch: 'devops/t238-withretry-split' }));
  assert.deepEqual([...r.primary], [238]);
});

test('resolveOwner: a cited ticket that does not exist here is named as not found, and goes to the DevOps Lead', () => {
  const r = resolveOwner(pr(1, { branch: 'devops/t4971-cache-prune' }), { ticketAssignee: () => undefined, fileOwners: null, known });
  assert.equal(r.to, DEVOPS_LEAD);
  assert.match(r.why, /t\/4971 not found in this tracker/);
});

// The alert is raised at the PR's own head (pr-triage writes the head into the marker).
const item = (n, to, cls = 'merge-conflict', over = {}) => {
  const p = pr(n, over);
  return { pr: p, blocker: { ...blocker(cls, 'rebase onto main.'), sha: p.head }, owner: { to, why: 'x', fallback: to === DEVOPS_LEAD } };
};

test('planRun: ONE message per owner listing all their new keys; each starts with the automated header', () => {
  const { messages } = planRun([item(1, A), item(2, A), item(3, B)], { keys: {} }, NOW);
  assert.equal(messages.length, 2);
  const toA = messages.find((m) => m.to === A);
  assert.deepEqual(toA.keys, [item(1, A), item(2, A)].map((i) => keyOf(i.pr, i.blocker)));
  assert.ok(toA.body.startsWith(HEADER));
  assert.match(toA.body, /2 of your PRs are stuck/);
  assert.match(toA.body, /#1 PR 1 .*blocker `merge-conflict`; remedy: rebase onto main\./);
  assert.ok(messages.every((m) => m.to !== 'human'));
});

test('planRun: a key already pinged is not re-sent; a new alert at a new head, or a new blocker, is a new key', () => {
  const ledger = recordSent({ keys: {} }, planRun([item(1, A)], { keys: {} }, NOW).messages, NOW);
  assert.deepEqual(planRun([item(1, A)], ledger, NOW + 3600e3).messages, []);
  const newHead = planRun([item(1, A, 'merge-conflict', { head: 'b'.repeat(40) })], ledger, NOW + 3600e3).messages; // marker re-raised at the new head
  assert.equal(newHead.length, 1);
  const newBlocker = planRun([item(1, A, 'ci-red')], ledger, NOW + 3600e3).messages;
  assert.equal(newBlocker.length, 1);
});

test('planRun: escalation after 2 days goes to the Tech Lead in ONE message, and only once per key', () => {
  const ledger = recordSent({ keys: {} }, planRun([item(1, A), item(2, B)], { keys: {} }, NOW).messages, NOW);
  assert.deepEqual(planRun([item(1, A), item(2, B)], ledger, NOW + ESCALATE_AFTER_MS - 1).messages, [], 'not before 2 days');
  const later = NOW + ESCALATE_AFTER_MS;
  const { messages } = planRun([item(1, A), item(2, B)], ledger, later);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, TECH_LEAD);
  assert.equal(messages[0].kind, 'escalation');
  assert.equal(messages[0].keys.length, 2);
  assert.match(messages[0].body, /owner pinged: 1111/);
  const after = recordSent(ledger, messages, later);
  assert.deepEqual(planRun([item(1, A), item(2, B)], after, later + 1e9).messages, [], 'escalated once');
});

test('planRun: a PR that is no longer alerted is not escalated', () => {
  const ledger = recordSent({ keys: {} }, planRun([item(1, A)], { keys: {} }, NOW).messages, NOW);
  assert.deepEqual(planRun([], ledger, NOW + 2 * ESCALATE_AFTER_MS).messages, []);
});

// ── whole run, all I/O injected ─────────────────────────────────────────────────────────────

function deps({ sendFails = new Set(), queryError = null, ledger = { keys: {} } } = {}) {
  const sent = [];
  const logs = [];
  const written = [];
  const at = (p, b) => ({ pr: p, blocker: { ...b, sha: p.head } }); // alert raised at the PR's own head
  const facts = new Map([
    [10, at(pr(10, { branch: 'devops/t501-x' }), blocker('merge-conflict'))],
    [11, at(pr(11, { branch: 'feat/t502-y' }), blocker('ci-red', 'fix the failing job'))],
    [12, at(pr(12, { author: 'app/dependabot', branch: 'dependabot/npm/jest-dom' }), blocker('merge-conflict'))],
    [13, { pr: pr(13, { branch: 'feat/t501-z' }), blocker: blocker('ci-red') }], // raised at an older head
  ]);
  return {
    sent, logs, written,
    d: {
      log: (s) => logs.push(s),
      readAlerts: () => (queryError ? { QueryError: queryError } : { OwnerAlerts: [{ number: 10 }, { number: 12 }, { number: 13 }], TLAlerts: [{ number: 11 }, { number: 10 }] }),
      readPrFacts: (_repo, numbers) => new Map(numbers.map((n) => [n, facts.get(n)])),
      readHolds: () => ({ prs: [], truncated: false }),   // t/2268: no network in a test
      knownCollaborators: async () => known,
      fileOwnersFor: async () => null,
      appRun: async (app, command, args) => {
        if (app === 'tickets' && command === 'get') return { assignee: { 501: { id: A, kind: 'agent' }, 502: { id: B, kind: 'agent' } }[Number(args.id.slice(2))] ?? null };
        if (app === 'chat' && command === 'send') {
          if (sendFails.has(args.to)) throw new Error('Busy');
          sent.push(args);
          return { ping: 'p/1#1' };
        }
        throw new Error(`unexpected ${app} ${command}`);
      },
      ledger,
      writeLedger: (l) => written.push(l),
      nowMs: NOW,
      // No network in a test: the landing-vehicle check is always injected (t/535).
      checkVehicle: async () => ({ allow: true, reason: 'train' }),
    },
  };
}

test('run, DEFAULT dry-run: plans one message per owner, sends nothing, writes no ledger', async () => {
  const { d, sent, logs, written } = deps();
  const r = await run(parseArgs([]), d);
  assert.equal(sent.length, 0);
  assert.equal(written.length, 0);
  assert.deepEqual(r.messages.map((m) => m.to).sort(), [A, B, DEVOPS_LEAD].sort());
  assert.ok(logs.some((l) => l.startsWith('[dry-run] would send to')));
  assert.ok(logs.some((l) => /^stale alert, not pinged: #13 `ci-red`/.test(l)), logs.join(' | '));
  assert.match(logs.at(-1), /4 alerted PR\(s\); 3 message\(s\) planned \(dry-run, nothing sent; pass --send to send\)/);
});

test('run --send: sends as the DevOps Worker, records only accepted messages', async () => {
  const { d, sent, written } = deps({ sendFails: new Set([B]) });
  const r = await run(parseArgs(['--send']), d);
  assert.equal(sent.length, 2);
  assert.ok(sent.every((s) => s.sender === SENDER));
  assert.equal(r.failed.length, 1);
  assert.equal(written.length, 1);
  const keys = Object.keys(written[0].keys);
  assert.ok(keys.some((k) => k.startsWith('#10@')) && keys.some((k) => k.startsWith('#12@')));
  assert.ok(!keys.some((k) => k.startsWith('#11@')), 'the failed send to B is not recorded, so it is retried');
});

test('run: a bridge QueryError stops the run with an ActionableError and sends nothing', async () => {
  const { d, sent } = deps({ queryError: 'HTTP 401' });
  await assert.rejects(run(parseArgs(['--send']), d), (e) => e.name === 'ActionableError' && /HTTP 401/.test(e.message) && /Nothing was sent/.test(e.message));
  assert.equal(sent.length, 0);
});

test('parseArgs: dry-run unless --send; only a loopback daemon', () => {
  assert.equal(parseArgs([]).send, false);
  assert.equal(parseArgs(['--send']).send, true);
  assert.throws(() => parseArgs(['--daemon', 'http://example.com:7420']), /loopback/);
  assert.throws(() => parseArgs(['--sned']), /unknown argument/);
});

test('an alert raised at an older head is not pinged: it is listed as stale; a push alone never re-pings', () => {
  const raised = { class: 'ci-red', sha: 'c'.repeat(40), remedy: null };
  const it = (head) => ({ pr: pr(7, { head }), blocker: raised, owner: { to: A, why: 'x', fallback: false } });
  const first = planRun([it('c'.repeat(40))], { keys: {} }, NOW);
  assert.equal(first.messages.length, 1);
  const moved = planRun([it('d'.repeat(40))], { keys: {} }, NOW);
  assert.deepEqual(moved.messages, []);
  assert.deepEqual(moved.stale.map((x) => x.pr.number), [7]);
  const ledger = recordSent({ keys: {} }, first.messages, NOW);
  assert.deepEqual(planRun([it('d'.repeat(40))], ledger, NOW + 2 * ESCALATE_AFTER_MS).messages, [], 'a stale alert is not escalated either');
});

test('owner order (t/535#5): title/branch ticket, then the changed files, then a body ticket as the last fallback', () => {
  const tickets = { 501: { id: A, kind: 'agent' }, 502: { id: B, kind: 'agent' } };
  const ta = (n) => tickets[n] ?? null;
  assert.equal(resolveOwner(pr(1, { branch: 'feat/t501', body: 'see t/502' }), { ticketAssignee: ta, fileOwners: [B, B], known }).to, A);
  assert.equal(resolveOwner(pr(1, { branch: 'feat/x', body: 'see t/502' }), { ticketAssignee: ta, fileOwners: [A, A, B], known }).to, A, 'files beat the body ticket');
  assert.equal(resolveOwner(pr(1, { branch: 'feat/x', body: 'see t/502' }), { ticketAssignee: ta, fileOwners: [A, B], known }).to, B, 'no majority -> the body ticket');
  const missingPrimary = resolveOwner(pr(1, { branch: 'feat/t4971', body: '' }), { ticketAssignee: () => undefined, fileOwners: [B, B, B], known });
  assert.equal(missingPrimary.to, B, 'a title/branch ticket not found here falls through to the files');
});

// ── t/535 (Lead p/233#56, t/537#27): an old alert comment's unsafe remedy is never forwarded ──
const OLD_ARM_REMEDY = 'Every required context is green and the PR has an approved review, but auto-merge was never armed -- arm it (gh pr merge --auto --squash --match-head-commit <sha>), or merge directly if mergeStateStatus is already CLEAN.';
const OLD_T0_REMEDY = 'Every required context is green and this is a T0 PR with no outstanding GitHub review required by default -- arm it, UNLESS the linked ticket\'s own acceptance criteria name a required review.';

test('t/535 safeRemedy (approved-not-armed): a remedy naming gh pr merge, a direct merge or "arm it" is replaced by ENQUEUE_REMEDY', () => {
  for (const r of [OLD_ARM_REMEDY, OLD_T0_REMEDY, 'merge it directly', 'do a direct merge', 'run gh  pr  merge 5 --squash']) {
    const out = safeRemedy(r, 'approved-not-armed');
    assert.ok(out.endsWith(ENQUEUE_REMEDY), out);
    assert.match(out, /^\(the alert comment's remedy was replaced/);
    assert.ok(!out.includes('--auto'), out);
  }
});

// Quality on #5461: for any other class the enqueue text is never substituted; only the offending
// part is dropped, so the run id and the re-run step survive.
const OLD_STUCK_RUN = "Re-trigger first (toggle auto-merge or a label); if that doesn't clear it, cancel and re-run run 45507837195.";
const MY_FIRST_STUCK_RUN = "Re-trigger first (toggle a label or push an empty commit; never re-arm with gh pr merge); if that doesn't clear it, cancel and re-run run 45507837195.";
const NEW_STUCK_RUN = "Re-trigger first (toggle a label or push an empty commit); if that doesn't clear it, cancel and re-run run 45507837195.";

test('t/535 safeRemedy (stuck-required-run, OLD text): drops only "(toggle auto-merge or a label)", keeps the run id and the re-run step', () => {
  const out = safeRemedy(OLD_STUCK_RUN, 'stuck-required-run');
  assert.equal(out, "Re-trigger first; if that doesn't clear it, cancel and re-run run 45507837195.");
  assert.ok(!out.includes(ENQUEUE_REMEDY));
});

test('t/535 safeRemedy (stuck-required-run): the first #5461 wording loses only its parenthetical; the NEW wording passes through unchanged', () => {
  assert.equal(safeRemedy(MY_FIRST_STUCK_RUN, 'stuck-required-run'), "Re-trigger first; if that doesn't clear it, cancel and re-run run 45507837195.");
  assert.equal(safeRemedy(NEW_STUCK_RUN, 'stuck-required-run'), NEW_STUCK_RUN);
});

test('t/535 safeRemedy (other classes): an offending sentence is dropped, the rest kept; nothing safe left -> null; never the enqueue text', () => {
  assert.equal(safeRemedy('Check the queue. Then merge it directly.', 'queued-stuck'), 'Check the queue.');
  assert.equal(safeRemedy('merge it directly', 'idle'), null);
  assert.equal(safeRemedy('gh pr merge 5 --squash', 'merge-conflict'), null);
  for (const r of [OLD_ARM_REMEDY, 'Check the queue. Then merge it directly.']) {
    const out = safeRemedy(r, 'queued-stuck');
    assert.ok(out == null || !out.includes(ENQUEUE_REMEDY), String(out));
    assert.ok(out == null || !/gh pr merge|merge directly|arm it/i.test(out), String(out));
  }
});

test('t/535 safeRemedy: a safe remedy, the new classifier remedy, and null pass through unchanged, for any class', () => {
  for (const cls of [null, 'approved-not-armed', 'stuck-required-run', 'queued-stuck']) {
    for (const r of ['rebase onto main.', `Every required context is green ... -- ${ENQUEUE_REMEDY}`, 'disarm it first', 'it is already armed, do not re-arm it.', 'check run 123 for a hang', NEW_STUCK_RUN]) {
      assert.equal(safeRemedy(r, cls), r, `${cls}: ${r}`);
    }
    assert.equal(safeRemedy(null, cls), null);
  }
});

test('t/535: latestBlocker keeps a stuck-required-run alert\'s run id and re-run step (old comment text)', () => {
  const c = [{ body: `Blocker: \`stuck-required-run\`\nRemedy: ${OLD_STUCK_RUN}\n<!-- stuck-pr-alert:stuck-required-run:0123456789abcdef -->` }];
  const b = latestBlocker(c);
  assert.equal(b.class, 'stuck-required-run');
  assert.match(b.remedy, /cancel and re-run run 45507837195/);
  assert.ok(!b.remedy.includes(ENQUEUE_REMEDY));
  assert.doesNotMatch(b.remedy, /auto-merge/);
});

test('t/535: latestBlocker rewrites an old alert comment\'s arm remedy, so planRun never forwards it', () => {
  const c = [{ body: `Blocker: \`approved-not-armed\`\nRemedy: ${OLD_ARM_REMEDY}\n<!-- stuck-pr-alert:approved-not-armed:0123456789abcdef -->` }];
  const b = latestBlocker(c);
  assert.equal(b.class, 'approved-not-armed');
  assert.ok(b.remedy.endsWith(ENQUEUE_REMEDY));
  assert.doesNotMatch(b.remedy.split(ENQUEUE_REMEDY).join(''), /gh pr merge|merge directly/);
});

// ── t/535#24, Lead p/233#180 and #197: train routing, the landing-vehicle skip, the self-skip ─────────────────────

test('trainArea: area trains (with a same-day letter suffix) and the weekly docs train; anything else is not a train', () => {
  assert.equal(trainArea('train/devops-20261125'), 'devops');
  assert.equal(trainArea('train/debate-20261125b'), 'debate');
  assert.equal(trainArea('train/renderer-20261126'), 'renderer');
  assert.equal(trainArea('docs/weekly-2026-48'), 'docs-weekly');
  for (const b of ['feat/t611-x', 'train/devops', 'train/devops-2026112', 'xtrain/devops-20261125', 'docs/weekly-26-48', '']) assert.equal(trainArea(b), null, b);
});

test('resolveOwner: a train PR goes to its train owner, ahead of any ticket its title cites (#5522 case)', () => {
  const live = new Set([...known, ...Object.values(TRAIN_OWNERS)]);
  const p = pr(5522, { title: 'train/devops-20261125 (6): t/607, t/116b, t/605', branch: 'train/devops-20261125' });
  const r = resolveOwner(p, { ticketAssignee: () => ({ id: A, kind: 'agent' }), fileOwners: null, known: live });
  assert.deepEqual([r.to, r.fallback], [DEVOPS_LEAD, false]);
  assert.match(r.why, /devops train owner/);
  assert.equal(resolveOwner(pr(5487, { branch: 'train/debate-20261125b' }), { ticketAssignee: () => null, fileOwners: null, known: live }).to, TRAIN_OWNERS.debate);
  assert.equal(resolveOwner(pr(5479, { branch: 'docs/weekly-2026-48' }), { ticketAssignee: () => null, fileOwners: null, known: live }).to, TRAIN_OWNERS['docs-weekly']);
});

test('resolveOwner: an unlisted train area, or a train owner who is not live, falls back to ticket routing with a WARN (never guessed)', () => {
  const warns = [];
  const r = resolveOwner(pr(1, { branch: 'train/infra-20261126', title: 'infra train t/501' }), { ticketAssignee: (n) => (n === 501 ? { id: A, kind: 'agent' } : null), fileOwners: null, known, warn: (w) => warns.push(w) });
  assert.equal(r.to, A, 'routed by its ticket');
  assert.match(warns[0], /unlisted area 'infra'/);
  const warns2 = [];
  const r2 = resolveOwner(pr(2, { branch: 'train/server-20261126' }), { ticketAssignee: () => null, fileOwners: null, known, warn: (w) => warns2.push(w) }); // TaxonomyServer not in `known`
  assert.equal(r2.to, DEVOPS_LEAD);
  assert.match(warns2[0], /server train, but its owner .* is not a live collaborator/);
});

test('planRun: a PR the landing-vehicle check would refuse, and a PR owned by the sender, are listed, never messaged, never recorded', () => {
  const held = { ...item(5, A, 'approved-not-armed'), vehicleHold: 'not_a_vehicle' };
  const mine = item(6, SENDER, 'approved-not-armed');
  const r = planRun([held, mine, item(7, B)], { keys: {} }, NOW);
  assert.deepEqual(r.messages.map((m) => m.to), [B]);
  assert.deepEqual(r.vehicle.map((x) => x.pr.number), [5]);
  assert.deepEqual(r.own.map((x) => x.pr.number), [6]);
  assert.ok(r.messages.every((m) => m.to !== SENDER));
});

// t/535, Lead p/233#197 (t/656): the approved-not-armed ping asks enqueue-pr's own landing-vehicle check.
function vehicleRun(facts, verdicts, extra = {}) {
  const asked = [];
  const logs = [];
  return run(parseArgs([]), {
    log: (s) => logs.push(s),
    readAlerts: () => ({ OwnerAlerts: [...facts.keys()].map((number) => ({ number })), TLAlerts: [] }),
    readPrFacts: (_r, ns) => new Map(ns.map((n) => [n, facts.get(n)])),
    readHolds: () => ({ prs: [], truncated: false }),   // t/2268: no network in a test
    knownCollaborators: async () => new Set([...known, SENDER]),
    fileOwnersFor: async () => null,
    appRun: async (app, command, args) => {
      if (app === 'tickets' && command === 'get') return { assignee: { 501: { id: A, kind: 'agent' }, 502: { id: B, kind: 'agent' }, 599: { id: SENDER, kind: 'agent' } }[Number(args.id.slice(2))] ?? null };
      throw new Error(`unexpected ${app} ${command}`);
    },
    checkVehicle: async (n) => { asked.push(n); const v = verdicts[n]; if (v instanceof Error) throw v; return v; },
    ledger: { keys: {} }, writeLedger: () => {}, nowMs: NOW, ...extra,
  }).then((r) => ({ r, asked, logs }));
}
const at = (p, b) => ({ pr: p, blocker: { ...b, sha: p.head } });
const ana = (n, branch) => [n, at(pr(n, { branch }), blocker('approved-not-armed', 'enqueue it'))];

test('run: an approved, unarmed PR the landing-vehicle check refuses is listed, not pinged; an allowed one is pinged; an unreadable check is listed with a WARN', async () => {
  const facts = new Map([
    ana(20, 'devops/t501-a'),                                            // not a landing vehicle
    ana(21, 'train/devops-20261126'),                                    // a train: allowed
    ana(22, 'feat/t502-c'),                                              // the check cannot be read
    ana(24, 'feat/t502-e'),                                              // a feature with one ticket
    [23, at(pr(23, { branch: 'feat/t599-d' }), blocker('merge-conflict'))], // owned by the sender
  ]);
  const verdicts = {
    20: { allow: false, reason: 'not_a_vehicle' }, 21: { allow: true, reason: 'train' },
    22: { allow: false, reason: 'vehicle_read_failed', detail: 'HTTP 502' }, 24: { allow: false, reason: 'feature_too_small' },
  };
  const { r, asked, logs } = await vehicleRun(facts, verdicts);
  assert.deepEqual(asked.sort((a, b) => a - b), [20, 21, 22, 24], 'only approved-not-armed PRs are checked');
  assert.deepEqual(r.messages.map((m) => [m.to, m.keys.length]), [[DEVOPS_LEAD, 1]], 'only the train PR is pinged (to its train owner)');
  assert.match(r.messages[0].body, /#21 /);
  assert.ok(logs.includes(`would be refused by the landing-vehicle check (not_a_vehicle), not pinged: #20 \`approved-not-armed\` on devops/t501-a (owner ${A}).`), logs.join('\n'));
  assert.ok(logs.includes(`would be refused by the landing-vehicle check (feature_too_small), not pinged: #24 \`approved-not-armed\` on feat/t502-e (owner ${B}).`), logs.join('\n'));
  assert.ok(logs.some((l) => /^WARN: could not read the landing-vehicle check for #22 \(vehicle_read_failed: HTTP 502\)/.test(l)), logs.join('\n'));
  assert.ok(logs.some((l) => /^owner is the sender, not pinged: #23 `merge-conflict`/.test(l)), logs.join('\n'));
  assert.deepEqual(r.vehicle.map((x) => [x.pr.number, x.vehicleHold]), [[20, 'not_a_vehicle'], [22, 'vehicle_read_failed'], [24, 'feature_too_small']]);
  assert.ok(!logs.some((l) => /budget|\b20\/day\b/i.test(l)), 'no message says budget (TL p/9#644)');
});

test('run: an incident/* PR is never vehicle-checked (no daemon read in a sweep); it is listed as enqueued by hand, not pinged', async () => {
  const { r, asked, logs } = await vehicleRun(new Map([ana(30, 'incident/t579-fix')]), {});
  assert.deepEqual(asked, [], 'no landing-vehicle call');
  assert.deepEqual(r.messages, []);
  assert.ok(logs.some((l) => l.startsWith('would be refused by the landing-vehicle check (incident (enqueued by hand with enqueue-pr.mjs)), not pinged: #30')), logs.join('\n'));
});

test('run (Quality p/119#108): a refusal reason outside the route reasons and the read failure is not a hold; the PR is pinged, with a WARN naming the reason', async () => {
  for (const reason of ['budget_exempt_invalid', 'some_future_reason']) {
    const { r, logs } = await vehicleRun(new Map([ana(31, 'feat/t502-f')]), { 31: { allow: false, reason } });
    assert.deepEqual(r.messages.map((m) => m.to), [B], `${reason}: pinged as usual`);
    assert.deepEqual(r.vehicle, [], `${reason}: not listed as a hold`);
    assert.ok(logs.some((l) => l.includes(`refused for '${reason}', which is not a vehicle hold`)), logs.join('\n'));
  }
  const thrown = await vehicleRun(new Map([ana(32, 'feat/t502-g')]), { 32: new Error('daemon down') });
  assert.deepEqual(thrown.r.vehicle.map((x) => x.vehicleHold), ['vehicle_read_failed'], 'a thrown check is a read failure: listed, not pinged');
});

test('pin (Lead p/233#201): every landing-vehicle TRAIN_AREAS entry, and docs/weekly, has a train owner here (a new area cannot fall back silently)', async () => {
  const { TRAIN_AREAS } = await import('./landing-vehicle.mjs');
  for (const area of TRAIN_AREAS) {
    assert.match(String(TRAIN_OWNERS[area] ?? ''), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, `train area '${area}' has no owner in TRAIN_OWNERS`);
    assert.equal(trainArea(`train/${area}-20261126`), area, `trainArea reads train/${area}-YYYYMMDD`);
  }
  assert.ok(TRAIN_OWNERS['docs-weekly'], 'docs/weekly has an owner');
  assert.deepEqual(Object.keys(TRAIN_OWNERS).filter((k) => k !== 'docs-weekly').sort(), [...TRAIN_AREAS].sort(), 'no owner for an area landing-vehicle does not accept');
});

// ── TL p/143#39: deliberate holds are not pinged ──

test('t/535: a PR labelled no-auto-enqueue or consult-hold is a deliberate hold: not pinged, not escalated, listed; an unlabelled one still pings', () => {
  assert.deepEqual([...HOLD_LABELS], ['no-auto-enqueue', 'consult-hold']);
  assert.equal(holdLabelOf(pr(1, { labels: ['x', 'consult-hold'] })), 'consult-hold');
  assert.equal(holdLabelOf(pr(1, { labels: ['consult-hold-cleared', 'no-auto-enqueue-ish'] })), null, 'lookalike labels are not holds');
  assert.equal(holdLabelOf(pr(1, {})), null);
  const items = [item(1, A, 'idle', { labels: ['no-auto-enqueue'] }), item(2, A, 'idle', { labels: ['consult-hold'] }), item(3, A, 'idle', { labels: ['stuck-pr-alert-owner'] })];
  const r = planRun(items, { keys: {} }, NOW);
  assert.deepEqual(r.held.map((x) => [x.pr.number, x.hold]), [[1, 'no-auto-enqueue'], [2, 'consult-hold']]);
  assert.equal(r.messages.length, 1);
  assert.deepEqual(r.messages[0].keys, [keyOf(items[2].pr, items[2].blocker)], 'only the unlabelled PR is pinged');
  // escalation: a held PR with an old ledger key is not escalated either
  const old = { keys: { [keyOf(items[0].pr, items[0].blocker)]: { firstPingedAt: new Date(NOW - 10 * 86400e3).toISOString(), to: A } } };
  assert.deepEqual(planRun([items[0]], old, NOW).messages, []);
  // removing the label brings the alert back
  assert.equal(planRun([item(1, A, 'idle', { labels: [] })], { keys: {} }, NOW).messages.length, 1);
});

// ── t/904: a PR already queued or armed is not pinged for a blocker arming resolves ──

test('t/904 queuedStateOf: queue position beats auto-merge; neither -> null', () => {
  assert.equal(queuedStateOf(pr(1, { mergeQueuePosition: 0 })), 'queued (position 0)', 'position 0 is in the queue');
  assert.equal(queuedStateOf(pr(1, { mergeQueuePosition: 7, autoMerge: true })), 'queued (position 7)');
  assert.equal(queuedStateOf(pr(1, { mergeQueuePosition: null, autoMerge: true })), 'armed (auto-merge on)');
  assert.equal(queuedStateOf(pr(1, { mergeQueuePosition: null, autoMerge: false })), null);
  assert.equal(queuedStateOf(pr(1, {})), null);
});

test('t/904 planRun: idle / approved-not-armed on a queued or armed PR is listed, not pinged, not escalated, not recorded', () => {
  assert.deepEqual([...QUEUE_RESOLVED_CLASSES], ['idle', 'approved-not-armed']);
  const items = [
    item(5619, DEVOPS_LEAD, 'idle', { mergeQueuePosition: 1 }),
    item(5670, DEVOPS_LEAD, 'approved-not-armed', { autoMerge: true }),
    item(5, A, 'idle'), // not queued, not armed: still pinged
  ];
  const r = planRun(items, { keys: {} }, NOW);
  assert.deepEqual(r.queued.map((x) => [x.pr.number, x.queued]), [[5619, 'queued (position 1)'], [5670, 'armed (auto-merge on)']]);
  assert.equal(r.messages.length, 1);
  assert.deepEqual(r.messages[0].keys, [keyOf(items[2].pr, items[2].blocker)]);
  // an old ledger key on a now-queued PR is not escalated
  const old = { keys: { [keyOf(items[0].pr, items[0].blocker)]: { firstPingedAt: new Date(NOW - 10 * 86400e3).toISOString(), to: DEVOPS_LEAD } } };
  assert.deepEqual(planRun([items[0]], old, NOW).messages, []);
  // leaving the queue with the same alert brings the ping back
  assert.equal(planRun([item(5619, DEVOPS_LEAD, 'idle', { mergeQueuePosition: null })], { keys: {} }, NOW).messages.length, 1);
});

test('t/904 planRun: required-check-failed and the queue/armed classes still ping on a queued or armed PR', () => {
  const classes = ['required-check-failed', 'armed-but-blocked', 'armed-not-queued', 'queued-stuck', 'merge-conflict'];
  const items = classes.map((c, i) => item(100 + i, A, c, i % 2 ? { autoMerge: true } : { mergeQueuePosition: 3 }));
  const r = planRun(items, { keys: {} }, NOW);
  assert.deepEqual(r.queued, []);
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0].keys.length, classes.length);
});

test('t/904 run: a queued approved-not-armed PR logs "queued/armed, not pinged" and is never vehicle-checked', async () => {
  const d = deps();
  const p = pr(20, { branch: 'dependabot/npm/x', author: 'app/dependabot', mergeQueuePosition: 5 });
  d.d.readAlerts = () => ({ OwnerAlerts: [{ number: 20 }], TLAlerts: [] });
  d.d.readPrFacts = () => new Map([[20, { pr: p, blocker: { ...blocker('approved-not-armed'), sha: p.head } }]]);
  let vehicleReads = 0;
  d.d.checkVehicle = async () => { vehicleReads++; return { allow: true, reason: 'dependabot' }; };
  const r = await run({ repo: 'o/r', send: true }, d.d);
  assert.equal(vehicleReads, 0);
  assert.deepEqual(r.messages, []);
  assert.deepEqual(d.sent, []);
  assert.ok(d.logs.some((l) => l.startsWith('queued/armed, not pinged: #20 `approved-not-armed` is queued (position 5)')), d.logs.join('\n'));
});

// ---- t/1742 (TL p/143#153): a shared train routes by the ticket first, the train owner only as fallback ----
const liveAll = new Set([...known, ...Object.values(TRAIN_OWNERS)]);
const secPr = (over = {}) => pr(6479, { title: 'train/security-20261209a: t/1733 Trivy report steps', branch: 'train/security-20261209a', ...over });
const agent = (id) => ({ id, kind: 'agent' });

test('t/1742: MULTI_OWNER_TRAINS is frozen, holds security, and every entry is a TRAIN_OWNERS key (a single-owner train is not in it)', () => {
  assert.ok(Object.isFrozen(MULTI_OWNER_TRAINS));
  assert.ok(MULTI_OWNER_TRAINS.includes('security'));
  for (const a of MULTI_OWNER_TRAINS) assert.ok(a in TRAIN_OWNERS, a + ' must be a TRAIN_OWNERS key');
  for (const single of ['devops', 'server', 'renderer', 'debate', 'powershell', 'lib']) assert.ok(!MULTI_OWNER_TRAINS.includes(single), single);
  assert.throws(() => { 'use strict'; MULTI_OWNER_TRAINS.push('devops'); });
});

test("t/1742: Docker's security-train PR (#6479 case) goes to the assignee of the ticket its title cites, not the DevOps Lead or Security; the line says why", () => {
  const r = resolveOwner(secPr(), { ticketAssignee: (n) => (n === 1733 ? agent(A) : null), fileOwners: null, known: liveAll });
  assert.deepEqual([r.to, r.fallback], [A, false]);
  assert.match(r.why, /^security is a shared train: the title\/branch cites t\/1733/);
});

test('t/1742: with no title/branch ticket the BODY ticket decides (the Lands-in / ticket line)', () => {
  const p = secPr({ title: 'train/security-20261209a: Trivy', body: 'Lands in: train/security. Fixes t/1732.' });
  const r = resolveOwner(p, { ticketAssignee: (n) => (n === 1732 ? agent(B) : null), fileOwners: null, known: liveAll });
  assert.deepEqual([r.to, r.fallback], [B, false]);
  assert.match(r.why, /security is a shared train: the body cites t\/1732/);
});

test('t/1742: the title ticket beats the body ticket; file majority is NOT used on a shared train', () => {
  const p = secPr({ body: 'context: t/1732' });
  const ta = (n) => (n === 1733 ? agent(A) : n === 1732 ? agent(B) : null);
  assert.equal(resolveOwner(p, { ticketAssignee: ta, fileOwners: [B, B, B], known: liveAll }).to, A);
});

test('t/1742: no ticket resolves -> the TRAIN owner (Security), never the DevOps Lead, with why: no ticket cited / none assigned / not found', () => {
  const none = resolveOwner(secPr({ title: 'train/security-20261209a: weekly', body: '' }), { ticketAssignee: () => null, fileOwners: null, known: liveAll });
  assert.deepEqual([none.to, none.fallback], [TRAIN_OWNERS.security, false]);
  assert.match(none.why, /security train owner \(t\/567\): security is a shared train and no ticket resolves to a live owner \(it cites no ticket\)/);
  const unassigned = resolveOwner(secPr(), { ticketAssignee: () => null, fileOwners: null, known: liveAll });
  assert.equal(unassigned.to, TRAIN_OWNERS.security);
  assert.match(unassigned.why, /none assigned/);
  const missing = resolveOwner(secPr(), { ticketAssignee: () => undefined, fileOwners: null, known: liveAll });
  assert.equal(missing.to, TRAIN_OWNERS.security);
  assert.match(missing.why, /not found in this tracker/);
});

test('t/1742: a ticket assigned to the human, a non-agent, or an assignee who is not live does NOT resolve: the human is never pinged, and the next ticket or the train owner takes it', () => {
  for (const [label, who] of [['human', { id: 'human', kind: 'human' }], ['non-agent', { id: A, kind: 'user' }], ['not live', agent('00000000-0000-0000-0000-00000000dead')]]) {
    const r = resolveOwner(secPr(), { ticketAssignee: () => who, fileOwners: null, known: liveAll });
    assert.equal(r.to, TRAIN_OWNERS.security, label);
    assert.notEqual(r.to, 'human', label);
    assert.match(r.why, /shared train and no ticket resolves/, label);
    if (label === 'human') assert.match(r.why, /assigned to the human \(never pinged\)/, 'the line says why the ticket did not resolve');
  }
  // the title ticket is the human's, the body ticket is an agent's: the agent wins
  const p = secPr({ body: 'Fixes t/1732' });
  const r = resolveOwner(p, { ticketAssignee: (n) => (n === 1733 ? { id: 'human', kind: 'human' } : agent(B)), fileOwners: null, known: liveAll });
  assert.equal(r.to, B);
});

test('t/1742: single-owner trains are unchanged: the train owner still wins over a cited ticket (devops, server, lib)', () => {
  for (const [area, owner] of [['devops', DEVOPS_LEAD], ['server', TRAIN_OWNERS.server], ['lib', TRAIN_OWNERS.lib]]) {
    const r = resolveOwner(pr(7, { title: 'train/' + area + '-20261209a: t/1733', branch: 'train/' + area + '-20261209a' }), { ticketAssignee: () => agent(A), fileOwners: null, known: liveAll });
    assert.equal(r.to, owner, area);
    assert.match(r.why, new RegExp(area + ' train owner \\(t/567\\)$'));
  }
});

test('t/1742: a shared train whose train owner is not live still warns and routes by tickets (the old fallback path is kept)', () => {
  const warns = [];
  const r = resolveOwner(secPr(), { ticketAssignee: (n) => (n === 1733 ? agent(A) : null), fileOwners: null, known, warn: (m) => warns.push(m) });
  assert.equal(r.to, A);
  assert.ok(warns.some((w) => /not a live collaborator/.test(w)));
});

// ---- t/2268 (TL p/9#1951, Lead p/233#1483/#1484): the hold-label nag ----
const H = 3600e3;
const holdItem = (n, over = {}, appliedHoursAgo = 30, label = 'no-auto-enqueue', to = A) => ({
  pr: { number: n, title: `PR ${n}`, body: '', isDraft: false, labels: [label], ...over },
  holds: [{ label, appliedAt: new Date(NOW - appliedHoursAgo * H).toISOString() }],
  owner: { to, why: 'title/branch cites t/1', fallback: false },
});

test('t/2268: the label set is exactly no-auto-enqueue, frozen; consult-hold and joint-gv are never nagged', () => {
  assert.deepEqual([...HOLD_NAG_LABELS], ['no-auto-enqueue']);
  assert.ok(Object.isFrozen(HOLD_NAG_LABELS));
  assert.equal(HOLD_NAG_UNHELD_INTERVAL_MS, 24 * H);
  assert.equal(HOLD_NAG_HELD_INTERVAL_MS, 7 * 24 * H);
  for (const l of ['consult-hold', 'joint-gv']) {
    const r = planHoldNags([holdItem(1, {}, 500, l)], { keys: {} }, NOW);
    assert.deepEqual(r.messages, [], l);
    assert.deepEqual([r.young, r.quiet, r.own], [[], [], []], l);
  }
});

test('t/2268: no Held: line -> first ping at 24 h, not before; then every 24 h, not sooner', () => {
  assert.equal(planHoldNags([holdItem(1, {}, 23.9)], { keys: {} }, NOW).messages.length, 0);
  assert.equal(planHoldNags([holdItem(1, {}, 24)], { keys: {} }, NOW).messages.length, 1);
  const it = holdItem(1, {}, 30);
  const first = planHoldNags([it], { keys: {} }, NOW);
  const ledger = recordSent({ keys: {} }, first.messages, NOW);
  assert.equal(planHoldNags([it], ledger, NOW + 23 * H).messages.length, 0, 'inside the period: quiet');
  assert.equal(planHoldNags([it], ledger, NOW + 24 * H).messages.length, 1, 'a full period later: again');
});

test('t/2268: with a Held: line -> nothing at 24 h, first ping at 7 days, then every 7 days; removing the line returns to daily', () => {
  const held = { body: 'Summary\nHeld: waiting on the TL ruling, t/9\n' };
  assert.equal(planHoldNags([holdItem(1, held, 6 * 24)], { keys: {} }, NOW).messages.length, 0);
  assert.equal(planHoldNags([holdItem(1, held, 7 * 24)], { keys: {} }, NOW).messages.length, 1);
  const it = holdItem(1, held, 8 * 24);
  const ledger = recordSent({ keys: {} }, planHoldNags([it], { keys: {} }, NOW).messages, NOW);
  assert.equal(planHoldNags([it], ledger, NOW + 6 * 24 * H).messages.length, 0);
  assert.equal(planHoldNags([it], ledger, NOW + 7 * 24 * H).messages.length, 1);
  // the description is re-read each run: the same hold, line removed, is daily again
  const noLine = holdItem(1, { body: 'Summary' }, 8 * 24);
  assert.equal(planHoldNags([noLine], ledger, NOW + 24 * H).messages.length, 1);
});

test('t/2268: heldLineOf needs a real, non-empty `Held:` line', () => {
  assert.equal(heldLineOf('x\nHeld: t/9 ruling\n'), 't/9 ruling');
  assert.equal(heldLineOf('  Held : reason'), 'reason');
  for (const b of ['Held:', 'Held:   ', 'not Held: here', 'Holds: x', 'held: lower', '', null, undefined]) assert.equal(heldLineOf(b), null, String(b));
});

test('t/2268: holdAppliedAt is the latest LABELED with no later UNLABELED, per label', () => {
  const ev = (t, label, at) => ({ __typename: t, createdAt: at, label: { name: label } });
  assert.equal(holdAppliedAt([ev('LabeledEvent', 'no-auto-enqueue', 'T1')], 'no-auto-enqueue'), 'T1');
  assert.equal(holdAppliedAt([ev('LabeledEvent', 'no-auto-enqueue', 'T1'), ev('UnlabeledEvent', 'no-auto-enqueue', 'T2'), ev('LabeledEvent', 'no-auto-enqueue', 'T3')], 'no-auto-enqueue'), 'T3');
  assert.equal(holdAppliedAt([ev('LabeledEvent', 'no-auto-enqueue', 'T1'), ev('UnlabeledEvent', 'no-auto-enqueue', 'T2')], 'no-auto-enqueue'), null);
  assert.equal(holdAppliedAt([ev('LabeledEvent', 'other', 'T1')], 'no-auto-enqueue'), null);
  assert.equal(holdAppliedAt([], 'x'), null);
});

test('t/2268: a re-applied label is a new episode: a new key, its own age', () => {
  const a = holdItem(1, {}, 100);
  const ledger = recordSent({ keys: {} }, planHoldNags([a], { keys: {} }, NOW).messages, NOW);
  const b = holdItem(1, {}, 25);   // same PR, label re-applied 25 h ago
  assert.notEqual(holdKeyOf(a.pr, 'no-auto-enqueue', a.holds[0].appliedAt), holdKeyOf(b.pr, 'no-auto-enqueue', b.holds[0].appliedAt));
  assert.equal(planHoldNags([b], ledger, NOW).messages.length, 1);
});

test('t/2268: drafts, an unknown age, and a sender-owned hold send nothing; one message per owner; text names the Held: line', () => {
  assert.equal(planHoldNags([holdItem(1, { isDraft: true })], { keys: {} }, NOW).messages.length, 0);
  const noAge = holdItem(2); noAge.holds[0].appliedAt = null;
  assert.equal(planHoldNags([noAge], { keys: {} }, NOW).messages.length, 0);
  const mine = planHoldNags([holdItem(3, {}, 30, 'no-auto-enqueue', SENDER)], { keys: {} }, NOW);
  assert.deepEqual(mine.messages.map((m) => m.to), [DEVOPS_LEAD], "a hold owned by the sender goes to the DevOps Lead");
  assert.match(mine.messages[0].body, /owner is the DevOps Worker, sent to the Lead/);
  assert.equal(mine.own.length, 1);
  const r = planHoldNags([holdItem(5), holdItem(4), holdItem(6, {}, 30, 'no-auto-enqueue', B)], { keys: {} }, NOW);
  assert.equal(r.messages.length, 2);
  const m = r.messages.find((x) => x.to === A);
  assert.equal(m.kind, 'hold');
  assert.ok(m.body.indexOf('#4 ') < m.body.indexOf('#5 '));
  assert.match(m.body, /Remove the `no-auto-enqueue` label, or add `Held: <reason, ticket>` to the PR description to stop daily reminders/);
  assert.match(m.body, /Nothing is blocked or escalated/);
});

test('t/2268: recordSent keeps a hold key apart from alert keys and counts repeats', () => {
  const it = holdItem(1, {}, 30);
  const m1 = planHoldNags([it], { keys: {} }, NOW).messages;
  const l1 = recordSent({ keys: { '#9@abc': { firstPingedAt: 'x', to: A } } }, m1, NOW);
  assert.deepEqual(l1.keys['#9@abc'], { firstPingedAt: 'x', to: A });
  const k = m1[0].keys[0];
  assert.match(k, /^#1:hold:no-auto-enqueue@/);
  assert.equal(l1.keys[k].count, 1);
  const l2 = recordSent(l1, planHoldNags([it], l1, NOW + 25 * H).messages, NOW + 25 * H);
  assert.equal(l2.keys[k].count, 2);
  assert.equal(l2.keys[k].firstPingedAt, l1.keys[k].firstPingedAt);
});

function holdRun(prs, { send = false, ledger = { keys: {} }, readHolds } = {}) {
  const sent = []; const logs = []; const written = [];
  return run({ repo: 'o/r', send }, {
    log: (s) => logs.push(s),
    readAlerts: () => ({ OwnerAlerts: [], TLAlerts: [] }),
    readPrFacts: () => new Map(),
    readHolds: readHolds ?? (() => ({ prs, truncated: false })),
    knownCollaborators: async () => known,
    fileOwnersFor: async () => null,
    appRun: async (app, command, args) => {
      if (app === 'tickets') return { assignee: { id: A, kind: 'agent' } };
      if (app === 'chat') { sent.push(args); return { ping: 'p/1#1' }; }
      throw new Error(`unexpected ${app} ${command}`);
    },
    ledger, writeLedger: (l) => written.push(l), nowMs: NOW,
  }).then((r) => ({ r, sent, logs, written }));
}
const heldPr = (n, hours) => ({ pr: pr(n, { branch: 'train/devops-20261215r', title: `t/1: PR ${n}`, isDraft: false, labels: ['no-auto-enqueue'] }), holds: [{ label: 'no-auto-enqueue', appliedAt: new Date(NOW - hours * H).toISOString() }] });

test('t/2268 run: dry-run plans the nag and sends/writes nothing; --send sends once and records a hold key', async () => {
  const dry = await holdRun([heldPr(7, 30)]);
  assert.equal(dry.r.messages.length, 1);
  assert.equal(dry.sent.length, 0);
  assert.equal(dry.written.length, 0);
  assert.ok(dry.logs.some((l) => l.startsWith('[dry-run] would send to') && /hold/.test(l)));
  const live = await holdRun([heldPr(7, 30)], { send: true });
  assert.equal(live.sent.length, 1);
  assert.equal(live.sent[0].sender, SENDER);
  assert.ok(Object.keys(live.written[0].keys).every((k) => k.includes(':hold:')));
  // the next run with that ledger is quiet
  const again = await holdRun([heldPr(7, 30)], { send: true, ledger: live.written[0] });
  assert.equal(again.sent.length, 0);
  assert.ok(again.logs.some((l) => /#7 was pinged at/.test(l)), again.logs.join('\n'));
});

test('t/2268 run: a failing hold read is a WARN and does not stop the run', async () => {
  const { r, logs } = await holdRun([], { readHolds: () => { throw new Error('boom'); } });
  assert.deepEqual(r.messages, []);
  assert.ok(logs.some((l) => /^WARN: the hold-nag pass failed \(boom\)/.test(l)));
});

// Lead p/233#1487: run start times jitter by seconds, so the repeat test has slack; a Held: line added after daily pings.
test('t/2268 SLACK: pinged at T, a run at T+23 h 59 m 50 s pings again; T+23 h 20 m is quiet; runs 12 h apart give one ping a day', () => {
  assert.equal(HOLD_NAG_SLACK_MS, 30 * 60 * 1000);
  const applied = new Date(NOW - 30 * H).toISOString();
  const it = { ...holdItem(1, {}, 30), holds: [{ label: 'no-auto-enqueue', appliedAt: applied }] };
  const first = planHoldNags([it], { keys: {} }, NOW);
  const ledger = recordSent({ keys: {} }, first.messages, NOW);
  assert.equal(planHoldNags([it], ledger, NOW + 24 * H - 10e3).messages.length, 1, '23 h 59 m 50 s');
  assert.equal(planHoldNags([it], ledger, NOW + 23 * H + 20 * 60e3).messages.length, 0, '23 h 20 m');
  let l = { keys: {} }; let pings = 0;
  for (let i = 0; i <= 6; i++) {   // 06:05 and 18:05 with seconds of jitter, 3.5 days
    const t = NOW + i * 12 * H + (i % 2 ? 5e3 : 2e3);
    const r = planHoldNags([it], l, t);
    if (r.messages.length) { pings++; l = recordSent(l, r.messages, t); }
  }
  assert.equal(pings, 4, 'NOW, +24 h, +48 h, +72 h: one per day, never 36 h');
});

test('t/2268 SLACK: the 7-day period has the same slack', () => {
  const held = { body: 'Held: t/9' };
  const it = holdItem(1, held, 8 * 24);
  const ledger = recordSent({ keys: {} }, planHoldNags([it], { keys: {} }, NOW).messages, NOW);
  assert.equal(planHoldNags([it], ledger, NOW + 7 * 24 * H - 10e3).messages.length, 1);
  assert.equal(planHoldNags([it], ledger, NOW + 7 * 24 * H - 31 * 60e3).messages.length, 0);
});

test('t/2268 (Lead t/2268#3): a Held: line added after two daily pings makes the next ping lastPingedAt + 7 days; a 7-day hold is pinged at 7 d, not 6 d 23 h', () => {
  const applied = new Date(NOW - 25 * H).toISOString();
  const mk = (body) => ({ ...holdItem(1, { body }, 25), holds: [{ label: 'no-auto-enqueue', appliedAt: applied }] });
  const at = (h) => NOW + h * H;
  let ledger = { keys: {} };
  for (const h of [0, 24]) {
    const r = planHoldNags([mk('')], ledger, at(h));
    assert.equal(r.messages.length, 1, `daily ping at +${h} h`);
    ledger = recordSent(ledger, r.messages, at(h));
  }
  const line = 'Held: waiting on t/9';
  assert.equal(planHoldNags([mk(line)], ledger, at(30)).messages.length, 0);
  assert.equal(planHoldNags([mk(line)], ledger, at(24 + 7 * 24 - 1)).messages.length, 0, 'one hour early');
  assert.equal(planHoldNags([mk(line)], ledger, at(24 + 7 * 24)).messages.length, 1, 'on the day');
  const fresh = (hoursAgo) => ({ ...holdItem(2, { body: line }, hoursAgo) });
  assert.equal(planHoldNags([fresh(7 * 24 - 1)], { keys: {} }, NOW).messages.length, 0, '6 d 23 h');
  assert.equal(planHoldNags([fresh(7 * 24)], { keys: {} }, NOW).messages.length, 1, '7 d');
});
