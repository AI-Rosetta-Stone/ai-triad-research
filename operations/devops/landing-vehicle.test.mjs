// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/656: the landing-vehicle check that replaced the daily PR count in enqueue-pr. Pure core (branch
// classes, ticket tables, every verdict arm, the grandfather window, messages), the gh/ticket shim
// with fakes, and the enqueuePR/runCli wiring (order, refusal before any gh merge, head-moved check,
// one owner ping). Run: node --test operations/devops/landing-vehicle.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTOMATED_RE, CUTOVER_ISO, GRANDFATHER_UNTIL_ISO, REFUSAL_REASONS, ROUTE_REASONS, TRAIN_AREAS,
  MERGE_APPROVAL_APP_ID, checkLandingVehicle, classifyBranch, mergeApprovalSuccessAtHead, ticketTableFacts, vehicleOkLine, vehicleRefusalMessage, vehicleVerdict,
} from './landing-vehicle.mjs';
import { PING_REASONS, pingVehicleRefusal } from './pr-budget-notify.mjs';
import { enqueuePR, runCli } from './enqueue-pr.mjs';
import { GATE_SCRIPTS, REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';
import { classifyEnqueueFailure } from './dependabot-enqueue-sweep.mjs';

const AFTER = '2026-11-26T10:00:00Z'; // after the cutover, inside the grandfather window
const LATER = '2026-11-28T10:00:00Z'; // after the grandfather window
const BEFORE_CUTOVER = '2026-11-25T12:00:00Z';
const pr = (over = {}) => ({ number: 42, title: 't', body: '', createdAt: AFTER, headRefName: 'fix/x', headRefOid: 'head42', state: 'OPEN', author: 'jpsnover', ...over });
const quiet = { log: () => {}, warn: () => {} };
const table = (rows, header = '| Ticket | Owner | Change |') => [header, '|---|---|---|', ...rows].join('\n');

// ── branch classes ───────────────────────────────────────────────────────────────────────────

test('classifyBranch: every area train, the weekly docs train, feature, incident and the base re-pin', () => {
  for (const a of TRAIN_AREAS) assert.equal(classifyBranch(`train/${a}-20261126`).kind, 'train', a);
  // t/1215: config is an area train (ai-models.json); a lookalike is still refused.
  assert.ok(TRAIN_AREAS.includes('config'));
  assert.equal(classifyBranch('train/config-20261205').kind, 'train');
  assert.equal(classifyBranch('train/config-20261205b').kind, 'train');
  assert.notEqual(classifyBranch('train/configs-20261205').kind, 'train');
  assert.notEqual(classifyBranch('train/config-20261205-pm').kind, 'train');
  // TL p/9#1384: lib is an area train (lib/**, owner Shared Lib); a lookalike is still refused.
  assert.ok(TRAIN_AREAS.includes('lib'));
  assert.equal(classifyBranch('train/lib-20261205').kind, 'train');
  assert.equal(classifyBranch('train/lib-20261205b').kind, 'train');
  assert.notEqual(classifyBranch('train/libs-20261205').kind, 'train');
  assert.notEqual(classifyBranch('train/lib-20261205-pm').kind, 'train');
  // TL p/9#1389: refactor is an area train (cross-owner behaviour-preserving refactors, owner RefactorerComplex); a lookalike is still refused.
  assert.ok(TRAIN_AREAS.includes('refactor'));
  assert.equal(classifyBranch('train/refactor-20261205').kind, 'train');
  assert.equal(classifyBranch('train/refactor-20261205b').kind, 'train');
  assert.notEqual(classifyBranch('train/refactors-20261205').kind, 'train');
  assert.notEqual(classifyBranch('train/refactor-20261205-pm').kind, 'train');
  assert.equal(classifyBranch('train/devops-20261125b').kind, 'train');
  assert.equal(classifyBranch('docs/weekly-2026-48').kind, 'train');
  assert.deepEqual(classifyBranch('feat/t656-landing-vehicle'), { kind: 'feature', ticket: 't/656' });
  assert.deepEqual(classifyBranch('incident/t650-gemini-key'), { kind: 'incident', ticket: 't/650' });
  assert.equal(classifyBranch('docker/base-repin-2026-11-25-fdf12637c4b6').kind, 'automated');
  assert.ok(AUTOMATED_RE.test('docker/base-repin-x'));
});

test('classifyBranch: near-misses are not vehicles', () => {
  for (const b of ['train/other-20261126', 'train/devops-2026112', 'train/devops-20261126-x', 'feat/t12', 'feat/tabc-x', 'feat/t12-Upper',
    'incident/x', 'incident/t12', 'docker/base-image', 'docker/other-repin-1', 'fix/t1-x', 'devops/t564-x', 't617/staging', 'dependabot/npm/x', '', null]) {
    assert.equal(classifyBranch(b).kind, 'none', String(b));
  }
});

// ── ticket tables ────────────────────────────────────────────────────────────────────────────

test('ticketTableFacts: distinct tickets from every table row, distinct owners from an Owner/Author column', () => {
  const body = ['Tier: T1', '', table(['| t/1 | DevOps Lead | a |', '| t/2, t/3 | **Security** | b |', '| t/2 | devops lead | c |']), '', 'Prose mentions t/99 outside a table.'].join('\n');
  assert.deepEqual(ticketTableFacts(body), { tickets: ['t/1', 't/2', 't/3'], owners: ['devops lead', 'security'] });
  assert.deepEqual(ticketTableFacts(table(['| `a1` | t/4 | x |'], '| Commit | Ticket | Author |')), { tickets: ['t/4'], owners: ['x'] });
  assert.deepEqual(ticketTableFacts('| not | a table |\nno separator'), { tickets: [], owners: [] });
  assert.deepEqual(ticketTableFacts(''), { tickets: [], owners: [] });
});

test('ticketTableFacts: a table that is only an example, in code or a comment, counts for nothing (t/3321)', () => {
  const real = table(['| t/1 | DevOps | a |']);
  const example = table(['| t/7 | Security | b |', '| t/8 | Quality | c |']);
  for (const hidden of [['```', example, '```'], ['~~~~', example, '~~~~'], ['<!--', example, '-->'], ['', example.replace(/^/gm, '    ')]]) {
    const body = [real, '', 'For example:', '', ...hidden].join('\n');
    assert.deepEqual(ticketTableFacts(body), { tickets: ['t/1'], owners: ['devops'] }, hidden[0] || 'indented');
    const v = vehicleVerdict({ pr: pr({ headRefName: 'feat/t1-x', body }), nowIso: LATER });
    assert.equal(v.reason, 'feature_too_small', hidden[0] || 'indented');
  }
  // A comment on a row's own line, and a code-marked ref inside a visible row, do not hide the row.
  assert.deepEqual(ticketTableFacts(table(['| `t/2` | DevOps | <!-- note --> |'])).tickets, ['t/2']);
});

test('ticketTableFacts: tab indentation and raw HTML blocks (t/3321#7)', () => {
  const real = table(['| t/1 | DevOps | a |']);
  const example = table(['| t/7 | Security | b |', '| t/8 | Quality | c |']);
  const indent = (by) => example.replace(/^/gm, by);
  const facts = (...lines) => ticketTableFacts([real, '', ...lines].join('\n')).tickets;
  // Hidden: one tab is four columns; after a heading or a fence no blank line is needed; inside a list, column 2 + 4.
  for (const [name, lines] of Object.entries({
    tab: [indent('\t')], 'spaces then a tab': [indent('  \t')], 'after a heading': ['## Example', indent('\t')], 'after a fence': ['```', 'x', '```', indent('    ')],
    'code inside a list item': ['- item', '', indent('\t  ')], pre: ['<pre>', '', example, '</pre>'], 'PRE with attributes': ['<PRE lang="md">', example, '</PRE>'], 'pre in a list item': ['- <pre>', '', indent('  '), '  </pre>'],
  })) assert.deepEqual(facts(...lines), ['t/1'], name);
  // Visible: a list item's own content, and what follows a raw block that has closed.
  for (const [name, lines] of Object.entries({
    'table inside a list item': ['- item', '', indent('\t ')], 'after a closed pre': ['<pre>x</pre>', '', example], 'after a multi-line pre': ['<pre>', 'x', '</pre>', '', example], 'pre named in code': ['`<pre>`', '', example],
  })) assert.deepEqual(facts(...lines), ['t/1', 't/7', 't/8'], name);
});

test('ticketTableFacts: the start of the body, and comments around a raw block (t/3321#9)', () => {
  const example = table(['| t/7 | Security | b |', '| t/8 | Quality | c |']);
  for (const by of ['    ', '\t']) assert.deepEqual(ticketTableFacts(example.replace(/^/gm, by)).tickets, [], JSON.stringify(by));
  for (const lines of [['<pre><!--', '</pre>'], ['<pre>', '<!--', '</pre>'], ['<pre><!--</pre>']]) {
    assert.deepEqual(ticketTableFacts([...lines, '', example].join('\n')).tickets, ['t/7', 't/8'], lines.join(' / '));
  }
  // A comment opened after the closing tag does hide what follows.
  for (const lines of [['<pre>x</pre><!--'], ['<pre>', '</pre> <!--']]) assert.deepEqual(ticketTableFacts([...lines, example, '-->'].join('\n')).tickets, [], lines.join(' / '));
});

// Each case: the lines before the table and after it. `hidden`: the marker in between is indented too far to close the fence.
const FENCES = {
  hidden: [[['```', '    ```'], ['```']], [['- item', '', '  ```', '      ```'], ['  ```']], [['- ```', '      ```'], ['  ```']]],
  visible: [[['```', 'x', '   ```', ''], []], [['- item', '', '  ```', 'x', '     ```', ''], []], [['- ```', 'x', '     ```', ''], []]],
};

test('ticketTableFacts: a fence closes only when its marker is at most 3 past its container (t/3321#11)', () => {
  const example = table(['| t/7 | Security | b |']);
  for (const [want, cases] of [[[], FENCES.hidden], [['t/7'], FENCES.visible]]) {
    for (const [before, after] of cases) assert.deepEqual(ticketTableFacts([...before, example, ...after].join('\n')).tickets, want, before.join(' / '));
  }
});

// Examples that GitHub does not render as tables, and lines after which it does (t/3321#13). `T` is where the table goes, `by` its indent.
const EXAMPLES = {
  'fence in a nested list': ['- a', '  - b', '', '      ```', 'T6', '      ```'],
  'fence in a nested list, no blank line': ['- a', '  - b', '      ```', 'T6', '      ```'],
  'fence on a nested marker': ['- a', '  - ```', 'T4', '    ```'],
  'fence on two markers': ['- - ```', 'T4', '    ```'],
  'fence three levels down': ['1. a', '   - b', '     - c', '', '       ~~~', 'T7', '       ~~~'],
  'code in a nested list': ['- a', '  - b', '', 'T8'],
  'raw block in a nested list': ['- a', '  - b', '', '    <pre>', 'T4', '    </pre>'],
  'div block': ['<div>', 'T0', '</div>'],
  'a lone tag': ['', '<custom-tag>', 'T0'],
  'code after a thematic break': ['---', 'T4'],
  'code after an underlined heading': ['Example', '===', 'T4'],
};
const AFTER_BLOCKS = {
  'details, then a blank line': ['<details><summary>x</summary>', '', 'T0', '', '</details>'],
  'a nested item\'s own table': ['- a', '  - b', '', 'T4'],
  'a nested item\'s own table, deeper than the top item + 4': ['- a', '  - b', '', 'T6'],
  'after a nested list ends': ['- a', '  - b', '', 'text', '', 'T0'],
};
const place = (lines, t) => lines.map((l) => (/^T\d$/.test(l) ? t.replace(/^/gm, ' '.repeat(Number(l[1]))) : l)).join('\n');

test('ticketTableFacts: every list level is a container, and HTML blocks are hidden (t/3321#13)', () => {
  const example = table(['| t/7 | Security | b |']);
  for (const [name, lines] of Object.entries(EXAMPLES)) assert.deepEqual(ticketTableFacts(place(lines, example)).tickets, [], name);
  for (const [name, lines] of Object.entries(AFTER_BLOCKS)) assert.deepEqual(ticketTableFacts(place(lines, example)).tickets, ['t/7'], name);
});

// The real enqueue path: enqueuePR with its own vehicle check, a feature branch, and a GitHub that allows only reads.
test('enqueuePR: a feature PR whose extra tickets or owners are only examples is refused and nothing is written; a visible table passes (t/3321)', async () => {
  const one = table(['| t/1 | DevOps | a |']);
  const twoOwners = table(['| t/1 | Security | b |']);
  const threeTickets = table(['| t/1 | DevOps | a |', '| t/2 | DevOps | b |', '| t/3 | DevOps | c |']);
  const run = async (body) => {
    const calls = [];
    const read = ghFor(pr({ headRefName: 'feat/t1-x', body }));
    const gh = (args) => {
      const j = args.join(' ');
      calls.push(j);
      if (j.includes('--json mergeable')) return JSON.stringify({ mergeable: 'MERGEABLE' });
      if (j.includes('headRefOid,body,isDraft')) return JSON.stringify({ headRefOid: 'head42', body, isDraft: false, labels: [] });
      if (j.includes('{changed_files}')) throw new Error('gh: HTTP 502'); // the first read after the vehicle check
      return read(args);
    };
    const err = await enqueuePR('o/r', 42, { sleepMs: 0, gh, currency: CURRENT, now: () => NOW }).then(() => null, (e) => e);
    assert.deepEqual(calls.filter((c) => /(?:^pr (?:merge|comment|edit))|(?:mutation)|(?:-X (?:POST|PATCH|DELETE|PUT))/.test(c)), [], 'nothing written');
    return String(err?.reason ?? err?.message);
  };
  for (const hidden of [twoOwners, threeTickets]) {
    for (const lines of [['```', hidden, '```'], ['<!--', hidden, '-->'], ['', hidden.replace(/^/gm, '\t')], ['<pre>', hidden, '</pre>']]) {
      assert.equal(await run([one, '', ...lines].join('\n')), 'feature_too_small', lines.join(' / '));
    }
  }
  assert.match(await run(threeTickets), /files_unreadable/, 'a visible table is past the vehicle check');
  // t/3321#9: an indented example at the very start of the body; a visible table after a raw block that holds a `<!--`.
  for (const hidden of [twoOwners, threeTickets]) {
    for (const by of ['    ', '\t']) assert.equal(await run([hidden.replace(/^/gm, by), '', one].join('\n')), 'feature_too_small', `start of body ${JSON.stringify(by)}`);
  }
  assert.match(await run(['<pre><!--', '</pre>', '', threeTickets].join('\n')), /files_unreadable/, 'the table after the raw block counts');
  // t/3321#13: nested containers and HTML blocks.
  for (const hidden of [twoOwners, threeTickets]) {
    for (const [name, lines] of Object.entries(EXAMPLES)) assert.equal(await run([one, '', 'For example:', '', place(lines, hidden)].join('\n')), 'feature_too_small', name);
  }
  // t/3321#11: a marker indented too far is fenced content, so the table after it is still an example.
  for (const hidden of [twoOwners, threeTickets]) {
    for (const [before, after] of FENCES.hidden) assert.equal(await run([one, '', ...before, hidden, ...after].join('\n')), 'feature_too_small', before.join(' / '));
  }
});

// ── verdicts ─────────────────────────────────────────────────────────────────────────────────

test('vehicleVerdict: Dependabot, trains and the automated re-pin are allowed with no further read', () => {
  assert.equal(vehicleVerdict({ pr: pr({ author: 'app/dependabot', headRefName: 'dependabot/npm/x' }), nowIso: LATER }).reason, 'dependabot');
  assert.equal(vehicleVerdict({ pr: pr({ headRefName: 'train/server-20261126' }), nowIso: LATER }).reason, 'train');
  assert.equal(vehicleVerdict({ pr: pr({ headRefName: 'docs/weekly-2026-48' }), nowIso: LATER }).reason, 'train');
  assert.equal(vehicleVerdict({ pr: pr({ headRefName: 'docker/base-repin-2026-11-25-ab' }), nowIso: LATER }).reason, 'automated');
});

test('vehicleVerdict: a feature PR needs 3+ tickets or 2+ owners in its table; otherwise feature_too_small', () => {
  const f = (rows) => pr({ headRefName: 'feat/t9-x', body: table(rows) });
  assert.equal(vehicleVerdict({ pr: f(['| t/1 | A | x |', '| t/2 | A | y |', '| t/3 | A | z |']), nowIso: LATER }).reason, 'feature');
  assert.equal(vehicleVerdict({ pr: f(['| t/1 | A | x |', '| t/1 | B | y |']), nowIso: LATER }).reason, 'feature');
  const small = vehicleVerdict({ pr: f(['| t/1 | A | x |', '| t/2 | A | y |']), nowIso: LATER });
  assert.equal(small.allow, false); assert.equal(small.reason, 'feature_too_small');
  assert.match(small.detail, /2 ticket\(s\) and 1 owner\(s\)/);
  assert.equal(vehicleVerdict({ pr: pr({ headRefName: 'feat/t9-x' }), nowIso: LATER }).reason, 'feature_too_small');
});

test('vehicleVerdict: an incident PR needs an open INCIDENT ticket, or a valid exemption; an unreadable ticket refuses', () => {
  const p = pr({ headRefName: 'incident/t650-key' });
  assert.equal(vehicleVerdict({ pr: p, nowIso: LATER, ticket: { title: 'INCIDENT (security): x', status: 'Open' } }).reason, 'incident');
  assert.equal(vehicleVerdict({ pr: p, nowIso: LATER, ticket: { title: 'INCIDENT: x', status: 'InProgress' } }).reason, 'incident');
  for (const ticket of [{ title: 'INCIDENT: x', status: 'Done' }, { title: 'A bug', status: 'Open' }, null]) {
    const v = vehicleVerdict({ pr: p, nowIso: LATER, ticket });
    assert.equal(v.allow, false); assert.equal(v.reason, 'incident_not_open', JSON.stringify(ticket));
  }
  const unread = vehicleVerdict({ pr: p, nowIso: LATER, ticket: null, ticketError: 'daemon down' });
  assert.equal(unread.reason, 'vehicle_read_failed'); assert.match(unread.detail, /t\/650.*daemon down/);
  assert.equal(vehicleVerdict({ pr: p, nowIso: LATER, exempt: { valid: true, role: 'Tech Lead', reason: 'r' } }).reason, 'incident_exempt');
});

test('vehicleVerdict: anything else is not_a_vehicle; a PR opened before the cutover is grandfathered until the window ends', () => {
  const v = vehicleVerdict({ pr: pr({ headRefName: 't617/staging-ro' }), nowIso: LATER });
  assert.equal(v.allow, false); assert.equal(v.reason, 'not_a_vehicle'); assert.match(v.detail, /t617\/staging-ro/);
  const old = pr({ headRefName: 't617/staging-ro', createdAt: BEFORE_CUTOVER });
  assert.equal(vehicleVerdict({ pr: old, nowIso: AFTER }).reason, 'grandfathered');
  assert.equal(vehicleVerdict({ pr: old, nowIso: LATER }).reason, 'not_a_vehicle');
  // A single-ticket feature PR opened before the cutover is grandfathered too.
  assert.equal(vehicleVerdict({ pr: { ...old, headRefName: 'feat/t540-staging-boot-guard' }, nowIso: AFTER }).reason, 'grandfathered');
  // A PR opened at or after the cutover is never grandfathered.
  assert.equal(vehicleVerdict({ pr: pr({ headRefName: 'fix/x', createdAt: CUTOVER_ISO }), nowIso: AFTER }).reason, 'not_a_vehicle');
  assert.equal(Date.parse(GRANDFATHER_UNTIL_ISO) - Date.parse(CUTOVER_ISO), 48 * 3600_000);
});

test('messages: the refusal keeps the shape the sweeps classify, names the trains and the close times; grandfather WARNs', () => {
  for (const reason of REFUSAL_REASONS) {
    const m = vehicleRefusalMessage({ repo: 'o/r', prNumber: 42, verdict: { allow: false, reason, detail: 'D', branch: 'fix/x' } });
    assert.match(m, new RegExp(`^enqueue-pr: refusing to arm/enqueue #42 on o/r \\(${reason}\\)\\.`));
    assert.match(m, /Goal:[\s\S]*Problem:[\s\S]*Location:[\s\S]*Next steps:/);
    assert.equal(classifyEnqueueFailure(Object.assign(new Error(m), { reason })).kind, 'policy', reason);
  }
  const m = vehicleRefusalMessage({ repo: 'o/r', prNumber: 42, verdict: { allow: false, reason: 'not_a_vehicle', detail: 'x' } });
  assert.match(m, /train\/devops-YYYYMMDD[\s\S]*06:00Z and 18:00Z/);
  assert.match(vehicleOkLine({ repo: 'o/r', prNumber: 42, verdict: { reason: 'grandfathered', vehicle: { kind: 'none' } } }), /^WARN: .*opened before the .*cutover.*train\/devops-YYYYMMDD/);
});

test('the sweeps skip exactly the route refusals, and the owner ping fires on exactly those', () => {
  assert.deepEqual([...PING_REASONS].sort(), [...ROUTE_REASONS].sort());
  for (const r of ROUTE_REASONS) assert.ok(REFUSAL_REASONS.includes(r));
});

// ── the shim ─────────────────────────────────────────────────────────────────────────────────

const ghFor = (p, reviews = {}) => (args) => {
  if (args[0] === 'api' && args[1] === 'graphql') {
    return JSON.stringify({ data: { repository: { pullRequest: { ...p, author: { login: p.author }, commits: { nodes: [] } } } } });
  }
  const m = /^repos\/o\/r\/pulls\/42\/reviews\/(\d+)$/.exec(args[1] ?? '');
  if (args[0] === 'api' && m) { if (!reviews[m[1]]) throw new Error('HTTP 404'); return JSON.stringify(reviews[m[1]]); }
  throw new Error(`unexpected gh ${args.join(' ')}`);
};
const NOW = Date.parse(LATER);

test('checkLandingVehicle: reads the PR once; trains pass; a read failure refuses (fail closed)', async () => {
  const ok = await checkLandingVehicle('o/r', 42, { gh: ghFor(pr({ headRefName: 'train/devops-20261126' })), now: NOW, ...quiet });
  assert.equal(ok.allow, true); assert.equal(ok.reason, 'train'); assert.equal(ok.pr.headRefOid, 'head42');
  const bad = await checkLandingVehicle('o/r', 42, { gh: () => { throw new Error('HTTP 502'); }, now: NOW, ...quiet });
  assert.equal(bad.allow, false); assert.equal(bad.reason, 'vehicle_read_failed');
});

test('checkLandingVehicle: an incident PR reads its ticket; an unreadable ticket refuses', async () => {
  const g = ghFor(pr({ headRefName: 'incident/t650-key' }));
  const read = [];
  const ok = await checkLandingVehicle('o/r', 42, { gh: g, now: NOW, readTicket: async (id) => { read.push(id); return { title: 'INCIDENT: x', status: 'Open' }; }, ...quiet });
  assert.equal(ok.reason, 'incident'); assert.deepEqual(read, ['t/650']);
  const down = await checkLandingVehicle('o/r', 42, { gh: g, now: NOW, readTicket: async () => { throw new Error('ECONNREFUSED'); }, ...quiet });
  assert.equal(down.allow, false); assert.equal(down.reason, 'vehicle_read_failed');
});

test('checkLandingVehicle: --budget-exempt-review is for incident PRs only; it needs --by and a valid TL/Security review at the head', async () => {
  const review = (over = {}) => ({ user: { login: REVIEWER_APP_REST_LOGIN }, state: 'APPROVED', commit_id: 'head42', body: 'Approved (Tech Lead): budget-exempt: incident t/650', ...over });
  const notIncident = await checkLandingVehicle('o/r', 42, { gh: ghFor(pr({ headRefName: 'train/devops-20261126' }), { 7: review() }), exemptReviewId: 7, by: 'me', now: NOW, ...quiet });
  assert.equal(notIncident.allow, false); assert.equal(notIncident.reason, 'budget_exempt_not_incident');
  const inc = pr({ headRefName: 'incident/t650-key' });
  const noBy = await checkLandingVehicle('o/r', 42, { gh: ghFor(inc, { 7: review() }), exemptReviewId: 7, now: NOW, ...quiet });
  assert.equal(noBy.reason, 'budget_exempt_invalid');
  const stale = await checkLandingVehicle('o/r', 42, { gh: ghFor(inc, { 7: review({ commit_id: 'old' }) }), exemptReviewId: 7, by: 'me', now: NOW, ...quiet });
  assert.equal(stale.reason, 'budget_exempt_invalid');
  const logs = [];
  const good = await checkLandingVehicle('o/r', 42, { gh: ghFor(inc, { 7: review() }), exemptReviewId: 7, by: 'me', now: NOW, readTicket: async () => { throw new Error('must not read'); }, log: (l) => logs.push(l), warn: () => {} });
  assert.equal(good.allow, true); assert.equal(good.reason, 'incident_exempt');
  assert.match(logs[0], /^BUDGET-EXEMPT repo=o\/r pr=42 head=head42 review=7 approver="Tech Lead" by=me/);
});

// ── enqueuePR wiring ─────────────────────────────────────────────────────────────────────────

const CURRENT = () => ({ ok: true, reason: 'current', mainSha: 'f'.repeat(40), paths: ['operations/devops/enqueue-pr.mjs'] });

test('enqueuePR: the vehicle check runs after the currency check and before any other read except the t/2086 mergeable read; a refusal throws before any other gh call', async () => {
  const order = [];
  const g = (args) => { order.push(`gh ${args.slice(0, 2).join(' ')}`); throw new Error('no gh call may happen'); };
  const refuse = async (repo, n, opts) => { order.push('vehicle'); assert.equal(opts.gh, g); return { allow: false, reason: 'not_a_vehicle', detail: 'head branch "fix/x" is not a landing vehicle', pr: { number: n } }; };
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh: g, currency: () => { order.push('currency'); return CURRENT(); }, vehicle: refuse }), (err) => {
    assert.equal(err.name, 'ActionableError'); assert.equal(err.reason, 'not_a_vehicle'); assert.equal(err.vehicle.pr.number, 42);
    assert.match(err.message, /refusing to arm\/enqueue #42 on o\/r \(not_a_vehicle\)[\s\S]*Next steps:/);
    return true;
  });
  // t/2086: the one gh call before the vehicle is the mergeable read (its failure only WARNs: the later checks decide).
  assert.deepEqual(order, ['currency', 'gh pr view', 'vehicle']);
});

