// t/2191 (TL p/9#1843): a doctor ping about a PR goes to the assignee of the ticket the PR CITES; the area-train owner only as a LOGGED fallback.
// Evidence: #7181 (t/2157, DebateWorkspace's) pinged Rosetta Stone because the renderer train's owner won before any ticket was read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeByCitedTicket, ticketFactsOf } from './pr-doctor-sweep.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DW = 'bbcc866f-607f-4053-973a-b592cbc57e7d';      // DebateWorkspace
const ROSETTA = '7261987e-c2fa-4526-9cc3-066b136bc9df'; // the renderer train owner
const SL = 'e51f8b91-a0bf-4ad8-8a15-78f685498b4b';
const known = new Set([DW, ROSETTA, SL]);
const area = () => ({ to: ROSETTA, why: 'renderer train owner (t/567)', fallback: false });
function route(pr, tickets, over = {}) {
  const warns = [];
  const r = routeByCitedTicket({ number: 7181, branch: 'train/renderer-20261214f', body: '', ...pr }, { ticketAssignee: (n) => tickets[n], known, area, warn: (m) => warns.push(m), ...over });
  return { r, warns };
}

test('t/2191: a cited ticket with an assignee wins over the train owner (#7181: t/2157 is DebateWorkspace\'s, not Rosetta Stone\'s)', () => {
  const { r, warns } = route({ body: 'Fixes the label. Ticket: t/2157.' }, { 2157: { id: DW, kind: 'agent' } });
  assert.deepEqual(r, { to: DW, why: 'cites t/2157', fallback: false });
  assert.deepEqual(warns, [], 'no fallback, no WARN');
});

test('t/2191: several tickets cited: the first with an assignee decides and the reason says which; branch citations come before body ones, lower numbers first', () => {
  const t = { 2157: { id: DW, kind: 'agent' }, 2100: null, 2300: { id: SL, kind: 'agent' } };
  const a = route({ body: 'cites t/2300 and t/2157 and t/2100' }, t);
  assert.equal(a.r.to, DW); assert.match(a.r.why, /^cites t\/2100, t\/2157, t\/2300: t\/2157 is the first with an assignee$/);
  const b = route({ branch: 'train/renderer-t2300', body: 't/2157' }, t);
  assert.equal(b.r.to, SL, 'the branch ticket is read first');
  assert.match(b.r.why, /t\/2300 is the first with an assignee/);
});

