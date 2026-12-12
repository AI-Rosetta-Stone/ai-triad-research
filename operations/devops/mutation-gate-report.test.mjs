// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1929: the report step of the mutation-gate workflow: raw files + a head re-read in, ONE check run + the artifact out. Real temp files; `gh` is injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, readRaw, readHeadNow, factsFrom, postCheck, toolingFlag, checkNameFor, CHECK_NAME, MAX_NOTES_BYTES } from './mutation-gate-report.mjs';

const H1 = 'a'.repeat(40); const H2 = 'b'.repeat(40);
const OUT = ['PASS mutation=9/10 (90%) valid=10 invalid=0 bar=80% min=5 base=12s bands=4/4',
  ...Array.from({ length: 9 }, (_, i) => `  #${i + 1} C1 line ${40 + i} KILLED (a test)`), '  #10 R1 line 60 SURVIVED', 'SURVIVED #10 R1 line 60: `return a` -> `return null`'].join('\n');

function world({ out = OUT, exit = '0', meta = { packetFound: true, packet: 'p.json', command: 'pnpm test', jobTimedOut: false }, notes = null, omit = [] } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-'));
  const raw = path.join(base, 'raw'); fs.mkdirSync(raw);
  const w = (n, c) => { if (!omit.includes(n) && c !== null) fs.writeFileSync(path.join(raw, n), typeof c === 'string' ? c : JSON.stringify(c)); };
  w('verify.out', out); w('verify.exit', exit); w('meta.json', meta); w('notes.txt', notes);
  return { base, raw, outDir: path.join(base, 'out') };
}
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
function ghFake({ head = H1, failPost = false, failRead = false } = {}) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    if (args[0] === 'api' && args.includes('POST')) { if (failPost) throw Object.assign(new Error('403'), { stderr: 'HTTP 403: Resource not accessible' }); return '{}'; }
    if (args[0] === 'api') { if (failRead) throw new Error('boom'); return JSON.stringify({ sha: head }); }
    throw new Error('unexpected gh call ' + args.join(' '));
  };
  return { gh, calls, posted: () => calls.filter((c) => c.args.includes('POST')).map((c) => JSON.parse(c.input)) };
}
const env = (w, over = {}) => ({ REPO: 'o/r', PR: '12', HEAD_START: H1, TOOLING_CHANGED: 'false', RAW_DIR: w.raw, OUT_DIR: w.outDir, RUN_URL: 'https://example.invalid/run/1', ...over });
const quiet = { log: () => {}, errLog: () => {} };

test('a clean run at an unmoved head posts ONE check run named mutation-gate on the START sha with success, and writes survivors.json + verdict.json carrying head_sha', () => {
  const w = world(); try {
    const g = ghFake();
    assert.equal(run(env(w), { gh: g.gh, ...quiet }), 0);
    const posts = g.posted(); assert.equal(posts.length, 1);
    assert.equal(posts[0].name, CHECK_NAME); assert.equal(posts[0].name, 'mutation-gate'); assert.equal(posts[0].head_sha, H1);
    assert.equal(posts[0].status, 'completed'); assert.equal(posts[0].conclusion, 'success'); assert.match(posts[0].output.title, /9 killed, 1 survived/);
    assert.equal(posts[0].details_url, 'https://example.invalid/run/1');
    const art = JSON.parse(fs.readFileSync(path.join(w.outDir, 'survivors.json'), 'utf8'));
    assert.equal(art.head_sha, H1); assert.equal(art.killed.length, 9); assert.equal(art.survived[0].before, 'return a'); assert.equal(art.test_command, 'pnpm test');
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.outDir, 'verdict.json'), 'utf8')).conclusion, 'success');
  } finally { rm(w.base); }
});

test('the head MOVED while it ran: neutral, posted on the OLD head, naming both; a failure at a moved head stays a failure', () => {
  let w = world(); try {
    const g = ghFake({ head: H2 });
    assert.equal(run(env(w), { gh: g.gh, ...quiet }), 0);
    assert.equal(g.posted()[0].conclusion, 'neutral'); assert.equal(g.posted()[0].head_sha, H1); assert.ok(g.posted()[0].output.summary.includes(H2));
  } finally { rm(w.base); }
  w = world({ out: 'FAIL mutation=2/9 (22%) valid=9', exit: '1' }); try {
    const g = ghFake({ head: H2 });
    run(env(w), { gh: g.gh, ...quiet }); assert.equal(g.posted()[0].conclusion, 'failure');
  } finally { rm(w.base); }
});