test('enqueuePR: a stale copy is refused before the vehicle check runs', async () => {
  let calls = 0;
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh: () => { throw new Error('x'); }, currency: () => ({ ok: false, reason: 'differs', mainSha: 'f'.repeat(40), detail: 'x' }), vehicle: async () => { calls++; return { allow: true }; } }));
  assert.equal(calls, 0);
});

test('enqueuePR: an allowed vehicle passes on to the PR read; a throwing or empty check refuses; a moved head refuses', async () => {
  const order = [];
  const g = (args) => {
    const j = args.join(' ');
    if (j.includes('--json mergeable')) { order.push('mergeable'); return JSON.stringify({ mergeable: 'MERGEABLE' }); }
    if (j.includes('headRefOid,body,isDraft')) { order.push('pr-view'); return JSON.stringify({ headRefOid: 'newhead00', body: 'Tier: T0', isDraft: false, labels: [] }); }
    if (j.includes('{changed_files}')) { order.push('gate-files'); throw new Error('gh: HTTP 502'); }
    order.push(`unexpected ${j}`);
    throw new Error('unexpected');
  };
  const ok = async () => { order.push('vehicle'); return { allow: true, reason: 'train', vehicle: { kind: 'train' }, pr: { number: 42, headRefOid: 'newhead00' } }; };
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh: g, currency: CURRENT, vehicle: ok }), /files_unreadable/);
  assert.deepEqual(order, ['mergeable', 'vehicle', 'pr-view', 'gate-files']);
  for (const vehicle of [async () => { throw new Error('boom'); }, async () => undefined]) {
    await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh: g, currency: CURRENT, vehicle }), (err) => err.reason === 'vehicle_read_failed');
  }
  const moved = async () => ({ allow: true, reason: 'train', pr: { number: 42, headRefOid: 'oldhead00' } });
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, gh: g, currency: CURRENT, vehicle: moved }),
    (err) => err.reason === 'vehicle_read_failed' && /head moved between the vehicle check/.test(err.message));
});

