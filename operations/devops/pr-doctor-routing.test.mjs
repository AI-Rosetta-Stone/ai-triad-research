// t/2369 (DevOps Lead ruling t/2369#14): a `train/<area>-…` branch ALWAYS routes to that area's conductor; a non-train branch routes by the
// ticket named in the BRANCH first, then the title and body citations (the t/2191 rule, kept for non-train branches), then the area rule.
// Replays of the two misroutes: #7776 (train/server-20261217c) and #7794 (train/devops-20261217m) — both must now reach the area conductor
// by rule, never by a cited ticket's assignee. Supersedes the t/2191 title-first order on train branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeByCitedTicket, ticketFactsOf } from './pr-doctor-sweep.mjs';
import { TRAIN_OWNERS, DEVOPS_LEAD } from './stuck-pr-ping.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DW = 'bbcc866f-607f-4053-973a-b592cbc57e7d';      // DebateWorkspace
const ROSETTA = '7261987e-c2fa-4526-9cc3-066b136bc9df'; // the renderer train owner
const SL = 'e51f8b91-a0bf-4ad8-8a15-78f685498b4b';      // Shared Lib
const TS = '637d8eab-f350-4d00-afc2-7ca1ca122cc6';       // TaxonomyServer: the server train conductor
const SEC = 'f76282c8-cab4-442b-8e99-cc75b188af2e';      // Security: the security train conductor
const DE = '0529ba14-3572-4349-b481-faaa3c8eba2d';       // Debate Engine
const TL = 'ad4e628f-977f-474e-ae78-f0600f1b1066';       // Tech Lead
const PA = '405925e2-0919-4183-89ef-9a5916830a61';       // Platform Architect: holds the phase parents
const known = new Set([DW, ROSETTA, SL, TS, SEC, DE, TL, PA, DEVOPS_LEAD]);
const area = () => ({ to: ROSETTA, why: 'renderer train owner (t/567)', fallback: false });
function route(pr, tickets, branch = 'train/renderer-20261214f', knownSet = known) {
  const warns = [];
  const r = routeByCitedTicket({ number: 7181, branch, body: '', title: '', ...pr }, { ticketAssignee: (n) => tickets[n], known: knownSet, area, warn: (m) => warns.push(m) });
  return { r, warns };
}

