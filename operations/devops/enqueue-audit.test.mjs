// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1916: enqueue-pr appends one audit line per run (who, which head, what result) and the audit never changes the outcome.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PARENT_MAX, auditFile, auditRecordOf, appendAudit, maskSecrets, parentText, parentCommandOf, windowsPowerShell, recordEnqueueRun,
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
  assert.equal(maskSecrets('run --token abc123 now'), 'run --token <redacted> now');
  assert.equal(maskSecrets('GH_TOKEN=abc123 node x'), 'GH_TOKEN=<redacted> node x');
  assert.equal(maskSecrets('curl -H "Authorization: Bearer abc.def" u'), 'curl -H "Authorization: <redacted>" u');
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
  const winEnv = { SystemRoot: 'C:\\Windows' }; // the win32 arm needs SystemRoot (t/2115); a Linux runner has none, so pin it (t/2191)
  assert.equal(parentCommandOf(99, () => '  node enqueue-pr.mjs o/r 1 \n', 'win32', winEnv), 'node enqueue-pr.mjs o/r 1');
  const seen = []; parentCommandOf(99, (cmd, args) => { seen.push([cmd, args.join(' ')]); return 'x'; }, 'linux');
  assert.deepEqual(seen, [['ps', '-o args= -p 99']]);
  assert.equal(parentCommandOf(99, () => { throw new Error('nope'); }, 'win32', winEnv), null);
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

// ---- Quality's must-pins on #6873 (p/262#233) ----
// A BARE token must be masked by the token SHAPE rule alone: the lines below have no token/secret/key/password word before the value, so the key/value rule cannot do the work.
test('must-pin: every bare token shape is masked by itself (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_) and a 19-character one too (the shared redactor, t/2115)', () => {
  for (const prefix of ['ghp', 'gho', 'ghu', 'ghs', 'ghr']) {
    const tok = `${prefix}_${'A1'.repeat(18)}`;
    assert.equal(maskSecrets(`node x.mjs ${tok} o/r`), 'node x.mjs <redacted> o/r', prefix);
    assert.equal(maskSecrets(`node x.mjs ${prefix}_${'A'.repeat(20)} o/r`), 'node x.mjs <redacted> o/r', `${prefix} at the 20-character minimum`);
    assert.equal(maskSecrets(`node x.mjs ${prefix}_${'A'.repeat(19)} o/r`), 'node x.mjs <redacted> o/r', `${prefix} of 19 characters is masked too (the hook masked any length; the shared redactor takes the stricter)`);
  }
  const pat = `github_pat_${'B2'.repeat(20)}`;
  assert.equal(maskSecrets(`node x.mjs ${pat} o/r`), 'node x.mjs <redacted> o/r');
  assert.equal(maskSecrets(`node x.mjs github_pat_${'B'.repeat(20)} o/r`), 'node x.mjs <redacted> o/r', 'github_pat_ at its 20-character minimum');
  assert.equal(maskSecrets(`node x.mjs github_pat_${'B'.repeat(19)} o/r`), 'node x.mjs <redacted> o/r');
  assert.equal(maskSecrets('x ' + `ghp_${'A1'.repeat(18)}` + ' y ' + `gho_${'C3'.repeat(18)}`), 'x <redacted> y <redacted>', 'several in one line');
});

test('must-pin: the mask runs BEFORE the 200-character cut (a token that starts at character 190 is masked whole, never cut to a short unmasked prefix)', () => {
  const tok = `ghp_${'D4'.repeat(18)}`;
  const raw = `${'a'.repeat(189)} ${tok}`;
  assert.equal(raw.indexOf(tok), 190);
  const out = parentText(raw);
  assert.ok(!out.includes('ghp_'), `no partial token survives: ${out.slice(180)}`);
  assert.ok(out.endsWith(' <redacted>'), out.slice(180));
  assert.ok(out.length <= PARENT_MAX);
});

test('must-pin: the RECORD\'s parent is the masked one (auditRecordOf masks, not only parentText)', () => {
  const secret = `ghp_${'E5'.repeat(18)}`;
  const r = auditRecordOf({ repo: 'o/r', prNumber: 1, result: { state: 'queued' }, opts: {}, env: {}, parent: `x --token ${secret}`, now: NOW });
  assert.ok(!JSON.stringify(r).includes(secret), 'the secret is nowhere in the record');
  assert.equal(r.parent, 'x --token <redacted>');
  const bare = auditRecordOf({ repo: 'o/r', prNumber: 1, result: { state: 'queued' }, opts: {}, env: {}, parent: `node y.mjs ${secret}`, now: NOW });
  assert.equal(bare.parent, 'node y.mjs <redacted>');
});

test('must-pin: a name ending in key is a credential name: --private-key, ssh_key, api-key, API_KEY (values masked, the name kept)', () => {
  assert.equal(maskSecrets('ssh --private-key abc123 host'), 'ssh --private-key <redacted> host');
  assert.equal(maskSecrets('run ssh_key=abc123 now'), 'run ssh_key=<redacted> now');
  assert.equal(maskSecrets('run api-key: abc123'), 'run api-key: <redacted>');
  assert.equal(maskSecrets('API_KEY=abc123 node x'), 'API_KEY=<redacted> node x');
  assert.equal(maskSecrets('run keyboard layout'), 'run keyboard layout', 'a word that merely CONTAINS key but does not end in it is not a credential name');
});

test('must-pin: recordEnqueueRun hands the ppid to the parent reader and the reader\'s answer lands (masked) in the record', () => {
  const seen = []; const written = [];
  const r = recordEnqueueRun({
    repo: 'o/r', prNumber: 3, result: { state: 'queued', headSha: HEAD }, opts: {}, env: {}, cwd: 'c', ppid: 4242,
    parentOf: (p) => { seen.push(p); return 'node parent.mjs --token abc123'; }, append: (x) => { written.push(x); return { ok: true }; }, warn: () => {}, now: NOW,
  });
  assert.deepEqual(seen, [4242], 'parentOf is called once, with the ppid');
  assert.equal(r.ppid, 4242);
  assert.equal(written[0].parent, 'node parent.mjs --token <redacted>');
});


test('t/2115 (Security p/275#184, #195): on Windows the parent lookup runs the ABSOLUTE powershell.exe under SystemRoot, never the bare name; an empty or relative SystemRoot skips the lookup (null, nothing run)', () => {
  const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const env = { SystemRoot: 'C:\\Windows' };
  assert.equal(windowsPowerShell(env), PS);
  const seen = [];
  assert.equal(parentCommandOf(99, (cmd) => { seen.push(cmd); return 'x'; }, 'win32', env), 'x');
  assert.deepEqual(seen, [PS]);
  assert.notEqual(seen[0], 'powershell.exe');
  for (const bad of [{}, { SystemRoot: '' }, { SystemRoot: 'Windows' }, { SystemRoot: '.\\evil' }, { SystemRoot: 42 }]) {
    let ran = 0;
    assert.equal(windowsPowerShell(bad), null, JSON.stringify(bad));
    assert.equal(parentCommandOf(99, () => { ran++; return 'x'; }, 'win32', bad), null, JSON.stringify(bad));
    assert.equal(ran, 0, 'nothing was run for ' + JSON.stringify(bad));
  }
});
