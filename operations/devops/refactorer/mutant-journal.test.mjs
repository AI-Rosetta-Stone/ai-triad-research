// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2406: the mutant journal. A killed mutation run leaves its mutant in the source file; the next run restores it from the journal. No real kill is needed: the KILL SEQUENCE is simulated exactly
// (journal the original, write the mutant, never restore), then recoverMutants / runMutation start.
// Run: node --test operations/devops/refactorer/mutant-journal.test.mjs

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { withMutant } from './safe-mutant-write.mjs';
import { journalDirOf, recordMutant, clearMutant, recoverMutants, sha256, pidAlive, MAX_RUN_MS, JOURNAL_DIR_NAME } from './mutant-journal.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
afterEach(() => { while (made.length) fs.rmSync(made.pop(), { recursive: true, force: true }); });

function tree() {
  const tmp = fs.mkdtempSync(path.join(here, '.t2406-tmp-'));
  made.push(tmp);
  const root = path.join(tmp, 'root'); const jdir = path.join(tmp, 'journal');
  fs.mkdirSync(root);
  const file = path.join(root, 'src.mjs');
  fs.writeFileSync(file, 'ORIGINAL\n');
  const warns = [];
  const opts = { assertWorktree: (d) => d, env: { PSModulePath: '' }, journalDir: jdir, warn: (l) => warns.push(l) };
  return { tmp, root, jdir, file, warns, opts };
}
const entries = (jdir) => (fs.existsSync(jdir) ? fs.readdirSync(jdir).filter((n) => n.endsWith('.json')) : []);
// The kill sequence: journal the original, write the mutant, die (no restore, no clear).
function killedRun(t, { original = Buffer.from('ORIGINAL\n'), mutant = Buffer.from('MUTANT\n'), pid = 999999 } = {}) {
  const real = fs.realpathSync.native(t.file);
  const id = recordMutant(t.jdir, { real, original, mutant, pid });
  fs.writeFileSync(t.file, mutant);
  return { id, real };
}
const gone = () => false;   // "the recorded pid is not alive"

test('withMutant journals the original BEFORE the mutant is written, and clears the entry after a successful restore', async () => {
  const t = tree();
  let during = null;
  const out = await withMutant(t.root, t.file, () => 'MUTANT\n', () => { during = { bytes: fs.readFileSync(t.file, 'utf8'), entries: entries(t.jdir) }; return 'ran'; }, t.opts);
  assert.equal(out, 'ran'); assert.equal(during.bytes, 'MUTANT\n'); assert.equal(during.entries.length, 1, 'one entry while the mutant is in the file');
  assert.equal(fs.readFileSync(t.file, 'utf8'), 'ORIGINAL\n'); assert.deepEqual(entries(t.jdir), [], 'cleared after the restore');
  assert.deepEqual(fs.readdirSync(t.jdir), [], 'and its original copy too');
  assert.deepEqual(t.warns, []);
});
test('the journal entry holds the real path, both hashes, the pid and a copy of the original bytes', async () => {
  const t = tree(); let entry = null; let copy = null;
  await withMutant(t.root, t.file, () => 'MUTANT\n', () => { const n = entries(t.jdir)[0]; entry = JSON.parse(fs.readFileSync(path.join(t.jdir, n), 'utf8')); copy = fs.readFileSync(path.join(t.jdir, entry.originalCopy), 'utf8'); }, t.opts);
  assert.equal(entry.real, fs.realpathSync.native(t.file)); assert.equal(entry.originalSha256, sha256(Buffer.from('ORIGINAL\n'))); assert.equal(entry.mutantSha256, sha256(Buffer.from('MUTANT\n')));
  assert.equal(entry.pid, process.pid); assert.equal(entry.version, 1); assert.equal(copy, 'ORIGINAL\n');
});
test('a THROWING run still restores and clears the entry', async () => {
  const t = tree();
  await assert.rejects(() => withMutant(t.root, t.file, () => 'MUTANT\n', () => { throw new Error('boom'); }, t.opts), /boom/);
  assert.equal(fs.readFileSync(t.file, 'utf8'), 'ORIGINAL\n'); assert.deepEqual(entries(t.jdir), []);
});