test('GATE_SCRIPTS lists the vehicle check and the modules it imports', () => {
  for (const p of ['landing-vehicle.mjs', 'pr-budget.mjs', 'pr-budget-notify.mjs', 'my-prs.mjs']) assert.ok(GATE_SCRIPTS.includes(`operations/devops/${p}`), p);
});

// ── CLI refusal ping ─────────────────────────────────────────────────────────────────────────

const routeErr = (reason = 'not_a_vehicle') => Object.assign(new Error(`enqueue-pr: refusing (${reason})`), { reason, vehicle: { reason, pr: { number: 42, title: 't', body: '', headRefName: 'fix/x' } } });

test('runCli: a wrong-vehicle refusal pings once, with the --by sender, and exits 1; another error does not ping', async () => {
  const pings = [];
  const code = await runCli('o/r', 42, { by: 'devops-worker' }, { audit: () => {}, enqueue: async () => { throw routeErr(); }, ping: async (a) => { pings.push(a); return { sent: true }; }, log: () => {}, error: () => {} });
  assert.equal(code, 1); assert.equal(pings.length, 1);
  assert.equal(pings[0].by, 'devops-worker'); assert.equal(pings[0].pr.number, 42); assert.equal(pings[0].reason, 'not_a_vehicle');
  const none = [];
  assert.equal(await runCli('o/r', 42, {}, { audit: () => {}, enqueue: async () => { throw new Error('other'); }, ping: async (a) => none.push(a), log: () => {}, error: () => {} }), 1);
  assert.equal(none.length, 0);
  assert.equal(await runCli('o/r', 42, {}, { audit: () => {}, enqueue: async () => ({ ok: true }), ping: async (a) => none.push(a), log: () => {}, error: () => {} }), 0);
});