test('t/2191: NO ticket cited: the area owner, with a WARN naming why, and the ping reason says it too', () => {
  const { r, warns } = route({ body: 'No tickets here.' }, {});
  assert.equal(r.to, ROSETTA); assert.match(r.why, /renderer train owner \(t\/567\); not routed by a cited ticket: it cites no ticket/);
  assert.equal(warns.length, 1); assert.match(warns[0], /^WARN: #7181 is pinged by the area rule \(7261987e.*\), not by a cited ticket: it cites no ticket$/);
});

test('t/2191: a cited ticket with NO assignee: the area owner + WARN naming it; every ticket that did not resolve is named', () => {
  const { r, warns } = route({ body: 't/2157 t/2158' }, { 2157: null, 2158: null });
  assert.equal(r.to, ROSETTA);
  assert.equal(warns.length, 1); assert.match(warns[0], /t\/2157 has no assignee; t\/2158 has no assignee/);
});

test('t/2191: an UNREADABLE ticket (the lookup failed or the ticket does not exist) is the area owner + WARN, never silent; a later readable one still wins', () => {
  const a = route({ body: 't/2157' }, {});   // ticketAssignee -> undefined
  assert.equal(a.r.to, ROSETTA); assert.match(a.warns[0], /t\/2157 could not be read/);
  const b = route({ body: 't/2157 t/2160' }, { 2160: { id: DW, kind: 'agent' } });
  assert.equal(b.r.to, DW); assert.deepEqual(b.warns, []);
});

test('t/2191: the human is never pinged and an assignee who is not a live collaborator does not resolve: both fall back with a WARN', () => {
  const a = route({ body: 't/2157' }, { 2157: { id: 'human', kind: 'human' } });
  assert.equal(a.r.to, ROSETTA); assert.match(a.warns[0], /t\/2157 is assigned to the human \(never pinged\)/);
  const b = route({ body: 't/2157' }, { 2157: { id: 'gone-id', kind: 'agent' } });
  assert.equal(b.r.to, ROSETTA); assert.match(b.warns[0], /t\/2157's assignee is not a live collaborator/);
});

test('t/2191: a Dependabot PR keeps its own rule (never routed by a ticket)', () => {
  let called = 0;
  const r = routeByCitedTicket({ number: 1, branch: 'dependabot/npm_and_yarn/x', body: 't/2157' }, { ticketAssignee: () => ({ id: DW, kind: 'agent' }), known, area: () => { called++; return { to: 'lead', why: 'Dependabot', fallback: true }; } });
  assert.equal(r.to, 'lead'); assert.equal(called, 1);
});

test('t/2191: the sweep\'s default owner lookup goes through routeByCitedTicket and logs its WARN lines to the doctor log', () => {
  const src = fs.readFileSync(path.join(here, 'pr-doctor-sweep.mjs'), 'utf8');
  const i = src.indexOf('const ownerOf = deps.ownerOf ??');
  const body = src.slice(i, src.indexOf('for (const it of items.filter((x) => x.ok))', i));
  assert.match(body, /return routeByCitedTicket\(/);
  assert.match(body, /warn: \(m\) => append\(m\)/);
  assert.match(body, /known: knownRef\.set/);
  assert.match(body, /catch \{ return \{ to: DEVOPS_LEAD, why: 'owner lookup failed', fallback: true \}; \}/, 'a failed lookup still ends at the Lead, as before');
});

// t/2369 (Platform Architect p/490#4; Lead p/233#1595): #7676 (train/renderer-20261216d, "t/2177" in the TITLE, "t/1951" the phase's PARENT in the body) went to the holder of the
// parent. The order is now: a ticket named in the PR TITLE, then branch and body citations; a ticket with an OPEN CHILD is a parent and is skipped in every tier; then the train owner.
const PA = '405925e2-0919-4183-89ef-9a5916830a61';   // Platform Architect: holds the phase parents
const RS = '7261987e-c2fa-4526-9cc3-066b136bc9df';   // Rosetta Stone: the train owner and t/2177's assignee
const known2 = new Set([DW, ROSETTA, SL, PA, RS]);
const route2 = (pr, tickets) => {
  const warns = [];
  const r = routeByCitedTicket({ number: 7676, branch: 'train/renderer-20261216d', body: '', title: '', ...pr }, { ticketAssignee: (n) => tickets[n], known: known2, area: () => ({ to: RS, why: 'renderer train owner (t/567)', fallback: false }), warn: (m) => warns.push(m) });
  return { r, warns };
};
const PARENT = { id: PA, kind: 'agent', openChildren: 5 };   // t/1951: the phase parent
const LEAF = { id: RS, kind: 'agent', openChildren: 0 };      // t/2177: the work

test('t/2369 replay of #7676: t/2177 in the TITLE and the parent t/1951 in the body resolve to Rosetta Stone, and the reason names the title ticket', () => {
  const { r, warns } = route2({ title: 'train/renderer-20261216d: t/2177 clientBuildCoverage (T1)', body: 'Phase 6, context t/1951. Work: t/2177.' }, { 1951: PARENT, 2177: LEAF });
  assert.equal(r.to, RS);
  assert.match(r.why, /^cites t\/2177, t\/1951: t\/2177 \(in the PR title\) is the first with an assignee$/);
  assert.deepEqual(warns, []);
});

test('t/2369 (1): a ticket named in the TITLE wins over a LEAF ticket cited only in the body', () => {
  const { r } = route2({ title: 't/2177 the fix', body: 'also t/2100' }, { 2177: LEAF, 2100: { id: DW, kind: 'agent', openChildren: 0 } });
  assert.equal(r.to, RS); assert.match(r.why, /t\/2177 \(in the PR title\)/);
});

test('t/2369 (2): with no ticket in the title, the first cited ticket with an assignee and NO open child decides: a parent cited first is skipped, and the reason names it', () => {
  const { r } = route2({ title: 'renderer fix', body: 't/1951 then t/2177' }, { 1951: PARENT, 2177: LEAF });
  assert.equal(r.to, RS);
  assert.match(r.why, /t\/2177 is the first with an assignee; skipped as a parent: t\/1951$/);
});

test('t/2369: a PARENT named in the title is still skipped (it is never the work); a leaf in the body then decides', () => {
  const { r } = route2({ title: 'phase 6: t/1951', body: 'Work: t/2177' }, { 1951: PARENT, 2177: LEAF });
  assert.equal(r.to, RS); assert.match(r.why, /skipped as a parent: t\/1951/);
});

test('t/2369 (3): EVERY cited ticket is a parent: the train owner, never a parent\'s assignee; a WARN names each parent', () => {
  const { r, warns } = route2({ title: 'phase 6 step', body: 't/1951 and t/1900' }, { 1951: PARENT, 1900: { id: SL, kind: 'agent', openChildren: 2 } });
  assert.equal(r.to, RS, 'the area (train) owner');
  assert.notEqual(r.to, PA); assert.notEqual(r.to, SL);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /t\/1900 has 2 open child ticket\(s\): a parent is never the work; t\/1951 has 5 open child ticket\(s\)/);
  assert.match(r.why, /not routed by a cited ticket: .*a parent is never the work/);
});

test('t/2369: the t/2191 behaviour is kept for a body-cited LEAF with no ticket in the title (and a parent with zero open children counts as a leaf)', () => {
  assert.equal(route2({ body: 'Ticket: t/2157.' }, { 2157: { id: DW, kind: 'agent', openChildren: 0 } }).r.to, DW);
  assert.equal(route2({ body: 't/1951' }, { 1951: { id: PA, kind: 'agent', openChildren: 0 } }).r.to, PA, 'all its children are done: it is now the work');
  assert.equal(route2({ body: 't/2157' }, { 2157: { id: DW, kind: 'agent' } }).r.to, DW, 'a lookup that reports no children information behaves as before');
});

test('t/2369: the wiring: pr-facts gives the sweep the PR title, and the sweep passes it and each cited ticket\'s OPEN child count (Done and Cancelled children do not count)', () => {
  assert.match(fs.readFileSync(path.join(here, 'pr-facts.mjs'), 'utf8'), /meta: \{[^}]*title: full\.title \?\? null/);
  const src = fs.readFileSync(path.join(here, 'pr-doctor-sweep.mjs'), 'utf8');
  const body = src.slice(src.indexOf('const ownerOf = deps.ownerOf ??'), src.indexOf('for (const it of items.filter((x) => x.ok))'));
  assert.match(body, /title: it\.meta\.title \?\? ''/);
  assert.match(body, /openChildren: \(tk\.children \?\? \[\]\)\.filter\(\(c\) => !\['Done', 'Cancelled'\]\.includes\(c\.status\)\)\.length/);
});

test('t/2369 (Lead p/233#1597): an UNREADABLE ticket never routes to a possible parent: the title ticket cannot be read and the body one is a parent, so it is the train owner with a WARN naming both', () => {
  const { r, warns } = route2({ title: 't/2177 the fix', body: 'context t/1951' }, { 1951: PARENT });   // t/2177: the lookup answered undefined (not found / failed)
  assert.equal(r.to, RS, 'the train owner');
  assert.notEqual(r.to, PA);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /t\/2177 could not be read; t\/1951 has 5 open child ticket\(s\): a parent is never the work/);
  // and a ticket whose lookup answered but carries NO children information is a leaf by design (the tickets app always sends `children`; absent = unknown = as t/2191)
  assert.equal(route2({ title: 't/2177 x' }, { 2177: { id: DW, kind: 'agent' } }).r.to, DW);
});

test('t/2369#7 replay of #7695: a Done ticket still assigned to the worker is skipped; the open title ticket t/2373 (Rosetta Stone) decides, and the reason names the skipped one', () => {
  const DONE_MINE = { id: DW, kind: 'agent', status: 'Done', openChildren: 0 };      // t/2362: finished, still assigned
  const OPEN_THEIRS = { id: RS, kind: 'agent', status: 'InProgress', openChildren: 0 }; // t/2373: the work
  const { r, warns } = route2({ title: 'train/config-20261216: t/2373 pre-push mutant-write block, t/2362 gitignore (T1)', body: 'Closes t/2362, t/2363, t/2373' }, { 2362: DONE_MINE, 2373: OPEN_THEIRS, 2363: { id: DW, kind: 'agent', status: 'Done', openChildren: 0 } });
  assert.equal(r.to, RS); assert.equal(r.fallback, false); assert.deepEqual(warns, []);
  assert.match(r.why, /t\/2373 \(in the PR title\) is the first with an assignee/);
});

test('t/2369#7: Cancelled is skipped too, and when EVERY cited ticket is finished the train owner answers with a WARN naming each', () => {
  const { r, warns } = route2({ title: 't/2362 x', body: 't/2363' }, { 2362: { id: DW, kind: 'agent', status: 'Cancelled', openChildren: 0 }, 2363: { id: SL, kind: 'agent', status: 'Done', openChildren: 0 } });
  assert.equal(r.to, RS, 'the train owner, never a finished ticket\'s assignee');
  assert.equal(warns.length, 1); assert.match(warns[0], /t\/2362 is Cancelled/); assert.match(warns[0], /t\/2363 is Done/);
  assert.equal(route2({ title: 't/2373 y' }, { 2373: { id: RS, kind: 'agent', openChildren: 0 } }).r.to, RS, 'a lookup with no status field (older shape) still routes');
});

test('t/2369#7: ticketFactsOf gives the router the assignee, the ticket status and the OPEN child count (Done and Cancelled children do not count); an unassigned ticket is null', () => {
  assert.deepEqual(ticketFactsOf({ status: 'Done', assignee: { id: DW, kind: 'agent', name: 'x' }, children: [{ status: 'Done' }, { status: 'Cancelled' }, { status: 'Open' }, { status: 'InProgress' }] }), { id: DW, kind: 'agent', status: 'Done', openChildren: 2 });
  assert.deepEqual(ticketFactsOf({ status: 'Open', assignee: { id: RS, kind: 'agent' } }), { id: RS, kind: 'agent', status: 'Open', openChildren: 0 }, 'no children field: a leaf');
  assert.equal(ticketFactsOf({ status: 'Open', assignee: null }), null); assert.equal(ticketFactsOf(undefined), null);
});

test('t/2369#7: the sweep looks each cited ticket up with tickets get and hands the answer to ticketFactsOf', () => {
  const src = fs.readFileSync(path.join(here, 'pr-doctor-sweep.mjs'), 'utf8');
  const body = src.slice(src.indexOf('const ownerOf = deps.ownerOf ??'), src.indexOf('for (const it of items.filter((x) => x.ok))'));
  assert.ok(body.includes("appRun('tickets', 'get', { id: `t/${t}` }); cache.set(t, ticketFactsOf(tk));"));
});