test('KILL SEQUENCE: the mutant is in the file, the run is gone: recoverMutants restores the original, prints ONE WARN naming the file and the pid, and clears the entry', () => {
  const t = tree(); const k = killedRun(t);
  assert.equal(fs.readFileSync(t.file, 'utf8'), 'MUTANT\n');
  const r = recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: gone });
  assert.deepEqual(r.map((x) => x.action), ['restored']);
  assert.equal(fs.readFileSync(t.file, 'utf8'), 'ORIGINAL\n'); assert.deepEqual(entries(t.jdir), []);
  assert.equal(t.warns.length, 1); assert.match(t.warns[0], /^WARN: mutant-journal: a killed mutation run \(pid 999999, started .*\) left its mutant in .*src\.mjs; restored the original \([0-9a-f]{12}\)$/);
  assert.equal(recoverMutants(t.jdir, t.root, { warn: (l) => t.warns.push(l), alive: gone }).length, 0, 'a second start finds nothing and prints nothing more'); assert.equal(t.warns.length, 1);
  void k;
});
test('the run died AFTER its restore but before the clear: the file is the original, so the entry is just dropped, with no WARN', () => {
  const t = tree(); killedRun(t); fs.writeFileSync(t.file, 'ORIGINAL\n');
  const r = recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: gone });
  assert.deepEqual(r.map((x) => x.action), ['clean']); assert.deepEqual(entries(t.jdir), []); assert.deepEqual(t.warns, []);
});
test('the file was EDITED since the kill (neither original nor mutant): NOT touched, a WARN names the saved original, the entry is KEPT', () => {
  const t = tree(); killedRun(t); fs.writeFileSync(t.file, 'SOMEBODY ELSE EDITED THIS\n');
  const r = recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: gone });
  assert.deepEqual(r.map((x) => x.action), ['edited']); assert.equal(fs.readFileSync(t.file, 'utf8'), 'SOMEBODY ELSE EDITED THIS\n'); assert.equal(entries(t.jdir).length, 1);
  assert.match(t.warns[0], /neither the original nor the recorded mutant.*NOT touched\. The original is saved at .*\.orig; entry kept/);
});
test('an entry whose pid is ALIVE belongs to a run in progress: skipped, nothing written, no WARN', () => {
  const t = tree(); killedRun(t, { pid: 4242 });
  const r = recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: (p) => p === 4242, self: process.pid });
  assert.deepEqual(r.map((x) => x.action), ['running']); assert.equal(fs.readFileSync(t.file, 'utf8'), 'MUTANT\n'); assert.equal(entries(t.jdir).length, 1); assert.deepEqual(t.warns, []);
});
test('a file the mutant CREATED (the original did not exist) is removed on recovery', () => {
  const t = tree(); const created = path.join(t.root, 'new.mjs');
  const real = path.join(fs.realpathSync.native(t.root), 'new.mjs');
  recordMutant(t.jdir, { real, original: null, mutant: Buffer.from('X\n'), pid: 999999 }); fs.writeFileSync(created, 'X\n');
  const r = recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: gone });
  assert.deepEqual(r.map((x) => x.action), ['removed']); assert.equal(fs.existsSync(created), false); assert.match(t.warns[0], /left a file it had created; removed /);
});
test('an entry that names a path OUTSIDE the worktree root is never written (a copied journal cannot redirect a write)', () => {
  const t = tree(); const outside = path.join(t.tmp, 'outside.txt'); fs.writeFileSync(outside, 'MUTANT\n');
  recordMutant(t.jdir, { real: fs.realpathSync.native(outside), original: Buffer.from('ORIGINAL\n'), mutant: Buffer.from('MUTANT\n'), pid: 999999 });
  const r = recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: gone });
  assert.deepEqual(r.map((x) => x.action), ['outside']); assert.equal(fs.readFileSync(outside, 'utf8'), 'MUTANT\n'); assert.match(t.warns[0], /outside .*NOT touched, entry kept/);
});
test('an unreadable entry and a tampered saved original are left for a person, never guessed at', () => {
  const t = tree(); fs.mkdirSync(t.jdir, { recursive: true }); fs.writeFileSync(path.join(t.jdir, 'bad.json'), '{ not json');
  assert.deepEqual(recoverMutants(t.jdir, t.root, { warn: (l) => t.warns.push(l), alive: gone }).map((x) => x.action), ['broken']); assert.match(t.warns[0], /bad\.json.*unreadable; left for a person/);
  const u = tree(); const k = killedRun(u); const e = JSON.parse(fs.readFileSync(path.join(u.jdir, `${k.id}.json`), 'utf8')); fs.writeFileSync(path.join(u.jdir, e.originalCopy), 'TAMPERED\n');
  assert.deepEqual(recoverMutants(u.jdir, fs.realpathSync.native(u.root), { warn: (l) => u.warns.push(l), alive: gone }).map((x) => x.action), ['edited']);
  assert.equal(fs.readFileSync(u.file, 'utf8'), 'MUTANT\n'); assert.match(u.warns[0], /does not match its recorded hash.*NOT restored/);
});
test('no journal folder at all is simply nothing to recover', () => {
  const t = tree(); assert.deepEqual(recoverMutants(path.join(t.tmp, 'never-made'), t.root, { warn: (l) => t.warns.push(l), alive: gone }), []);
});