// ── Rule 1 (t/2369#14): a train/<area>-… branch ALWAYS goes to the area conductor ────────────────────────────────
test('t/2369#14 rule 1 replay of #7776: a server train branch goes to the server conductor by rule, whatever it cites (t/2170 is TaxonomyServer\'s, t/574 Security\'s)', () => {
  const { r, warns } = route(
    { title: 'train/server-20261217c: source card route, request-topic read guard, finished-pick log, fetch status, ServerStorage tool and store commits (T1)', body: 'Cites t/2170, t/574, t/2161.' },
    { 2170: { id: TS, kind: 'agent', status: 'Open', openChildren: 0 }, 574: { id: SEC, kind: 'agent', status: 'Done', openChildren: 0 } },
    'train/server-20261217c');
  assert.equal(r.to, TRAIN_OWNERS.server); assert.equal(r.to, TS);
  assert.match(r.why, /^server train branch: the area conductor owns the train and the merge queue \(t\/2369#14 rule 1\)$/);
  assert.equal(r.fallback, false);
  assert.deepEqual(warns, [], 'rule 1 is the rule, not a fallback: no WARN');
});

test('t/2369#14 rule 1 replay of #7794: a devops train branch goes to the DevOps Lead, never to a title citation\'s assignee (the old t/2191 order sent it to Rosetta Stone by t/2177)', () => {
  const { r, warns } = route(
    { title: 'devops train 2026-12-17: t/2414 P2b frontend pin + t/2177 S3-4 topic-pages smoke (consolidated, T1)', body: 'Depends on #7788. Cites t/2414, t/2177.' },
    { 2414: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 }, 2177: { id: ROSETTA, kind: 'agent', status: 'InProgress', openChildren: 0 } },
    'train/devops-20261217m');
  assert.equal(r.to, DEVOPS_LEAD);
  assert.match(r.why, /^devops train branch: the area conductor owns the train and the merge queue \(t\/2369#14 rule 1\)$/);
  assert.equal(r.fallback, false);
  assert.deepEqual(warns, []);
});

test('t/2369#14 rule 1: a train branch that cites NOTHING also goes to the conductor, with no WARN (it is the rule, not a fallback)', () => {
  const { r, warns } = route({ title: 'debate train: topic consolidation (T1)', body: 'No tickets here.' }, {}, 'train/debate-20261218a');
  assert.equal(r.to, DE); assert.equal(r.fallback, false);
  assert.match(r.why, /debate train branch.*rule 1/);
  assert.deepEqual(warns, []);
});

test('t/2369#14 rule 1 vs t/1742: a security train branch goes to the Security conductor even when it cites another role\'s ticket (the ruling says ALWAYS; t/1742\'s cited-ticket-first is superseded for the doctor router, flagged in t/2369#16)', () => {
  const { r, warns } = route({ body: 'Ticket: t/2157.' }, { 2157: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 } }, 'train/security-20261218a');
  assert.equal(r.to, SEC, 'the security train conductor, not the cited ticket\'s assignee');
  assert.notEqual(r.to, DW);
  assert.match(r.why, /security train branch.*rule 1/);
  assert.deepEqual(warns, []);
});

test('t/2369#14 rule 1: a train branch whose area is not in TRAIN_OWNERS (or whose conductor is not a live collaborator) falls to the area rule WITH a WARN naming it', () => {
  const a = route({ body: 't/2157' }, { 2157: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 } }, 'train/newarea-20261218a');
  assert.equal(a.r.to, ROSETTA); assert.equal(a.r.fallback, true);
  assert.match(a.warns[0], /train\/newarea branch but its conductor \(area not in TRAIN_OWNERS\) is not a live collaborator/);
  const b = route({ body: 't/2157' }, { 2157: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 } }, 'train/server-20261217c', new Set([DW, ROSETTA])); // TS not live
  assert.equal(b.r.to, ROSETTA); assert.equal(b.r.fallback, true);
  assert.match(b.warns[0], /train\/server branch but its conductor [0-9a-f-]+ is not a live collaborator/);
});

// ── Rule 2 (t/2369#14): a non-train branch — the ticket named in the BRANCH first, then title, then body ─────────
test('t/2369#14 rule 2: a feat/tN branch routes to the ticket named in the branch, never to a cited ticket\'s assignee over it (the body cites t/567, the Tech Lead\'s)', () => {
  const { r, warns } = route({ title: 't/2385 start-of-run log line', body: 'Context: t/567.' }, { 2385: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 }, 567: { id: TL, kind: 'agent', status: 'InProgress', openChildren: 0 } }, 'feat/t2385-start-line');
  assert.equal(r.to, DW, 'the branch\'s own ticket, not the cited one');
  assert.match(r.why, /t\/2385 \(in the branch name\) is the first with an assignee/);
  assert.deepEqual(warns, []);
});

test('t/2191 (kept for non-train branches): a cited ticket with an assignee wins over the area owner (#7181: t/2157 is DebateWorkspace\'s, not Rosetta Stone\'s)', () => {
  const { r, warns } = route({ body: 'Fixes the label. Ticket: t/2157.' }, { 2157: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 } }, 'chore/labels');
  assert.equal(r.to, DW);
  assert.match(r.why, /^cites t\/2157$/);
  assert.deepEqual(warns, [], 'no fallback, no WARN');
});

test('t/2191 (kept): several tickets cited: the first with an assignee decides and the reason says which; lower numbers first within a tier, and a branch name carrying t/N is read first', () => {
  const t = { 2157: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 }, 2100: null, 2300: { id: SL, kind: 'agent', status: 'Open', openChildren: 0 } };
  const a = route({ body: 'cites t/2300 and t/2157 and t/2100' }, t, 'chore/xyz');
  assert.equal(a.r.to, DW); assert.match(a.r.why, /^cites t\/2100, t\/2157, t\/2300: t\/2157 is the first with an assignee$/);
  const b = route({ branch: 'train/renderer-t2300', body: 't/2157' }, t, 'train/renderer-t2300'); // no date: not a train branch, so the branch tier reads first
  assert.equal(b.r.to, SL, 'the branch ticket is read first');
  assert.match(b.r.why, /t\/2300 \(in the branch name\) is the first with an assignee/);
});

