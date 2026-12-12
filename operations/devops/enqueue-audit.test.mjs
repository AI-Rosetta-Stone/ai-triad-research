// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1916: enqueue-pr appends one audit line per run (who, which head, what result) and the audit never changes the outcome.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PARENT_MAX, auditFile, auditRecordOf, appendAudit, maskSecrets, parentText, parentCommandOf, recordEnqueueRun,
} from './enqueue-audit.mjs';
import { runCli } from './enqueue-pr.mjs';

const NOW = new Date('2026-12-12T09:00:00Z');
const HEAD = 'a'.repeat(40);
const ENV = { INTERWEAVE_COLLABORATOR: 'collab-7' };
const rec = (over = {}) => auditRecordOf({ repo: 'o/r', prNumber: 42, result: { ok: true, state: 'queued', headSha: HEAD }, opts: { by: 'lead-1' }, env: ENV, cwd: 'C:/work', ppid: 1234, parent: 'node enqueue-pr.mjs o/r 42', now: NOW, ...over });

test('auditRecordOf: a successful run records time, repo, PR, head, state, --by, the collaborator env, cwd, ppid and the parent command', () => {
  assert.deepEqual(rec(), {
    at: '2026-12-12T09:00:00.000Z', repo: 'o/r', pr: 42, head: HEAD, by: 'lead-1', collaborator: 'collab-7', cwd: 'C:/work', ppid: 1234, parent: 'node enqueue-pr.mjs o/r 42',
    outcome: 'queued', state: 'queued', reason: null,
  });
  assert.equal(rec({ result: { ok: true, state: 'armed_waiting', headSha: HEAD } }).outcome, 'armed_waiting');
  assert.equal(rec({ result: { ok: true } }).outcome, 'unknown', 'a result with no state is recorded, not hidden');
});

test('auditRecordOf: a refusal (an error with a reason) is outcome refused with the reason; anything else thrown is outcome error with its first line; unknown fields are null', () => {
  const refused = rec({ result: null, err: Object.assign(new Error('x'), { reason: 'pr_conflicting' }) });
  assert.deepEqual([refused.outcome, refused.reason, refused.state, refused.head], ['refused', 'pr_conflicting', null, null]);
  const boom = rec({ result: null, err: new Error('gh: HTTP 502\nsecond line') });
  assert.deepEqual([boom.outcome, boom.reason], ['error', 'gh: HTTP 502']);
  const bare = auditRecordOf({ repo: 'o/r', prNumber: 1, result: { state: 'queued' }, opts: {}, env: {}, now: NOW });
  assert.deepEqual([bare.by, bare.collaborator, bare.head, bare.parent], [null, null, null, null]);
});

test('parentText: cut to 200 characters, one line, and credentials masked (token shapes, token=..., Authorization: Bearer ...)', () => {
  const long = `node x.mjs ${'a'.repeat(400)}`;
  assert.equal(parentText(long).length, PARENT_MAX);
  assert.equal(parentText('node\n  x.mjs\t o/r'), 'node x.mjs o/r');
  assert.equal(parentText(''), null); assert.equal(parentText(null), null); assert.equal(parentText('   '), null);
  const ghp = `ghp_${'A1'.repeat(15)}`;
  for (const secret of [ghp, `github_pat_${'B2'.repeat(20)}`]) assert.ok(!parentText(`gh --token ${secret} api`).includes(secret), secret.slice(0, 8));
  assert.equal(maskSecrets('run --token abc123 now'), 'run --token *** now');
  assert.equal(maskSecrets('GH_TOKEN=abc123 node x'), 'GH_TOKEN=*** node x');
  assert.equal(maskSecrets('curl -H "Authorization: Bearer abc.def" u'), 'curl -H "Authorization: *** u');
  assert.equal(maskSecrets('node enqueue-pr.mjs o/r 42 --by=lead-1'), 'node enqueue-pr.mjs o/r 42 --by=lead-1', 'ordinary arguments are untouched');
});