test('SIGINT and SIGTERM during the run: the original is restored synchronously, the entry cleared, the process exit code is 130 / 143; the handlers are removed after a normal run', async () => {
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    const t = tree(); const em = new EventEmitter(); const exits = [];
    await withMutant(t.root, t.file, () => 'MUTANT\n', () => { assert.equal(em.listenerCount(sig), 1); em.emit(sig); }, { ...t.opts, signalTarget: em, exit: (c) => exits.push(c) });
    assert.deepEqual(exits, [code], sig); assert.equal(fs.readFileSync(t.file, 'utf8'), 'ORIGINAL\n'); assert.deepEqual(entries(t.jdir), []);
    assert.equal(em.listenerCount('SIGINT') + em.listenerCount('SIGTERM'), 0, 'handlers removed');
  }
  const t = tree(); const em = new EventEmitter();
  await withMutant(t.root, t.file, () => 'MUTANT\n', () => 1, { ...t.opts, signalTarget: em });
  assert.equal(em.listenerCount('SIGINT') + em.listenerCount('SIGTERM'), 0);
});
test('a signal whose restore FAILS keeps the journal entry, says so, and still exits (the next run recovers)', async () => {
  const t = tree(); const em = new EventEmitter(); const exits = []; let calls = 0;
  const assertWorktree = (d) => { calls += 1; if (calls >= 3) throw new Error('the guard refused the restore'); return d; };   // calls 1 and 2 are the guard and the write
  await withMutant(t.root, t.file, () => 'MUTANT\n', () => { em.emit('SIGTERM'); }, { ...t.opts, assertWorktree, signalTarget: em, exit: (c) => exits.push(c) }).catch(() => {});
  assert.deepEqual(exits, [143]); assert.equal(entries(t.jdir).length, 1, 'the entry stays');
  assert.match(t.warns.join('\n'), /the restore on SIGTERM failed \(.*the guard refused the restore.*\); the journal entry stays for the next run/);
});