test('pingVehicleRefusal: ONE chat to the resolved owner, naming the train route; other reasons, no sender or no owner send nothing', async () => {
  const sent = [];
  const appRun = async (app, cmd, args) => { sent.push({ app, cmd, args }); return { ok: true }; };
  const r = await pingVehicleRefusal({ repo: 'o/r', pr: routeErr().vehicle.pr, reason: 'feature_too_small', message: 'M', by: 'sender-id' },
    { appRun, resolveOwner: async () => ({ id: 'owner-id', why: 'title/branch cites t/9' }), ...quiet });
  assert.deepEqual(r, { sent: true, to: 'owner-id' });
  assert.equal(sent.length, 1); assert.match(sent[0].args.body, /Landing vehicle[\s\S]*#42[\s\S]*M[\s\S]*area train/);
  const p = routeErr().vehicle.pr;
  assert.equal((await pingVehicleRefusal({ repo: 'o/r', pr: p, reason: 'vehicle_read_failed', message: 'M', by: 's' }, { appRun: async () => { throw new Error('no'); }, ...quiet })).skipped, 'not_a_vehicle_refusal');
  const warns = [];
  assert.equal((await pingVehicleRefusal({ repo: 'o/r', pr: p, reason: 'not_a_vehicle', message: 'M', by: null }, { appRun: async () => { throw new Error('no'); }, log: () => {}, warn: (m) => warns.push(m) })).skipped, 'no_sender');
  assert.match(warns[0], /^WARN:/);
});

// ── t/1086: one landing per area train per close (warn only) ─────────────────────────────────────────────────────────────────
import { closeWindow, hasChildStillToPush, parallelTrainReason, secondOpenTrainVerdict, trainArea, trainWindowCheck, urgencyReason, zonedToUtcMs } from './landing-vehicle.mjs';

test('t/1086 closeWindow: the 01:00 and 13:00 US Eastern closes, zone-aware (winter 06:00Z/18:00Z, summer 05:00Z/17:00Z)', () => {
  const w = closeWindow(Date.parse('2026-12-04T10:00:00Z')); // 05:00 EST
  assert.equal(w.startIso, '2026-12-04T06:00:00.000Z'); assert.equal(w.endIso, '2026-12-04T18:00:00.000Z');
  const night = closeWindow(Date.parse('2026-12-04T03:00:00Z')); // 22:00 EST the evening before: the 13:00 EST window
  assert.equal(night.startIso, '2026-12-03T18:00:00.000Z'); assert.equal(night.endIso, '2026-12-04T06:00:00.000Z');
  const summer = closeWindow(Date.parse('2026-07-10T10:00:00Z')); // 06:00 EDT
  assert.equal(summer.startIso, '2026-07-10T05:00:00.000Z', 'EDT: 01:00 local is 05:00Z, not 06:00Z');
  assert.equal(summer.endIso, '2026-07-10T17:00:00.000Z');
  assert.equal(closeWindow(Date.parse('2026-12-04T06:00:00Z')).startIso, '2026-12-04T06:00:00.000Z', 'the close instant starts the new window');
  assert.equal(closeWindow(Date.parse('2026-12-04T05:59:59Z')).endIso, '2026-12-04T06:00:00.000Z');
  // The spring-forward day (2026-03-08, 02:00 -> 03:00): 13:00 local is EDT, 01:00 local is still EST.
  assert.equal(new Date(zonedToUtcMs(2026, 3, 8, 1)).toISOString(), '2026-03-08T06:00:00.000Z');
  assert.equal(new Date(zonedToUtcMs(2026, 3, 8, 13)).toISOString(), '2026-03-08T17:00:00.000Z');
  assert.match(w.label, /12\/04 01:00 EST to 12\/04 13:00 EST/);
});

test('t/1086 trainArea: only an area train has an area', () => {
  assert.equal(trainArea('train/devops-20261204b'), 'devops');
  assert.equal(trainArea('train/security-20261204'), 'security');
  assert.equal(trainArea('docs/weekly-2026-49'), null);
  assert.equal(trainArea('feat/t1-x'), null);
});

test('t/2566 parallelTrainReason: only a non-empty line-start declaration is an exception', () => {
  assert.equal(parallelTrainReason('parallel-train: release-blocking deployment'), 'release-blocking deployment');
  assert.equal(parallelTrainReason('Parallel-Train: reason'), 'reason');
  assert.equal(parallelTrainReason('parallel-train:'), null);
  assert.equal(parallelTrainReason('parallel-train:   \n'), null);
  assert.equal(parallelTrainReason('The parallel-train: reason is in prose'), null);
});

test('t/2566 hasChildStillToPush requires an explicit child line and a ticket reference', () => {
  assert.equal(hasChildStillToPush('Children still to push: t/2634'), true);
  assert.equal(hasChildStillToPush('- Child still to push: t/2634, t/2635'), true);
  assert.equal(hasChildStillToPush('Children still to push: none'), false);
  assert.equal(hasChildStillToPush('A child is still to push: t/2634'), false);
  assert.equal(hasChildStillToPush('The phrase Children still to push: t/2634 is prose'), false);
});

test('t/2566 secondOpenTrainVerdict excludes the current PR and drafts, detects same-area trains, and accepts only the exception', () => {
  const base = { branch: 'train/devops-20261204b', prNumber: 42, isDraft: false, body: '', openPullRequests: [
    { number: 42, isDraft: false, headRefName: 'train/devops-20261204b' },
    { number: 41, isDraft: true, headRefName: 'train/devops-20261204' },
    { number: 44, isDraft: false, headRefName: 'train/renderer-20261204' },
  ] };
  assert.equal(secondOpenTrainVerdict(base).reason, 'single_open_train');
  const duplicate = { ...base, openPullRequests: [...base.openPullRequests, { number: 50, isDraft: false, headRefName: 'train/devops-20261204' }] };
  const refused = secondOpenTrainVerdict(duplicate);
  assert.equal(refused.allow, false);
  assert.equal(refused.reason, 'second_open_train');
  assert.equal(refused.conflicts[0].number, 50);
  assert.equal(secondOpenTrainVerdict({ ...duplicate, body: 'parallel-train: emergency' }).reason, 'parallel_train_exception');
  assert.equal(secondOpenTrainVerdict({ ...duplicate, isDraft: true, openPullRequests: undefined }).allow, true);
  assert.equal(secondOpenTrainVerdict({ ...duplicate, openPullRequests: undefined }).reason, 'open_train_list_unreadable');
});
const T0 = Date.parse('2026-12-04T10:00:00Z'); // inside the 01:00-13:00 EST window of 12-04
const merged = (number, branch, at) => ({ number, headRefName: branch, mergedAt: at });
const W = closeWindow(T0);
const warnFor = (over = {}) => trainWindowCheck({ repo: 'o/r', prNumber: 42, branch: 'train/devops-20261204b', body: '', merged: [], window: W, ...over });

test('t/1842 trainWindowCheck: a second same-area train in the window is REFUSED without an urgency line, naming both PRs and the window', () => {
  const v = warnFor({ merged: [merged(5852, 'train/devops-20261204', '2026-12-04T07:00:00Z')] });
  assert.equal(v.refuse, true); const text = v.text;
  assert.match(text, /^#42 on o\/r \(train\/devops-20261204b\) is another devops train landing in the same close window/);
  assert.ok(text.includes('#5852 (train/devops-20261204, merged 2026-12-04T07:00:00Z)'), 'names the earlier PR');
  assert.ok(text.includes('#42') && text.includes(W.startIso) && text.includes(W.endIso), 'names this PR and the window');
  assert.match(text, /Urgency: <reason>/);
});

test('t/1842 urgencyReason: a line that cites t/N or p/N#M counts; a bare or ticketless reason, or the word in prose, does not', () => {
  assert.equal(urgencyReason('Tier: T1\nUrgency: open INCIDENT t/1700, the gate is down'), 'open INCIDENT t/1700, the gate is down');
  assert.equal(urgencyReason('urgency: TL go p/9#1560'), 'TL go p/9#1560');
  assert.equal(urgencyReason('Urgency: it is important'), null, 'no ticket or go reference');
  assert.equal(urgencyReason('Urgency:'), null);
  assert.equal(urgencyReason('This has no Urgency: t/5 at line start? x\nUrgency in prose t/5'), null, 'must start the line');
  assert.equal(urgencyReason(null), null);
});

test('t/1842 trainWindowCheck: an urgency line allows the second train and the notice names the reason', () => {
  const v = warnFor({ body: 'Urgency: run-blocking t/1700', merged: [merged(5852, 'train/devops-20261204', '2026-12-04T07:00:00Z')] });
  assert.equal(v.refuse, false); assert.equal(v.urgency, 'run-blocking t/1700');
  assert.match(v.text, /^WARN: enqueue-pr: #42 .*Allowed on the body's urgency reason: run-blocking t\/1700/);
});

test('t/1086 trainWindowCheck: a different area, the previous window, the PR itself, the weekly docs train do not warn', () => {
  assert.equal(warnFor({ merged: [merged(5800, 'train/renderer-20261204', '2026-12-04T07:00:00Z')] }), null, 'a different area');
  assert.equal(warnFor({ merged: [merged(5800, 'train/devops-20261203', '2026-12-03T17:59:00Z')] }), null, 'merged in the previous window');
  assert.equal(warnFor({ merged: [merged(42, 'train/devops-20261204b', '2026-12-04T07:00:00Z')] }), null, 'the PR itself');
  assert.equal(warnFor({ branch: 'docs/weekly-2026-49', merged: [merged(5800, 'train/devops-20261204', '2026-12-04T07:00:00Z')] }), null, 'not an area train');
  assert.equal(warnFor({ merged: [merged(5800, 'train/devops-20261204', '2026-12-04T18:30:00Z')] }), null, 'merged after this window closes');
});

test('t/1086 trainWindowCheck: a security train with a Security-fix: line and an exempt release do not warn; a security train without it does', () => {
  const sec = (over) => warnFor({ branch: 'train/security-20261204b', merged: [merged(5700, 'train/security-20261204', '2026-12-04T07:00:00Z')], ...over });
  assert.equal(sec({ body: 'Tier: T1\nSecurity-fix: CVE-2026-1234 cross-spawn' }), null);
  assert.ok(sec({ body: 'no marker' }));
  assert.equal(warnFor({ exempt: true, merged: [merged(5852, 'train/devops-20261204', '2026-12-04T07:00:00Z')] }), null, 'an exempt release');
});

const ghWithMerged = (p, list) => {
  const base = ghFor(p);
  return (args) => (args[0] === 'pr' && args[1] === 'list' ? JSON.stringify(list) : base(args));
};

test('t/1842 checkLandingVehicle: refuses the second train without an urgency line, allows it with one (logged); a read failure only warns', async () => {
  const lines = [];
  const warn = (m) => lines.push(m);
  const p = pr({ headRefName: 'train/devops-20261204b', createdAt: AFTER });
  const second = await checkLandingVehicle('o/r', 42, { gh: ghWithMerged(p, [merged(5852, 'train/devops-20261204', '2026-12-04T07:00:00Z')]), now: T0, log: () => {}, warn });
  assert.equal(second.allow, false); assert.equal(second.reason, 'second_train_in_window');
  assert.match(vehicleRefusalMessage({ repo: 'o/r', prNumber: 42, verdict: second }), /second_train_in_window[\s\S]*Urgency: <reason>[\s\S]*Next steps: edit the PR body/);
  const urgent = await checkLandingVehicle('o/r', 42, { gh: ghWithMerged(pr({ headRefName: 'train/devops-20261204b', createdAt: AFTER, body: 'Tier: T1\nUrgency: TL go p/9#1560' }), [merged(5852, 'train/devops-20261204', '2026-12-04T07:00:00Z')]), now: T0, log: () => {}, warn });
  assert.equal(urgent.allow, true); assert.equal(urgent.reason, 'train');
  assert.equal(lines.filter((l) => /another devops train landing.*TL go p\/9#1560/.test(l)).length, 1, 'one logged notice');
  lines.length = 0;
  const first = await checkLandingVehicle('o/r', 42, { gh: ghWithMerged(p, []), now: T0, log: () => {}, warn });
  assert.equal(first.allow, true); assert.deepEqual(lines, [], 'the first train in a window is silent');
  const unreadable = await checkLandingVehicle('o/r', 42, { gh: (args) => { if (args[0] === 'pr') throw new Error('HTTP 502'); return ghFor(p)(args); }, now: T0, log: () => {}, warn });
  assert.equal(unreadable.allow, true, 'a read failure never refuses');
  assert.ok(lines.some((l) => /could not read the merged train PRs.*not checked, nothing refused/.test(l)));
  // Not a train: no window read at all.
  lines.length = 0;
  let listed = false;
  await checkLandingVehicle('o/r', 42, { gh: (args) => { if (args[0] === 'pr') listed = true; return ghFor(pr({ headRefName: 'feat/t1-x', body: table(['| t/1 | a | x |', '| t/2 | b | y |', '| t/3 | c | z |']) }))(args); }, now: T0, log: () => {}, warn });
  assert.equal(listed, false);
});

test('t/1842: second_train_in_window is a ROUTE reason, so the T0 sweep skips it, the stuck-PR ping holds it and the owner is pinged (not a failed run)', async () => {
  const { ROUTE_REASONS, REFUSAL_REASONS } = await import('./landing-vehicle.mjs');
  assert.ok(ROUTE_REASONS.includes('second_train_in_window'));
  assert.ok(REFUSAL_REASONS.includes('second_train_in_window'));
  assert.ok(PING_REASONS.includes('second_train_in_window'));
});

test('t/1842 urgencyReason: a bare p/9 (no #M) and a non-word-bounded pat/5 or doc/5 are not citations (Quality p/119#269)', () => {
  assert.equal(urgencyReason('Urgency: see p/9'), null);
  assert.equal(urgencyReason('Urgency: pat/5 x'), null);
  assert.equal(urgencyReason('Urgency: doc/5 x'), null);
  assert.equal(urgencyReason('Urgency: see t/5.'), 'see t/5.');
});

test('t/1862 pingVehicleRefusal: when the resolved owner is the enqueuer nothing is sent and nothing warns; a different owner is still pinged once', async () => {
  const p = routeErr().vehicle.pr;
  const sent = []; const warns = []; const logs = [];
  const appRun = async (app, cmd, args) => { sent.push({ app, cmd, args }); return { ok: true }; };
  const self = await pingVehicleRefusal({ repo: 'o/r', pr: p, reason: 'feature_too_small', message: 'M', by: 'lead-id' },
    { appRun, resolveOwner: async () => ({ id: 'lead-id', why: 'title/branch cites t/9' }), log: (m) => logs.push(m), warn: (m) => warns.push(m) });
  assert.deepEqual(self, { sent: false, skipped: 'owner_is_sender' });
  assert.equal(sent.length, 0, 'no chat call is made to yourself');
  assert.equal(warns.length, 0, 'it is not an error, so no WARN');
  assert.match(logs.join('\n'), /the owner of #42 is the enqueuer .*no ping \(the refusal stands\)/);
  const other = await pingVehicleRefusal({ repo: 'o/r', pr: p, reason: 'feature_too_small', message: 'M', by: 'lead-id' },
    { appRun, resolveOwner: async () => ({ id: 'owner-id', why: 'x' }), log: () => {}, warn: (m) => warns.push(m) });
  assert.deepEqual(other, { sent: true, to: 'owner-id' });
  assert.equal(sent.length, 1);
  // the sender is compared trimmed, as the send uses it: ' lead-id ' is still the owner 'lead-id'
  const padded = await pingVehicleRefusal({ repo: 'o/r', pr: p, reason: 'feature_too_small', message: 'M', by: '  lead-id  ' },
    { appRun, resolveOwner: async () => ({ id: 'lead-id', why: 'x' }), log: () => {}, warn: (m) => warns.push(m) });
  assert.equal(padded.skipped, 'owner_is_sender');
  assert.equal(sent.length, 1);
});

test('t/1917 research area: train/research-YYYYMMDD[x] is a train, research/** paths suggest it, and the owner map has an entry (Comp-Linguist)', async () => {
  const { TRAIN_AREAS, suggestTrainArea, trainArea } = await import('./landing-vehicle.mjs');
  const { TRAIN_OWNERS } = await import('./stuck-pr-ping.mjs');
  assert.ok(TRAIN_AREAS.includes('research'));
  assert.equal(classifyBranch('train/research-20261211').kind, 'train');
  assert.equal(classifyBranch('train/research-20261211b').kind, 'train');
  assert.equal(trainArea('train/research-20261211'), 'research');
  assert.notEqual(classifyBranch('train/researchers-20261211').kind, 'train');
  assert.equal(suggestTrainArea(['research/comp-linguist/scripts/reconcile.py', 'research/comp-linguist/analyses/x.md'])?.area, 'research');
  assert.equal(suggestTrainArea(['operations/devops/a.mjs', 'research/x.md', 'research/y.md'])?.area, 'research', 'the area with most files wins');
  assert.equal(suggestTrainArea(['docs/x.md']), null);
  assert.equal(TRAIN_OWNERS.research, '498c2ebf-98d4-4c1e-b4dd-25416cc415d5');
  for (const a of TRAIN_AREAS) assert.ok(TRAIN_OWNERS[a], `every train area has an owner: ${a}`);
});

// ---- t/2057 (TL p/9#1692): a train whose merge-approval check run is SUCCESS at its exact head may enqueue at any time ----
const H40 = 'c'.repeat(40); const H2_40 = 'd'.repeat(40);
const run = (over = {}) => ({ id: 100, name: 'merge-approval', status: 'completed', conclusion: 'success', head_sha: H40, app: { id: MERGE_APPROVAL_APP_ID }, ...over });
const EARLIER = [merged(5852, 'train/devops-20261204', '2026-12-04T07:00:00Z')];
const ghApproval = (p, runs, list = EARLIER) => (args) => {
  if (args[0] === 'api' && /\/check-runs\?/.test(args[1])) { if (runs instanceof Error) throw runs; return JSON.stringify(runs); }
  return ghWithMerged(p, list)(args);
};
const secondTrain = (over = {}) => pr({ headRefName: 'train/devops-20261204b', headRefOid: H40, createdAt: AFTER, ...over });

test('t/2057 mergeApprovalSuccessAtHead: only a COMPLETED success of the exact name, from the merge-approval App, on exactly this head counts', () => {
  assert.equal(mergeApprovalSuccessAtHead([run()], H40), true);
  for (const [name, runs] of [
    ['missing', []], ['not a list', null], ['pending', [run({ status: 'in_progress', conclusion: null })]], ['status not completed even with a success conclusion', [run({ status: 'in_progress', conclusion: 'success' })]], ['queued', [run({ status: 'queued', conclusion: null })]],
    ['failure', [run({ conclusion: 'failure' })]], ['neutral', [run({ conclusion: 'neutral' })]], ['cancelled', [run({ conclusion: 'cancelled' })]], ['skipped', [run({ conclusion: 'skipped' })]],
    ['another head', [run({ head_sha: H2_40 })]], ['another name', [run({ name: 'merge-approval-x' })]], ['name case', [run({ name: 'Merge-Approval' })]],
    ['another poster (GITHUB_TOKEN app 15368)', [run({ app: { id: 15368 } })]], ['no app', [run({ app: undefined })]],
    ['success older than a newer failure', [run({ id: 1 }), run({ id: 2, conclusion: 'failure' })]],
    ['success older than a newer pending', [run({ id: 1 }), run({ id: 2, status: 'in_progress', conclusion: null })]],
  ]) assert.equal(mergeApprovalSuccessAtHead(runs, H40), false, name);
  assert.equal(mergeApprovalSuccessAtHead([run({ id: 1, conclusion: 'failure' }), run({ id: 2 })], H40), true, 'a newer success outranks an older failure (a re-run)');
  for (const head of [undefined, null, '', 'abc', 'C'.repeat(40), 'c'.repeat(39), 'c'.repeat(41)]) assert.equal(mergeApprovalSuccessAtHead([run({ head_sha: head })], head), false, `head ${head}`);
});

test('t/2057 trainWindowCheck: approved lifts the refusal and the text is a WARN naming the earlier trains; not approved (or approved not exactly true) still refuses', () => {
  const at = (over) => warnFor({ merged: EARLIER, ...over });
  const ok = at({ approved: true });
  assert.equal(ok.refuse, false); assert.equal(ok.approved, true);
  assert.match(ok.text, /^WARN: enqueue-pr: #42 .*#5852 \(train\/devops-20261204, merged 2026-12-04T07:00:00Z\).*Allowed: its merge-approval check run is success at the head \(all required approvals, t\/2057\)/);
  assert.equal(at({ approved: true, body: 'Urgency: TL go p/9#1692' }).urgency, 'TL go p/9#1692');
  assert.match(at({ approved: true, body: 'Urgency: TL go p/9#1692' }).text, /Urgency line also present: TL go p\/9#1692/);
  for (const a of [false, undefined, null, 'true', 1]) assert.equal(at({ approved: a }).refuse, true, String(a));
  assert.equal(at({ body: 'Urgency: TL go p/9#1560' }).refuse, false, 'the Urgency line still works as before');
});

test('t/2057 checkLandingVehicle: a second train with merge-approval success at its head is ALLOWED with a WARN; the one-landing rule still refuses it when the check is missing, pending, failed, for another sha, from another poster, or unreadable', async () => {
  const lines = []; const warn = (m) => lines.push(m);
  const p = secondTrain();
  const allowed = await checkLandingVehicle('o/r', 42, { gh: ghApproval(p, [run()]), now: T0, log: () => {}, warn });
  assert.equal(allowed.allow, true); assert.equal(allowed.reason, 'train');
  assert.equal(lines.filter((l) => /^WARN: enqueue-pr: #42 .*another devops train landing.*Allowed: its merge-approval check run is success/.test(l)).length, 1);
  assert.equal(allowed.calls, 3, 'the vehicle read, the merged-trains list, and the one check-runs read');
  const cases = [
    ['missing', []], ['pending', [run({ status: 'in_progress', conclusion: null })]], ['failure', [run({ conclusion: 'failure' })]], ['neutral', [run({ conclusion: 'neutral' })]],
    ['success for ANOTHER head', [run({ head_sha: H2_40 })]], ['another poster', [run({ app: { id: 1 } })]], ['API error', new Error('HTTP 502')], ['junk answer', { not: 'a list' }],
  ];
  for (const [name, runs] of cases) {
    lines.length = 0;
    const v = await checkLandingVehicle('o/r', 42, { gh: ghApproval(p, runs), now: T0, log: () => {}, warn });
    assert.equal(v.allow, false, name); assert.equal(v.reason, 'second_train_in_window', name);
    assert.match(v.detail, /\(Not lifted by approval: its merge-approval check run (is not a success at this head|could not be read)/, name);
  }
});

test('t/2057 checkLandingVehicle: the check-runs read happens ONLY for a train that would be refused (a first train, an Urgency train and a feature PR never ask), and it asks for the exact head and name', async () => {
  const asked = [];
  const spy = (p, list) => (args) => { if (args[0] === 'api' && /\/check-runs\?/.test(args[1])) { asked.push(args[1]); return JSON.stringify([run()]); } return ghWithMerged(p, list)(args); };
  await checkLandingVehicle('o/r', 42, { gh: spy(secondTrain(), []), now: T0, ...quiet });                                   // first train in the window
  await checkLandingVehicle('o/r', 42, { gh: spy(secondTrain({ body: 'Tier: T1\nUrgency: TL go p/9#1560' }), EARLIER), now: T0, ...quiet });   // urgency line
  assert.deepEqual(asked, []);
  await checkLandingVehicle('o/r', 42, { gh: spy(secondTrain(), EARLIER), now: T0, ...quiet });
  assert.deepEqual(asked, [`repos/o/r/commits/${H40}/check-runs?check_name=merge-approval&per_page=100`]);
});

test('t/2057 the security train, an incident or feature PR and another area are unchanged: no extra read, same verdicts', async () => {
  let asked = 0;
  const spy = (p, list) => (args) => { if (args[0] === 'api' && /\/check-runs\?/.test(args[1])) { asked++; return JSON.stringify([run()]); } return ghWithMerged(p, list)(args); };
  const other = await checkLandingVehicle('o/r', 42, { gh: spy(secondTrain({ headRefName: 'train/renderer-20261204b' }), EARLIER), now: T0, ...quiet });
  assert.equal(other.allow, true); assert.equal(asked, 0, 'a different area is not a second train');
  const sec = await checkLandingVehicle('o/r', 42, { gh: spy(secondTrain({ headRefName: 'train/security-20261204b', body: 'Tier: T1\nSecurity-fix: CVE-2026-1' }), [merged(5700, 'train/security-20261204', '2026-12-04T07:00:00Z')]), now: T0, ...quiet });
  assert.equal(sec.allow, true); assert.equal(asked, 0);
  assert.ok(ROUTE_REASONS.includes('second_train_in_window') && REFUSAL_REASONS.includes('second_train_in_window') && PING_REASONS.includes('second_train_in_window'), 'the unapproved case still uses the reason');
});