test('the head cannot be re-read: failure (it cannot say the head stayed put)', () => {
  const w = world(); try {
    const g = ghFake({ failRead: true });
    run(env(w), { gh: g.gh, ...quiet }); assert.equal(g.posted()[0].conclusion, 'failure'); assert.match(g.posted()[0].output.title, /head at the end was not read/);
  } finally { rm(w.base); }
});

test('FAIL CLOSED on the raw account: missing files, a bad exit file, a gate ERROR (baseline or environment), a timeout and a gate FAIL are never success', () => {
  const cases = [
    ['no verify.out', { omit: ['verify.out'] }, /NOT RUN|timed out/],
    ['no verify.exit', { omit: ['verify.exit'] }, /NOT RUN|timed out/],
    ['no meta.json', { omit: ['meta.json'] }, /NOT RUN|timed out|packet/],
    ['exit file is junk', { exit: 'zero' }, /NOT RUN|timed out/],
    ['gate ERROR: the baseline tests do not pass', { out: "ERROR: Goal: ... the packet's tests do not pass on the unmutated original", exit: '2' }, /NOT RUN/],
    ['environment error, nothing parsed', { out: 'Error: Cannot find module vitest', exit: '1' }, /NOT RUN/],
    ['UNKNOWN timeout', { out: 'UNKNOWN mutation=timeout (3 of 9 mutants run inside the 10 minute cap)', exit: '2' }, /timed out/],
    ['the whole job timed out', { meta: { packetFound: true, packet: 'p.json', command: 'c', jobTimedOut: true } }, /timed out/],
    ['gate FAIL below the bar', { out: 'FAIL mutation=2/9 (22%) valid=9', exit: '1' }, /FAIL \(exit 1\)/],
    ['packet not found', { meta: { packetFound: false, packet: 'none', command: '' } }, /packet was not found/],
    ['an INVALID mutant (it never parsed, so it was never judged): errored, a failure even at exit 0 with kills', { out: ['PASS mutation=9/9 (100%) valid=9 invalid=1 bar=80% min=5 base=1s bands=4/4', ...Array.from({ length: 9 }, (_, i) => `  #${i + 1} C1 line ${40 + i} KILLED (a test)`), '  #10 O1 line 61 INVALID'].join('\n'), exit: '0' }, /ERRORED or INVALID/],
    ['exit 0 but nothing parsed (zero mutants)', { out: 'PASS mutation=0/0', exit: '0' }, /zero mutants killed/],
  ];
  for (const [name, spec, re] of cases) {
    const w = world(spec); try {
      const g = ghFake(); assert.equal(run(env(w), { gh: g.gh, ...quiet }), 1, `${name}: a failure verdict exits 1 (t/2050), after the check was posted`);
      assert.equal(g.posted().length, 1, `${name}: the check is posted before the exit`);
      const p = g.posted()[0]; assert.equal(p.conclusion, 'failure', `${name}: ${p.output.title}`); assert.match(`${p.output.title}\n${p.output.summary}`, re, name);
    } finally { rm(w.base); }
  }
});

test('an INVALID mutant reaches the artifact\'s errored list with its line and operator, and the verdict is a failure', () => {
  const w = world({ out: ['PASS mutation=9/9 (100%) valid=9 invalid=1 bar=80% min=5 base=1s bands=4/4', ...Array.from({ length: 9 }, (_, i) => `  #${i + 1} C1 line ${40 + i} KILLED (a test)`), '  #10 O1 line 61 INVALID'].join('\n') }); try {
    const g = ghFake(); run(env(w), { gh: g.gh, ...quiet });
    assert.equal(g.posted()[0].conclusion, 'failure'); assert.match(g.posted()[0].output.title, /ERRORED or INVALID/);
    const art = JSON.parse(fs.readFileSync(path.join(w.outDir, 'survivors.json'), 'utf8'));
    assert.deepEqual(art.errored, [{ id: 10, operator: 'O1', line: 61, first: null }]); assert.equal(art.conclusion, 'failure');
    // the clean fixture has no INVALID: errored stays empty and the run is a success
    const w2 = world(); const g2 = ghFake(); run(env(w2), { gh: g2.gh, ...quiet }); assert.equal(g2.posted()[0].conclusion, 'success'); rm(w2.base);
  } finally { rm(w.base); }
});