test('without a git dir (journalDir null) the run goes ahead UNJOURNALED with a WARN that says it is not crash-safe; nothing else changes', async () => {
  const t = tree();
  await withMutant(t.root, t.file, () => 'MUTANT\n', () => 1, { ...t.opts, journalDir: null });
  assert.equal(fs.readFileSync(t.file, 'utf8'), 'ORIGINAL\n'); assert.match(t.warns[0], /^WARN: mutant-journal: no git dir for .*; this run is NOT crash-safe$/);
});
test('a journal that cannot be written is a WARN, and the mutation still runs and restores', async () => {
  const t = tree(); fs.writeFileSync(t.jdir, 'a FILE where the journal folder should be');
  await withMutant(t.root, t.file, () => 'MUTANT\n', () => 1, t.opts);
  assert.equal(fs.readFileSync(t.file, 'utf8'), 'ORIGINAL\n'); assert.match(t.warns[0], /^WARN: mutant-journal: could not journal the original of .*; this run is NOT crash-safe$/);
});

test('journalDirOf: a git dir gives <gitdir>/aitriad-mutant-journal; git failing gives null (injected runner)', () => {
  assert.equal(journalDirOf('/w', { run: () => ({ status: 0, stdout: '/repo/.git/worktrees/w\n' }) }), path.join('/repo/.git/worktrees/w', JOURNAL_DIR_NAME));
  assert.equal(journalDirOf('/w', { run: () => ({ status: 128, stdout: '' }) }), null); assert.equal(journalDirOf('/w', { run: () => ({ error: new Error('x') }) }), null);
  assert.equal(journalDirOf('/w', { run: () => ({ status: 0, stdout: '  \n' }) }), null);
});
test('clearMutant is idempotent', () => {
  const t = tree(); const id = recordMutant(t.jdir, { real: '/x', original: Buffer.from('a'), mutant: Buffer.from('b') });
  clearMutant(t.jdir, id); clearMutant(t.jdir, id); assert.deepEqual(fs.readdirSync(t.jdir), []);
});