test('t/2191 (kept): NO ticket cited: the area owner, with a WARN naming why, and the ping reason says it too', () => {
  const { r, warns } = route({ body: 'No tickets here.' }, {}, 'chore/xyz');
  assert.equal(r.to, ROSETTA); assert.match(r.why, /renderer train owner \(t\/567\); not routed by a cited ticket: it cites no ticket/);
  assert.equal(warns.length, 1); assert.match(warns[0], /^WARN: #7181 is pinged by the area rule \(7261987e.*\), not by a cited ticket: it cites no ticket$/);
});

test('t/2191 (kept): a cited ticket with NO assignee: the area owner + WARN naming it; every ticket that did not resolve is named', () => {
  const { r, warns } = route({ body: 't/2157 t/2158' }, { 2157: null, 2158: null }, 'chore/xyz');
  assert.equal(r.to, ROSETTA);
  assert.equal(warns.length, 1); assert.match(warns[0], /t\/2157 has no assignee; t\/2158 has no assignee/);
});

test('t/2191 (kept): an UNREADABLE ticket (the lookup failed or the ticket does not exist) is the area owner + WARN, never silent; a later readable one still wins', () => {
  const a = route({ body: 't/2157' }, {}, 'chore/xyz');   // ticketAssignee -> undefined
  assert.equal(a.r.to, ROSETTA); assert.match(a.warns[0], /t\/2157 could not be read/);
  const b = route({ body: 't/2157 t/2160' }, { 2160: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 } }, 'chore/xyz');
  assert.equal(b.r.to, DW); assert.deepEqual(b.warns, []);
});

