// t/2191 (TL p/9#1843): a doctor ping about a PR goes to the assignee of the ticket the PR CITES; the area-train owner only as a LOGGED fallback.
// Evidence: #7181 (t/2157, DebateWorkspace's) pinged Rosetta Stone because the renderer train's owner won before any ticket was read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeByCitedTicket } from './pr-doctor-sweep.mjs';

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