test('exact names and arguments: the journal folder name, the git command, and an id that sorts by time', () => {
  assert.equal(JOURNAL_DIR_NAME, 'aitriad-mutant-journal');
  let seen = null;
  journalDirOf('/w', { run: (cmd, args, o) => { seen = { cmd, args, o }; return { status: 0, stdout: '/g\n' }; } });
  assert.deepEqual(seen.args, ['-C', '/w', 'rev-parse', '--absolute-git-dir']); assert.equal(seen.cmd, 'git'); assert.equal(seen.o.encoding, 'utf8');
  const t = tree(); const id = recordMutant(t.jdir, { real: '/x', original: null, mutant: Buffer.from('b'), pid: 77, now: () => 1234567 });
  assert.match(id, /^1234567-77-[0-9a-f]{8}$/); assert.equal(fs.existsSync(path.join(t.jdir, `${id}.orig`)), false, 'no copy for a file that did not exist');
  const e = JSON.parse(fs.readFileSync(path.join(t.jdir, `${id}.json`), 'utf8')); assert.equal(e.originalSha256, null); assert.equal(e.originalCopy, null); assert.equal(e.startedAt, new Date(1234567).toISOString());
});
test('pidAlive: this process is alive, an impossible pid is not, and EPERM counts as alive (a process of another user)', () => {
  assert.equal(pidAlive(process.pid), true); assert.equal(pidAlive(2 ** 22 + 12345), false);
  const real = process.kill; process.kill = () => { const e = new Error('perm'); e.code = 'EPERM'; throw e; };
  try { assert.equal(pidAlive(1), true); } finally { process.kill = real; }
});
test('recovery errors that are not "missing" are thrown, never swallowed: an unreadable journal folder, and a target that cannot be read', () => {
  const t = tree(); fs.writeFileSync(t.jdir, 'a file where the folder should be');
  assert.throws(() => recoverMutants(t.jdir, t.root, { warn() {}, alive: gone }), (e) => e.code === 'ENOTDIR' || e.code === 'EEXIST' || e.code === 'ENOENT' || /ENOTDIR/.test(String(e)));
  const u = tree(); killedRun(u); fs.rmSync(u.file, { force: true }); fs.mkdirSync(u.file);   // a DIRECTORY where the file was: reading it is EISDIR, not ENOENT
  assert.throws(() => recoverMutants(u.jdir, fs.realpathSync.native(u.root), { warn() {}, alive: gone }), (e) => e.code === 'EISDIR');
});
test('the file was DELETED since the kill (missing now): not the original and not the mutant, so it is not touched and the entry stays, with the WARN', () => {
  const t = tree(); killedRun(t); fs.rmSync(t.file);
  const r = recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: gone });
  assert.deepEqual(r.map((x) => x.action), ['edited']); assert.equal(fs.existsSync(t.file), false); assert.equal(entries(t.jdir).length, 1);
});
test('the WARN texts say what, where and who, word for word', () => {
  const t = tree(); const k = killedRun(t, { pid: 4321 });
  const e = JSON.parse(fs.readFileSync(path.join(t.jdir, `${k.id}.json`), 'utf8'));
  recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: gone });
  assert.equal(t.warns[0], `WARN: mutant-journal: a killed mutation run (pid 4321, started ${e.startedAt}) left its mutant in ${k.real}; restored the original (${e.originalSha256.slice(0, 12)})`);
  const u = tree(); fs.mkdirSync(u.jdir, { recursive: true }); fs.writeFileSync(path.join(u.jdir, 'z.json'), '{x');
  recoverMutants(u.jdir, u.root, { warn: (l) => u.warns.push(l), alive: gone });
  assert.equal(u.warns[0], `WARN: mutant-journal: z.json in ${u.jdir} is unreadable; left for a person`);
  const v = tree(); const real = fs.realpathSync.native(v.file); recordMutant(v.jdir, { real, original: Buffer.from('ORIGINAL\n'), mutant: Buffer.from('MUTANT\n'), pid: 5 });
  recoverMutants(v.jdir, path.join(v.tmp, 'elsewhere'), { warn: (l) => v.warns.push(l), alive: gone });
  assert.equal(v.warns[0], `WARN: mutant-journal: ${fs.readdirSync(v.jdir).find((n) => n.endsWith('.json')).slice(0, -5)} names ${real}, which is outside ${path.join(v.tmp, 'elsewhere')}; NOT touched, entry kept`);
});

test('the DEFAULT journal folder is the worktree git dir\'s (real git, no journalDir given): the entry is there during the run and gone after', async () => {
  const { execFileSync } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(here, '.t2406-git-')); made.push(tmp);
  const git = (...a) => execFileSync('git', ['-C', tmp, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8' });
  git('init', '-q'); fs.writeFileSync(path.join(tmp, 'a.mjs'), 'ORIGINAL\n'); git('add', '-A'); git('commit', '-q', '-m', 'x');
  const warns = []; let during = null;
  await withMutant(tmp, path.join(tmp, 'a.mjs'), () => 'MUTANT\n', () => { const d = path.join(tmp, '.git', JOURNAL_DIR_NAME); during = fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.endsWith('.json')).length : -1; }, { assertWorktree: (d) => d, env: { PSModulePath: '' }, warn: (l) => warns.push(l) });
  assert.equal(during, 1); assert.deepEqual(fs.readdirSync(path.join(tmp, '.git', JOURNAL_DIR_NAME)), []); assert.deepEqual(warns, []);
  assert.equal(git('status', '--porcelain').trim(), '', 'the journal lives in the git dir, so git status stays clean');
});
test('a signal during an UNJOURNALED run (no git dir) still restores and exits; the exact "not crash-safe" and SIGINT texts', async () => {
  const t = tree(); const em = new EventEmitter(); const exits = [];
  await withMutant(t.root, t.file, () => 'MUTANT\n', () => { em.emit('SIGINT'); }, { ...t.opts, journalDir: null, signalTarget: em, exit: (c) => exits.push(c) });
  assert.deepEqual(exits, [130]); assert.equal(fs.readFileSync(t.file, 'utf8'), 'ORIGINAL\n');
  assert.equal(t.warns[0], `WARN: mutant-journal: no git dir for ${t.root}; this run is NOT crash-safe`);
  const u = tree(); fs.writeFileSync(u.jdir, 'a FILE');
  let n = 0; const aw = (d) => { n += 1; if (n >= 3) throw new Error('refused'); return d; };
  const em2 = new EventEmitter();
  await withMutant(u.root, u.file, () => 'MUTANT\n', () => { em2.emit('SIGINT'); }, { ...u.opts, assertWorktree: aw, signalTarget: em2, exit: () => {} }).catch(() => {});
  assert.match(u.warns.join('\n'), /the restore on SIGINT failed/);
  assert.match(u.warns[0], /^WARN: mutant-journal: could not journal the original of .*src\.mjs \(.*\); this run is NOT crash-safe$/);
});