test('the equivalence notes file is carried VERBATIM into the check summary and the artifact; an oversized or missing notes file adds nothing', () => {
  const notes = 'a.ts:60 R1: equivalent: the value is never read';
  let w = world({ notes }); try {
    const g = ghFake(); run(env(w), { gh: g.gh, ...quiet });
    assert.ok(g.posted()[0].output.summary.includes(notes)); assert.equal(JSON.parse(fs.readFileSync(path.join(w.outDir, 'survivors.json'), 'utf8')).equivalence_notes, notes);
  } finally { rm(w.base); }
  w = world({ notes: 'x'.repeat(MAX_NOTES_BYTES + 1) }); try {
    const g = ghFake(); run(env(w), { gh: g.gh, ...quiet }); assert.doesNotMatch(g.posted()[0].output.summary, /Equivalence notes/);
  } finally { rm(w.base); }
});

test('the gate tooling changed (or the flag is missing or junk): a FAILURE even with a perfect-looking raw account, posted on the start head', () => {
  for (const flag of ['true', undefined, '', 'maybe', 'TRUE']) {
    const w = world(); try {
      const g = ghFake(); run(env(w, { TOOLING_CHANGED: flag }), { gh: g.gh, ...quiet });
      const p = g.posted()[0]; assert.equal(p.conclusion, 'failure', String(flag)); assert.equal(p.head_sha, H1);
      assert.match(p.output.title, /gate tooling/, String(flag));
    } finally { rm(w.base); }
  }
  assert.equal(toolingFlag('true'), true); assert.equal(toolingFlag('false'), false); assert.equal(toolingFlag(undefined), undefined); assert.equal(toolingFlag('True'), undefined);
});