test('appendAudit: appends one JSON line per call (creating the folder), oldest first; a write failure returns {ok:false}, never throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1916-'));
  try {
    const file = path.join(dir, 'deep', 'er', 'audit.jsonl');
    assert.deepEqual(appendAudit(rec(), { file }), { ok: true });
    assert.deepEqual(appendAudit(rec({ prNumber: 43 }), { file }), { ok: true });
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => l.pr), [42, 43]);
    const r = appendAudit(rec(), { file: path.join(dir, 'x'), fsx: { mkdirSync() {}, appendFileSync() { throw new Error('EACCES: denied\nmore'); } } });
    assert.deepEqual(r, { ok: false, reason: 'EACCES: denied' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('auditFile: %LOCALAPPDATA%/aitriad/enqueue-audit.jsonl, an env override for tests, and never a world-writable scratch folder by default', () => {
  assert.equal(path.normalize(auditFile({ LOCALAPPDATA: 'C:/Users/u/AppData/Local' })), path.normalize('C:/Users/u/AppData/Local/aitriad/enqueue-audit.jsonl'));
  assert.equal(auditFile({ AITRIAD_ENQUEUE_AUDIT: '/x/y.jsonl', LOCALAPPDATA: 'C:/z' }), '/x/y.jsonl');
  assert.ok(!/(^|[\\/])tmp[\\/]/i.test(auditFile({ LOCALAPPDATA: 'C:/Users/u/AppData/Local' })));
});

test('parentCommandOf: reads the parent command line through an injected exec; any failure or a bad pid is null, never a throw', () => {
  assert.equal(parentCommandOf(99, () => '  node enqueue-pr.mjs o/r 1 \n', 'win32'), 'node enqueue-pr.mjs o/r 1');
  const seen = []; parentCommandOf(99, (cmd, args) => { seen.push([cmd, args.join(' ')]); return 'x'; }, 'linux');
  assert.deepEqual(seen, [['ps', '-o args= -p 99']]);
  assert.equal(parentCommandOf(99, () => { throw new Error('nope'); }, 'win32'), null);
  assert.equal(parentCommandOf(0, () => 'x'), null); assert.equal(parentCommandOf(NaN, () => 'x'), null); assert.equal(parentCommandOf(-3, () => 'x'), null);
  assert.equal(parentCommandOf(99, () => '   ', 'linux'), null);
});

test('recordEnqueueRun: builds, appends and returns the record; a failed append WARNs; even a throwing parent reader or append never throws', () => {
  const written = []; const warns = [];
  const r = recordEnqueueRun({ repo: 'o/r', prNumber: 42, result: { state: 'queued', headSha: HEAD }, opts: { by: 'b' }, env: ENV, cwd: 'c', ppid: 5, parentOf: () => 'p', append: (x) => { written.push(x); return { ok: true }; }, warn: (m) => warns.push(m), now: NOW });
  assert.equal(written.length, 1); assert.deepEqual(warns, []); assert.equal(r.pr, 42);
  const w2 = [];
  recordEnqueueRun({ repo: 'o/r', prNumber: 1, result: { state: 'queued' }, opts: {}, env: {}, parentOf: () => null, append: () => ({ ok: false, reason: 'disk full' }), warn: (m) => w2.push(m), now: NOW });
  assert.equal(w2.length, 1); assert.match(w2[0], /^WARN: enqueue-pr could not append its audit line \(disk full\); the enqueue's own result stands/);
  const w3 = [];
  assert.equal(recordEnqueueRun({ repo: 'o/r', prNumber: 1, result: {}, opts: {}, env: {}, parentOf: () => { throw new Error('reader broke'); }, append: () => ({ ok: true }), warn: (m) => w3.push(m), now: NOW }), null);
  assert.match(w3[0], /could not build its audit line \(reader broke\)/);
});

// ---- the CLI wiring: one line per outcome, and the audit never changes the exit code ----
const cli = async (enqueue, extra = {}) => {
  const lines = []; const errs = []; const logs = [];
  const code = await runCli('o/r', 42, { by: 'lead-1' }, { enqueue, ping: async () => {}, log: (l) => logs.push(l), error: (e) => errs.push(String(e)), audit: (a) => lines.push(a), ...extra });
  return { code, lines, errs, logs };
};

test('runCli: ONE audit call per outcome: success (queued), refusal (reason), plain error; the exit code is the enqueue\'s own', async () => {
  const ok = await cli(async () => ({ ok: true, state: 'queued', headSha: HEAD }));
  assert.equal(ok.code, 0); assert.equal(ok.lines.length, 1);
  assert.deepEqual([ok.lines[0].repo, ok.lines[0].prNumber, ok.lines[0].result.headSha, ok.lines[0].err, ok.lines[0].opts.by], ['o/r', 42, HEAD, null, 'lead-1']);
  const refused = await cli(async () => { throw Object.assign(new Error('refusing'), { reason: 'pr_conflicting' }); });
  assert.equal(refused.code, 1); assert.equal(refused.lines.length, 1); assert.equal(refused.lines[0].err.reason, 'pr_conflicting'); assert.equal(refused.lines[0].result, null);
  const boom = await cli(async () => { throw new Error('gh: HTTP 502'); });
  assert.equal(boom.code, 1); assert.equal(boom.lines.length, 1);
});

test('runCli: an audit that THROWS or WARNs does not change the exit code or the printed result; the default audit writes a real line with a real record', async () => {
  const ok = await cli(async () => ({ ok: true, state: 'queued', headSha: HEAD }), { audit: () => { throw new Error('audit broke'); } }).catch((e) => ({ threw: e }));
  assert.ok(!ok.threw, 'a throwing audit must not escape runCli');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1916b-'));
  try {
    const file = path.join(dir, 'a.jsonl');
    const prev = process.env.AITRIAD_ENQUEUE_AUDIT; process.env.AITRIAD_ENQUEUE_AUDIT = file;
    try {
      const logs = [];
      const code = await runCli('o/r', 7, { by: 'x' }, { enqueue: async () => ({ ok: true, state: 'armed_waiting', headSha: HEAD }), log: (l) => logs.push(l), error: () => {} });
      assert.equal(code, 0); assert.equal(JSON.parse(logs[0]).state, 'armed_waiting');
    } finally { if (prev === undefined) delete process.env.AITRIAD_ENQUEUE_AUDIT; else process.env.AITRIAD_ENQUEUE_AUDIT = prev; }
    const line = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    assert.deepEqual([line.repo, line.pr, line.head, line.outcome, line.by], ['o/r', 7, HEAD, 'armed_waiting', 'x']);
    assert.equal(line.cwd, process.cwd()); assert.ok(Number.isInteger(line.ppid));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