test('PID REUSE (Lead p/233#1712): an entry older than MAX_RUN_MS whose pid is "alive" (reused by an unrelated process) is restored, not skipped forever; a young entry with an alive pid is still skipped; the boundary is exclusive', () => {
  const NOW = Date.parse('2026-12-17T12:00:00Z');
  const make = (ageMs) => { const t = tree(); const real = fs.realpathSync.native(t.file); recordMutant(t.jdir, { real, original: Buffer.from('ORIGINAL\n'), mutant: Buffer.from('MUTANT\n'), pid: 4242, now: () => NOW - ageMs }); fs.writeFileSync(t.file, 'MUTANT\n'); return t; };
  const run = (t) => recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn: (l) => t.warns.push(l), alive: () => true, now: () => NOW }).map((x) => x.action);
  const old = make(MAX_RUN_MS + 1); assert.deepEqual(run(old), ['restored']); assert.equal(fs.readFileSync(old.file, 'utf8'), 'ORIGINAL\n'); assert.equal(old.warns.length, 1);
  const young = make(MAX_RUN_MS - 1); assert.deepEqual(run(young), ['running']); assert.equal(fs.readFileSync(young.file, 'utf8'), 'MUTANT\n');
  const exact = make(MAX_RUN_MS); assert.deepEqual(run(exact), ['running'], 'exactly MAX_RUN_MS is still young');
  assert.equal(MAX_RUN_MS, 6 * 60 * 60 * 1000);
});
test('an entry with an unparsable startedAt cannot show its run is young: treated as old and restored even when its pid is alive', () => {
  const t = tree(); const real = fs.realpathSync.native(t.file);
  const id = recordMutant(t.jdir, { real, original: Buffer.from('ORIGINAL\n'), mutant: Buffer.from('MUTANT\n'), pid: 4242 }); fs.writeFileSync(t.file, 'MUTANT\n');
  const jp = path.join(t.jdir, `${id}.json`); const e = JSON.parse(fs.readFileSync(jp, 'utf8')); e.startedAt = 'not a time'; fs.writeFileSync(jp, JSON.stringify(e));
  assert.deepEqual(recoverMutants(t.jdir, fs.realpathSync.native(t.root), { warn() {}, alive: () => true }).map((x) => x.action), ['restored']);
});
test('a worktree root reached through a junction or symlink is compared by its REAL path: its entries (which hold real paths) are not "outside"', (ctx) => {
  const t = tree(); const link = path.join(t.tmp, 'root-link');
  try { fs.symlinkSync(t.root, link, 'junction'); } catch (e) { ctx.skip(`cannot make a link here (${e.code})`); return; }
  killedRun(t);
  const r = recoverMutants(t.jdir, link, { warn: (l) => t.warns.push(l), alive: gone });
  assert.deepEqual(r.map((x) => x.action), ['restored']); assert.equal(fs.readFileSync(t.file, 'utf8'), 'ORIGINAL\n');
});