test('t/2191 (kept): the human is never pinged and an assignee who is not a live collaborator does not resolve: both fall back with a WARN', () => {
  const a = route({ body: 't/2157' }, { 2157: { id: 'human', kind: 'human' } }, 'chore/xyz');
  assert.equal(a.r.to, ROSETTA); assert.match(a.warns[0], /t\/2157 is assigned to the human \(never pinged\)/);
  const b = route({ body: 't/2157' }, { 2157: { id: 'gone-id', kind: 'agent' } }, 'chore/xyz');
  assert.equal(b.r.to, ROSETTA); assert.match(b.warns[0], /t\/2157's assignee is not a live collaborator/);
});

test('t/2191 (kept): a Dependabot PR keeps its own rule (never routed by a ticket)', () => {
  let called = 0;
  const r = routeByCitedTicket({ number: 1, branch: 'dependabot/npm_and_yarn/x', body: 't/2157' }, { ticketAssignee: () => ({ id: DW, kind: 'agent' }), known, area: () => { called++; return { to: 'lead', why: 'Dependabot', fallback: true }; } });
  assert.equal(r.to, 'lead'); assert.equal(called, 1);
});

test('t/2191 (kept): the sweep\'s default owner lookup goes through routeByCitedTicket and logs its WARN lines to the doctor log', () => {
  const src = fs.readFileSync(path.join(here, 'pr-doctor-sweep.mjs'), 'utf8');
  const i = src.indexOf('const ownerOf = deps.ownerOf ??');
  const body = src.slice(i, src.indexOf('for (const it of items.filter((x) => x.ok))', i));
  assert.match(body, /return routeByCitedTicket\(/);
  assert.match(body, /warn: \(m\) => append\(m\)/);
  assert.match(body, /known: knownRef\.set/);
  assert.match(body, /catch \{ return \{ to: DEVOPS_LEAD, why: 'owner lookup failed', fallback: true \}; \}/, 'a failed lookup still ends at the Lead, as before');
});

// t/2369 (Platform Architect p/490#4; Lead p/233#1595): #7676 (train/renderer-20261216d, "t/2177" in the TITLE, "t/1951" the phase's PARENT in the body) went to the holder of the
// parent. The guard chain (a finished ticket, a parent with open children, the human, a non-collaborator is never the work) is kept for the citation tiers of non-train branches.
const route2 = (pr, tickets, branch = 'chore/phase-work') => route(pr, tickets, branch);
const PARENT = { id: PA, kind: 'agent', status: 'Open', openChildren: 5 };   // t/1951: the phase parent
const LEAF = { id: ROSETTA, kind: 'agent', status: 'InProgress', openChildren: 0 };      // t/2177: the work

test('t/2369 replay of #7676 on a non-train branch: t/2177 in the TITLE and the parent t/1951 in the body resolve to Rosetta Stone, and the reason names the title ticket', () => {
  const { r, warns } = route2({ title: 'renderer clientBuildCoverage: t/2177 (T1)', body: 'Phase 6, context t/1951. Work: t/2177.' }, { 1951: PARENT, 2177: LEAF });
  assert.equal(r.to, ROSETTA);
  assert.match(r.why, /^cites t\/2177, t\/1951: t\/2177 \(in the PR title\) is the first with an assignee$/);
  assert.deepEqual(warns, []);
});

test('t/2369 (1): a ticket named in the TITLE wins over a LEAF ticket cited only in the body', () => {
  const { r } = route2({ title: 't/2177 the fix', body: 'also t/2100' }, { 2177: LEAF, 2100: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 } });
  assert.equal(r.to, ROSETTA); assert.match(r.why, /t\/2177 \(in the PR title\)/);
});

test('t/2369 (2): with no ticket in the title, the first cited ticket with an assignee and NO open child decides: a parent cited first is skipped, and the reason names it', () => {
  const { r } = route2({ title: 'renderer fix', body: 't/1951 then t/2177' }, { 1951: PARENT, 2177: LEAF });
  assert.equal(r.to, ROSETTA);
  assert.match(r.why, /t\/2177 is the first with an assignee; skipped as a parent: t\/1951$/);
});

test('t/2369: a PARENT named in the title is still skipped (it is never the work); a leaf in the body then decides', () => {
  const { r } = route2({ title: 'phase 6: t/1951', body: 'Work: t/2177' }, { 1951: PARENT, 2177: LEAF });
  assert.equal(r.to, ROSETTA); assert.match(r.why, /skipped as a parent: t\/1951/);
});

test('t/2369 (3): EVERY cited ticket is a parent: the area rule, never a parent\'s assignee; a WARN names each parent', () => {
  const { r, warns } = route2({ title: 'phase 6 step', body: 't/1951 and t/1900' }, { 1951: PARENT, 1900: { id: SL, kind: 'agent', status: 'Open', openChildren: 2 } });
  assert.equal(r.to, ROSETTA, 'the area rule');
  assert.notEqual(r.to, PA); assert.notEqual(r.to, SL);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /t\/1900 has 2 open child ticket\(s\): a parent is never the work; t\/1951 has 5 open child ticket\(s\)/);
  assert.match(r.why, /not routed by a cited ticket: .*a parent is never the work/);
});

test('t/2369: the t/2191 behaviour is kept for a body-cited LEAF with no ticket in the title (and a parent with zero open children counts as a leaf)', () => {
  assert.equal(route2({ body: 'Ticket: t/2157.' }, { 2157: { id: DW, kind: 'agent', status: 'Open', openChildren: 0 } }).r.to, DW);
  assert.equal(route2({ body: 't/1951' }, { 1951: { id: PA, kind: 'agent', status: 'Open', openChildren: 0 } }).r.to, PA, 'all its children are done: it is now the work');
  assert.equal(route2({ body: 't/2157' }, { 2157: { id: DW, kind: 'agent' } }).r.to, DW, 'a lookup that reports no children information behaves as before');
});

test('t/2369: the wiring: pr-facts gives the sweep the PR title, and the sweep passes it and each cited ticket\'s OPEN child count (Done and Cancelled children do not count)', () => {
  assert.match(fs.readFileSync(path.join(here, 'pr-facts.mjs'), 'utf8'), /meta: \{[^}]*title: full\.title \?\? null/);
  const src = fs.readFileSync(path.join(here, 'pr-doctor-sweep.mjs'), 'utf8');
  const body = src.slice(src.indexOf('const ownerOf = deps.ownerOf ??'), src.indexOf('for (const it of items.filter((x) => x.ok))'));
  assert.match(body, /title: it\.meta\.title \?\? ''/);
  assert.ok(body.includes('ticketFactsOf(tk)'), 'the open-child count now lives in ticketFactsOf (tested directly below)');
});