test('a check run that cannot be POSTED fails the step (exit 1, say why); the artifact is still written; bad inputs refuse', () => {
  const w = world(); try {
    const errs = []; const g = ghFake({ failPost: true });
    assert.equal(run(env(w), { gh: g.gh, log: () => {}, errLog: (m) => errs.push(m) }), 1);
    assert.match(errs.join('\n'), /could not post the check run \(HTTP 403/); assert.ok(fs.existsSync(path.join(w.outDir, 'survivors.json')));
    for (const bad of [{ REPO: 'nope' }, { PR: 'x' }, { HEAD_START: 'abc' }, { HEAD_START: undefined }]) {
      const ok = ghFake();   // a gh that WORKS: only the input check can refuse, and it must refuse before any gh call
      assert.equal(run(env(w, bad), { gh: ok.gh, ...quiet }), 1, JSON.stringify(bad)); assert.equal(ok.calls.length, 0, JSON.stringify(bad));
    }
  } finally { rm(w.base); }
});

test('readHeadNow: a 40-hex head, or null for junk, an error or a short sha; postCheck sends no details_url without a run url; factsFrom counts nothing it cannot read', () => {
  assert.equal(readHeadNow('o/r', 1, () => JSON.stringify({ sha: H1 })), H1);
  for (const gh of [() => '{}', () => 'junk', () => JSON.stringify({ sha: 'abc' }), () => { throw new Error('x'); }]) assert.equal(readHeadNow('o/r', 1, gh), null);
  let sent; postCheck({ repo: 'o/r', headStart: H1, verdict: { conclusion: 'neutral', title: 't'.repeat(400), summary: 's' }, gh: (a, i) => { sent = JSON.parse(i); } });
  assert.equal(sent.details_url, undefined); assert.equal(sent.output.title.length, 250);
  const r = readRaw(path.join(os.tmpdir(), 'definitely-missing-dir-1929'));
  assert.deepEqual([r.out, r.exitCode, r.meta], [null, null, null]);
  assert.equal(factsFrom(r, H1, H1, 'false').facts.baselinePassed, false);
});

test('readRaw opens each file ONCE and works on the descriptor (no stat-then-read): a directory and an oversize file read as missing, a normal file is read whole, and every descriptor is closed', () => {
  const w = world({ out: OUT }); try {
    fs.mkdirSync(path.join(w.raw, 'notes.txt'), { recursive: true }); // a directory where a file is expected
    fs.writeFileSync(path.join(w.raw, 'verify.exit'), '0'.repeat(65));  // over the 64-byte cap
    const opened = []; const closed = []; let pathStats = 0;
    const spy = {
      openSync: (f, m) => { const fd = fs.openSync(f, m); opened.push(fd); return fd; },
      fstatSync: (fd) => fs.fstatSync(fd),
      readSync: (...a) => fs.readSync(...a),
      closeSync: (fd) => { closed.push(fd); fs.closeSync(fd); },
      statSync: () => { pathStats++; throw new Error('no path-based stat'); },
      readFileSync: () => { pathStats++; throw new Error('no path-based read'); },
    };
    const r = readRaw(w.raw, spy);
    assert.equal(r.out, OUT);            // read whole
    assert.equal(r.exitCode, null);      // oversize: treated as missing
    assert.equal(r.notes, '');           // a directory: treated as missing
    assert.equal(pathStats, 0);          // never a second look at the path
    assert.ok(opened.length >= 3);       // verify.out, verify.exit, meta.json (and the directory, if the OS lets it open)
    assert.deepEqual([...closed].sort(), [...opened].sort()); // every descriptor closed, also on the early returns
  } finally { rm(w.base); }
});

test('readRaw: a file that cannot be opened is missing, and a read that returns nothing stops instead of looping', () => {
  const w = world(); try {
    const r1 = readRaw(w.raw, { openSync: () => { throw new Error('EACCES'); }, closeSync: () => { throw new Error('never opened'); } });
    assert.deepEqual([r1.out, r1.exitCode, r1.meta], [null, null, null]);
    let closes = 0;
    const r2 = readRaw(w.raw, { openSync: () => 7, fstatSync: () => ({ isFile: () => true, size: 10 }), readSync: () => 0, closeSync: () => { closes++; } });
    assert.equal(r2.out, '');            // short read: only what was read is returned
    assert.equal(closes, 4);             // all four files closed
  } finally { rm(w.base); }
});

// A fake fs that serves named files from memory, honours the offset, position and length of every read, and hands back at most `chunk` bytes per call (Quality p/119, #6766 survivors in readText).
function memFs(files, { chunk = 3, dir = [] } = {}) {
  const calls = []; const open = new Map(); let next = 100;
  return {
    calls,
    openSync: (f, flag) => { calls.push(['open', path.basename(f), flag]); const key = path.basename(f); if (!(key in files) && !dir.includes(key)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); const fd = next++; open.set(fd, key); return fd; },
    fstatSync: (fd) => { calls.push(['fstat']); const key = open.get(fd); const isDir = dir.includes(key); return { isFile: () => !isDir, size: isDir ? 0 : Buffer.byteLength(files[key]) }; },
    readSync: (fd, buf, off, len, pos) => { calls.push(['read', off, len, pos]); const src = Buffer.from(files[open.get(fd)]); const n = Math.min(chunk, len, Math.max(0, src.length - pos)); src.copy(buf, off, pos, pos + n); return n; },
    closeSync: (fd) => { calls.push(['close']); open.delete(fd); },
  };
}

test('readRaw reads a 20-byte file whole through 3-byte reads: offset, position and length advance together, and the call order is open, fstat, reads, close', () => {
  const body = 'abcdefghijklmnopqrst'; // 20 bytes
  const fsx = memFs({ 'notes.txt': body }, { chunk: 3 });
  const r = readRaw('/raw', fsx);
  assert.equal(r.notes, body);
  const mine = fsx.calls.filter((c) => c[0] !== 'open' || c[1] === 'notes.txt');
  const seq = []; let inNotes = false; // only the notes.txt descriptor's own calls
  for (const c of fsx.calls) { if (c[0] === 'open') inNotes = c[1] === 'notes.txt'; if (inNotes) seq.push(c); if (c[0] === 'close') inNotes = false; }
  assert.ok(mine.length > 0);
  assert.deepEqual(seq.map((c) => c[0]), ['open', 'fstat', 'read', 'read', 'read', 'read', 'read', 'read', 'read', 'close']); // 20 bytes / 3 = 7 reads
  assert.deepEqual(seq.filter((c) => c[0] === 'read').map((c) => c.slice(1)), [[0, 20, 0], [3, 17, 3], [6, 14, 6], [9, 11, 9], [12, 8, 12], [15, 5, 15], [18, 2, 18]]);
  assert.equal(seq[0][2], 'r'); // the open flag is exactly 'r' (r+ would open for writing)
});

test('readRaw: a directory is never read (isFile false returns null before any readSync), and the descriptor is still closed', () => {
  const fsx = memFs({}, { dir: ['verify.out'] });
  const r = readRaw('/raw', fsx);
  assert.equal(r.out, null);
  assert.equal(fsx.calls.filter((c) => c[0] === 'read').length, 0);
  assert.deepEqual(fsx.calls.filter((c) => c[0] !== 'open').map((c) => c[0]), ['fstat', 'close']); // the other three files do not exist: their opens throw, nothing else is called
});

test('readRaw: a file exactly at the cap is read, one byte over is refused (notes cap, MAX_NOTES_BYTES)', () => {
  const at = 'n'.repeat(MAX_NOTES_BYTES); const over = 'n'.repeat(MAX_NOTES_BYTES + 1);
  assert.equal(readRaw('/raw', memFs({ 'notes.txt': at }, { chunk: 1 << 20 })).notes, at);
  const f = memFs({ 'notes.txt': over }, { chunk: 1 << 20 });
  assert.equal(readRaw('/raw', f).notes, '');
  assert.equal(f.calls.filter((c) => c[0] === 'read').length, 0); // refused before any read
});

test('readRaw opens every file read-only: the flag of every openSync call is exactly r', () => {
  const fsx = memFs({ 'verify.out': 'x', 'verify.exit': '0', 'meta.json': '{}', 'notes.txt': 'n' });
  readRaw('/raw', fsx);
  const flags = fsx.calls.filter((c) => c[0] === 'open').map((c) => c[2]);
  assert.equal(flags.length, 4); assert.deepEqual([...new Set(flags)], ['r']);
});

// ---- t/2050: per-packet check names and the exit code ----
test('t/2050 checkNameFor: the label/synchronize run keeps the stable name; a dispatch posts `mutation-gate / <packet basename>`; a missing or odd packet falls back to the stable name', () => {
  assert.equal(checkNameFor('pull_request', 'ops/a.mutation-packet.json'), 'mutation-gate');
  assert.equal(checkNameFor('pull_request', ''), 'mutation-gate');
  assert.equal(checkNameFor('workflow_dispatch', 'ops/sub/a.mutation-packet.json'), 'mutation-gate / a.mutation-packet.json');
  assert.equal(checkNameFor('workflow_dispatch', 'a.json'), 'mutation-gate / a.json');
  assert.equal(checkNameFor('workflow_dispatch', 'ops' + String.fromCharCode(92) + 'b.json'), 'mutation-gate / b.json', 'a backslash path too');
  for (const bad of ['', undefined, null, 5, 'ops/', '/']) assert.equal(checkNameFor('workflow_dispatch', bad), 'mutation-gate', JSON.stringify(bad));
  assert.equal(checkNameFor('workflow_dispatch', 'ops/a b;$(x).json'), 'mutation-gate / abx.json', 'only a safe character set survives');
  assert.ok(checkNameFor('workflow_dispatch', 'x'.repeat(300) + '.json').length <= 'mutation-gate / '.length + 100);
  assert.notEqual(checkNameFor('workflow_dispatch', 'ops/a.json'), checkNameFor('workflow_dispatch', 'ops/b.json'));
});

test('t/2050: the posted check carries the per-packet name for a dispatch and the stable name for the label run; two packets of one PR post two different names', () => {
  const w = world(); try {
    const names = [];
    for (const [ev, pk] of [['pull_request', undefined], ['workflow_dispatch', 'ops/a.mutation-packet.json'], ['workflow_dispatch', 'ops/b.mutation-packet.json']]) {
      const g = ghFake(); assert.equal(run({ ...env(w), EVENT_NAME: ev, PACKET: pk }, { gh: g.gh, ...quiet }), 0);
      names.push(g.posted()[0].name);
    }
    assert.deepEqual(names, ['mutation-gate', 'mutation-gate / a.mutation-packet.json', 'mutation-gate / b.mutation-packet.json']);
  } finally { rm(w.base); }
});

test('t/2050: the exit code is the verdict: success 0, neutral (moved head) 0, failure 1, a check that cannot be posted 1; and the check is posted and the artifact written BEFORE a failing exit', () => {
  const ok = world(); const bad = world({ out: 'FAIL mutation=2/9 (22%) valid=9', exit: '1' });
  try {
    const g1 = ghFake(); assert.equal(run(env(ok), { gh: g1.gh, ...quiet }), 0); assert.equal(g1.posted()[0].conclusion, 'success');
    const g2 = ghFake({ head: H2 }); assert.equal(run(env(ok), { gh: g2.gh, ...quiet }), 0); assert.equal(g2.posted()[0].conclusion, 'neutral');
    const g3 = ghFake(); assert.equal(run(env(bad), { gh: g3.gh, ...quiet }), 1);
    assert.equal(g3.posted()[0].conclusion, 'failure', 'posted before the exit');
    const art = JSON.parse(fs.readFileSync(path.join(bad.outDir, 'verdict.json'), 'utf8')); assert.equal(art.conclusion, 'failure'); assert.equal(art.head_sha, H1);
    assert.equal(fs.existsSync(path.join(bad.outDir, 'survivors.json')), true, 'the artifact is written before the exit');
    const g4 = ghFake({ failPost: true }); assert.equal(run(env(ok), { gh: g4.gh, ...quiet }), 1);
  } finally { rm(ok.base); rm(bad.base); }
});

test('t/2045: a cancelled run (nothing in the raw dir) posts NEUTRAL "SUPERSEDED" on the old head when the PR head moved, and still a FAILURE when it did not', () => {
  const emptyRaw = fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-empty-')); const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-out-'));
  try {
    const mk = (head) => ({ REPO: 'o/r', PR: '12', HEAD_START: H1, TOOLING_CHANGED: 'false', RAW_DIR: emptyRaw, OUT_DIR: out, RUN_URL: 'https://example.invalid/run/1', _head: head });
    const moved = ghFake({ head: H2 });
    assert.equal(run(mk(H2), { gh: moved.gh, ...quiet }), 0);
    const p1 = moved.posted()[0];
    assert.equal(p1.conclusion, 'neutral'); assert.match(p1.output.title, /SUPERSEDED/); assert.equal(p1.head_sha, H1);
    const same = ghFake({ head: H1 });
    assert.equal(run(mk(H1), { gh: same.gh, ...quiet }), 1, 'an unmoved head with no account is a FAILURE verdict: the run exits 1 after posting (t/2050)');
    assert.equal(same.posted()[0].conclusion, 'failure'); assert.match(same.posted()[0].output.title, /packet was not found/);
    const unread = ghFake({ failRead: true });
    run(mk(H1), { gh: unread.gh, ...quiet });
    assert.equal(unread.posted()[0].conclusion, 'failure');
  } finally { rm(emptyRaw); rm(out); }
});

test('t/2045: factsFrom marks noAccount only when out, exit code AND meta are ALL missing (any one present is a partial account, not a cancellation)', () => {
  const mk = (over) => factsFrom({ out: null, exitCode: null, meta: null, notes: '', ...over }, H1, H2, 'false').facts.noAccount;
  assert.equal(mk({}), true);
  assert.equal(mk({ out: OUT }), false);
  assert.equal(mk({ exitCode: 0 }), false);
  assert.equal(mk({ meta: { packetFound: false } }), false);
  assert.equal(mk({ out: OUT, exitCode: 0, meta: { packetFound: true } }), false);
});