test('t/2369 (Lead p/233#1597): an UNREADABLE ticket never routes to a possible parent: the title ticket cannot be read and the body one is a parent, so it is the area rule with a WARN naming both', () => {
  const { r, warns } = route2({ title: 't/2177 the fix', body: 'context t/1951' }, { 1951: PARENT });   // t/2177: the lookup answered undefined (not found / failed)
  assert.equal(r.to, ROSETTA, 'the area rule');
  assert.notEqual(r.to, PA);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /t\/2177 could not be read; t\/1951 has 5 open child ticket\(s\): a parent is never the work/);
  // and a ticket whose lookup answered but carries NO children information is a leaf by design (the tickets app always sends `children`; absent = unknown = as t/2191)
  assert.equal(route2({ title: 't/2177 x' }, { 2177: { id: DW, kind: 'agent' } }).r.to, DW);
});

test('t/2369#7 replay of #7695: a Done ticket still assigned to the worker is skipped; the open title ticket t/2373 (Rosetta Stone) decides, and the reason names the skipped one', () => {
  const DONE_MINE = { id: DW, kind: 'agent', status: 'Done', openChildren: 0 };      // t/2362: finished, still assigned
  const OPEN_THEIRS = { id: ROSETTA, kind: 'agent', status: 'InProgress', openChildren: 0 }; // t/2373: the work
  const { r, warns } = route2({ title: 'config train: t/2373 pre-push mutant-write block, t/2362 gitignore (T1)', body: 'Closes t/2362, t/2363, t/2373' }, { 2362: DONE_MINE, 2373: OPEN_THEIRS, 2363: { id: DW, kind: 'agent', status: 'Done', openChildren: 0 } });
  assert.equal(r.to, ROSETTA); assert.equal(r.fallback, false); assert.deepEqual(warns, []);
  assert.match(r.why, /t\/2373 \(in the PR title\) is the first with an assignee/);
});

test('t/2369#7: Cancelled is skipped too, and when EVERY cited ticket is finished the area rule answers with a WARN naming each', () => {
  const { r, warns } = route2({ title: 't/2362 x', body: 't/2363' }, { 2362: { id: DW, kind: 'agent', status: 'Cancelled', openChildren: 0 }, 2363: { id: SL, kind: 'agent', status: 'Done', openChildren: 0 } });
  assert.equal(r.to, ROSETTA, 'the area rule, never a finished ticket\'s assignee');
  assert.equal(warns.length, 1); assert.match(warns[0], /t\/2362 is Cancelled/); assert.match(warns[0], /t\/2363 is Done/);
  assert.equal(route2({ title: 't/2373 y' }, { 2373: { id: ROSETTA, kind: 'agent', status: 'Open', openChildren: 0 } }).r.to, ROSETTA, 'a lookup with no status field (older shape) still routes');
});

test('t/2369#7: ticketFactsOf gives the router the assignee, the ticket status and the OPEN child count (Done and Cancelled children do not count); an unassigned ticket is null', () => {
  assert.deepEqual(ticketFactsOf({ status: 'Done', assignee: { id: DW, kind: 'agent', name: 'x' }, children: [{ status: 'Done' }, { status: 'Cancelled' }, { status: 'Open' }, { status: 'InProgress' }] }), { id: DW, kind: 'agent', status: 'Done', openChildren: 2 });
  assert.deepEqual(ticketFactsOf({ status: 'Open', assignee: { id: ROSETTA, kind: 'agent' } }), { id: ROSETTA, kind: 'agent', status: 'Open', openChildren: 0 }, 'no children field: a leaf');
  assert.equal(ticketFactsOf({ status: 'Open', assignee: null }), null); assert.equal(ticketFactsOf(undefined), null);
});

test('t/2369#7: the sweep looks each cited ticket up with tickets get and hands the answer to ticketFactsOf', () => {
  const src = fs.readFileSync(path.join(here, 'pr-doctor-sweep.mjs'), 'utf8');
  const body = src.slice(src.indexOf('const ownerOf = deps.ownerOf ??'), src.indexOf('for (const it of items.filter((x) => x.ok))'));
  assert.ok(body.includes("appRun('tickets', 'get', { id: `t/${t}` }); cache.set(t, ticketFactsOf(tk));"));
});
