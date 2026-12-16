// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2361 (t/2355 A): the shared safe-write helper for every mutant runner. Every refusal test checks that NOTHING was written (the file, and the file the bad
// path pointed at, are byte-identical afterwards). Scratch dirs are made INSIDE this worktree (never os.tmpdir() or a module path) and removed after; the
// worktree guard is injected, because the CI runner's checkout is a main working tree (worktree-guard.mjs has its own tests).
// Run: node --test operations/devops/refactorer/safe-mutant-write.test.mjs
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeTarget, safeMutantWrite, withMutant, restoreOriginal, isUnder, psModuleRoots, realPathOfPossiblyMissing } from './safe-mutant-write.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
afterEach(() => { while (made.length) fs.rmSync(made.pop(), { recursive: true, force: true }); });

/** A scratch tree INSIDE the worktree: <tmp>/root (the pretend worktree) and <tmp>/outside (a sibling a link can point at). */
function scratch() {
  const tmp = fs.mkdtempSync(path.join(here, '.t2361-tmp-'));
  made.push(tmp);
  const root = path.join(tmp, 'root'); const outside = path.join(tmp, 'outside');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  const file = path.join(root, 'src.ps1');
  fs.writeFileSync(file, 'original-bytes\n');
  const opts = { assertWorktree: (dir) => dir, env: { PSModulePath: '' } };
  return { tmp, root, outside, file, opts };
}
const bytes = (p) => fs.readFileSync(p, 'utf8');

test('happy path: withMutant writes the mutant, runs with the REAL path, restores the original bytes and returns the run result', async () => {
  const s = scratch();
  const seen = [];
  const out = await withMutant(s.root, 'src.ps1', (t) => t.replace('original', 'MUTANT'), async (real) => { seen.push([real, bytes(s.file)]); return 42; }, s.opts);
  assert.equal(out, 42);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][1], 'MUTANT-bytes\n', 'the run saw the mutant');
  assert.equal(path.normalize(seen[0][0]).toLowerCase(), path.normalize(fs.realpathSync.native(s.file)).toLowerCase());
  assert.equal(bytes(s.file), 'original-bytes\n', 'restored');
});

test('restore after a THROWING run: the original comes back and the run error is rethrown', async () => {
  const s = scratch();
  await assert.rejects(withMutant(s.root, 'src.ps1', () => 'broken\n', async () => { assert.equal(bytes(s.file), 'broken\n'); throw new Error('the run blew up'); }, s.opts), /the run blew up/);
  assert.equal(bytes(s.file), 'original-bytes\n');
});

test('a binary (non-UTF-8) original is restored byte for byte', async () => {
  const s = scratch();
  const bin = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0x80, 0x0d, 0x0a]);
  fs.writeFileSync(s.file, bin);
  await withMutant(s.root, 'src.ps1', () => 'x', async () => {}, s.opts);
  assert.deepEqual(fs.readFileSync(s.file), bin);
});

test('a target that did not exist is created for the run and REMOVED afterwards', async () => {
  const s = scratch();
  const fresh = path.join(s.root, 'new-file.txt');
  await withMutant(s.root, 'new-file.txt', () => 'made', async () => { assert.equal(bytes(fresh), 'made'); }, s.opts);
  assert.equal(fs.existsSync(fresh), false);
});

test('REFUSES a target outside the worktree (absolute path), writing nothing', async () => {
  const s = scratch();
  const victim = path.join(s.outside, 'Pester.ps1'); fs.writeFileSync(victim, 'user-scope module\n');
  let ran = false;
  await assert.rejects(withMutant(s.root, victim, () => 'overwritten', async () => { ran = true; }, s.opts), (e) => e.actionable === true && /outside the worktree/.test(e.message) && /Nothing was written/.test(e.message));
  assert.equal(ran, false, 'the run never started');
  assert.equal(bytes(victim), 'user-scope module\n');
  assert.throws(() => safeMutantWrite(s.root, '../outside/Pester.ps1', 'x', s.opts), /outside the worktree/, 'a .. escape');
  assert.equal(bytes(victim), 'user-scope module\n');
});

test('REFUSES a target reached through a junction/symlink that points out of the tree (links are followed), writing nothing', async (t) => {
  const s = scratch();
  const link = path.join(s.root, 'linked');
  try { fs.symlinkSync(s.outside, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) { t.skip(`cannot create a link here: ${e.code}`); return; }
  const victim = path.join(s.outside, 'victim.ps1'); fs.writeFileSync(victim, 'outside\n');
  assert.throws(() => safeMutantWrite(s.root, 'linked/victim.ps1', 'MUTANT', s.opts), (e) => e.actionable === true && /outside the worktree/.test(e.message));
  assert.equal(bytes(victim), 'outside\n');
  // a link that points INSIDE the tree is fine (control arm: the guard is about where the write lands)
  const inside = path.join(s.root, 'real-dir'); fs.mkdirSync(inside);
  const link2 = path.join(s.root, 'alias'); fs.symlinkSync(inside, link2, process.platform === 'win32' ? 'junction' : 'dir');
  safeMutantWrite(s.root, 'alias/ok.txt', 'fine', s.opts);
  assert.equal(bytes(path.join(inside, 'ok.txt')), 'fine');
});

test('REFUSES a HARD LINK to a file outside the tree (its real path is inside, but the write would change the shared inode), writing nothing; an ordinary file is still allowed', (t) => {
  const s = scratch();
  const victim = path.join(s.outside, 'Pester.ps1'); fs.writeFileSync(victim, 'user-scope module\n');
  const hard = path.join(s.root, 'hardlinked.ps1');
  try { fs.linkSync(victim, hard); } catch (e) { t.skip(`cannot create a hard link here: ${e.code}`); return; }
  assert.throws(() => safeMutantWrite(s.root, 'hardlinked.ps1', 'MUTANT', s.opts), (e) => e.actionable === true && /hard links/.test(e.message) && /Copy the file/.test(e.message));
  assert.equal(bytes(victim), 'user-scope module\n', 'the outside file is unchanged');
  assert.equal(bytes(hard), 'user-scope module\n');
  safeMutantWrite(s.root, 'src.ps1', 'ordinary file ok', s.opts);   // control: nlink 1
  assert.equal(bytes(s.file), 'ordinary file ok');
});

// Regression for #7692's CI failure (gate-self-health, mutation.test.mjs:100): the runner's PSModulePath listed /root/.local/share/powershell/Modules, which the job may not read, and realpath threw EACCES
// out of the guard. An unreadable PSModulePath ENTRY must not crash the guard; an unreadable TARGET still must (fail closed); a target under that entry (by its plain path) is still refused.
test('an UNREADABLE PSModulePath entry (EACCES) does not crash the guard; a target under it is still refused by its plain path; an unreadable TARGET still throws', () => {
  const s = scratch();
  const locked = path.join(s.tmp, 'locked-modules');
  const realpath = (p) => {
    if (isUnder(path.resolve(locked), path.resolve(p))) throw Object.assign(new Error(`EACCES: permission denied, realpath '${p}'`), { code: 'EACCES' });
    return fs.realpathSync.native(p);
  };
  const env = { PSModulePath: [locked, path.join(s.tmp, 'elsewhere')].join(path.delimiter) };
  const opts = { ...s.opts, env, realpath };
  assert.doesNotThrow(() => assertSafeTarget(s.root, 'src.ps1', opts), 'an ordinary target is fine although one entry cannot be read');
  assert.equal(safeMutantWrite(s.root, 'src.ps1', 'written', opts).toLowerCase(), fs.realpathSync.native(s.file).toLowerCase());
  assert.equal(bytes(s.file), 'written');
  // an entry INSIDE the root that cannot be read: a target under it is refused by the plain path comparison
  const inner = path.join(s.root, 'Modules'); fs.mkdirSync(inner);
  const innerFile = path.join(inner, 'Pester.ps1'); fs.writeFileSync(innerFile, 'module\n');
  const realpath2 = (p) => { if (isUnder(path.resolve(inner), path.resolve(p)) && path.resolve(p) === path.resolve(inner)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return fs.realpathSync.native(p); };
  assert.throws(() => safeMutantWrite(s.root, innerFile, 'MUTANT', { ...s.opts, env: { PSModulePath: inner }, realpath: realpath2 }), /PowerShell module path entry/);
  assert.equal(bytes(innerFile), 'module\n');
  // the target itself unreadable: fail closed, nothing written
  const lockedTarget = path.join(s.root, 'secret.ps1'); fs.writeFileSync(lockedTarget, 'x\n');
  const realpath3 = (p) => { if (path.resolve(p) === path.resolve(lockedTarget)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return fs.realpathSync.native(p); };
  assert.throws(() => safeMutantWrite(s.root, 'secret.ps1', 'MUTANT', { ...s.opts, realpath: realpath3 }), (e) => e.code === 'EACCES');
  assert.equal(bytes(lockedTarget), 'x\n');
});

test('REFUSES a target under a PSModulePath entry (the Pester.ps1 incident), case-insensitively on Windows, and not otherwise', () => {
  const s = scratch();
  const mods = path.join(s.root, 'Modules'); fs.mkdirSync(path.join(mods, 'Pester'), { recursive: true });
  const pester = path.join(mods, 'Pester', 'Pester.ps1'); fs.writeFileSync(pester, 'module\n');
  const env = { PSModulePath: [path.join(s.tmp, 'elsewhere'), mods].join(path.delimiter) };
  assert.throws(() => safeMutantWrite(s.root, pester, 'MUTANT', { ...s.opts, env }), (e) => e.actionable === true && /PowerShell module path entry/.test(e.message));
  assert.equal(bytes(pester), 'module\n');
  if (process.platform === 'win32') assert.throws(() => assertSafeTarget(s.root, pester.toUpperCase(), { ...s.opts, env: { PSModulePath: mods.toLowerCase() } }), /PowerShell module path entry/, 'case differs');
  // control: the same file with PSModulePath pointing somewhere else is allowed
  safeMutantWrite(s.root, pester, 'ok', { ...s.opts, env: { PSModulePath: path.join(s.tmp, 'elsewhere') } });
  assert.equal(bytes(pester), 'ok');
  assert.deepEqual(psModuleRoots({ PSModulePath: ` a${path.delimiter}${path.delimiter}b ` }), ['a', 'b']);
});

test('REFUSES a node_modules target (any segment, any case), writing nothing', () => {
  const s = scratch();
  const dep = path.join(s.root, 'node_modules', 'pkg'); fs.mkdirSync(dep, { recursive: true });
  const f = path.join(dep, 'index.js'); fs.writeFileSync(f, 'dep\n');
  assert.throws(() => safeMutantWrite(s.root, 'node_modules/pkg/index.js', 'M', s.opts), (e) => e.actionable === true && /node_modules/.test(e.message));
  assert.throws(() => safeMutantWrite(s.root, 'NODE_MODULES/pkg/new.js', 'M', s.opts), /node_modules/);
  assert.equal(bytes(f), 'dep\n');
  assert.equal(fs.existsSync(path.join(dep, 'new.js')), false);
});

test('the $p shadowing case: a restore that names a DIFFERENT path than the one mutated REFUSES and writes nothing to the wrong file', () => {
  const s = scratch();
  const other = path.join(s.root, 'other.ps1'); fs.writeFileSync(other, 'someone else\n');
  const mutated = assertSafeTarget(s.root, 'src.ps1', s.opts);
  fs.writeFileSync(s.file, 'MUTANT\n');
  assert.throws(() => restoreOriginal(s.root, mutated, 'other.ps1', Buffer.from('original-bytes\n'), s.opts), (e) => e.actionable === true && /would overwrite the wrong file/.test(e.message) && /NOT restored/.test(e.message));
  assert.equal(bytes(other), 'someone else\n', 'the wrong file is untouched');
  assert.equal(bytes(s.file), 'MUTANT\n', 'and the refusal says the mutated file still needs restoring');
  restoreOriginal(s.root, mutated, 'src.ps1', Buffer.from('original-bytes\n'), s.opts);   // the same path restores
  assert.equal(bytes(s.file), 'original-bytes\n');
  // the same file by a different spelling (absolute vs relative, dot segments) IS the same path
  fs.writeFileSync(s.file, 'MUTANT\n');
  restoreOriginal(s.root, mutated, path.join(s.root, '.', 'sub', '..', 'src.ps1'), Buffer.from('original-bytes\n'), s.opts);
  assert.equal(bytes(s.file), 'original-bytes\n');
});

test('the worktree guard runs first: its refusal propagates, nothing is written and nothing runs', async () => {
  const s = scratch();
  const refusing = { ...s.opts, assertWorktree: () => { throw Object.assign(new Error('Goal: x\nProblem: MAIN working tree'), { actionable: true }); } };
  let ran = false;
  await assert.rejects(withMutant(s.root, 'src.ps1', () => 'M', async () => { ran = true; }, refusing), /MAIN working tree/);
  assert.equal(ran, false); assert.equal(bytes(s.file), 'original-bytes\n');
});

test('mutate() must return a string (a Buffer or undefined would write garbage); nothing is written', async () => {
  const s = scratch();
  await assert.rejects(withMutant(s.root, 'src.ps1', () => undefined, async () => {}, s.opts), /mutate\(\) must return the mutated text as a string/);
  assert.equal(bytes(s.file), 'original-bytes\n');
});

test('small pure helpers: isUnder (sibling prefixes are not children) and realPathOfPossiblyMissing (a missing tail keeps the real parent)', () => {
  const base = path.resolve(here, 'a');
  assert.equal(isUnder(base, path.join(base, 'b', 'c')), true);
  assert.equal(isUnder(base, base), true);
  assert.equal(isUnder(base, base + '-evil'), false, '/a-evil is not under /a');
  assert.equal(isUnder(base, path.resolve(base, '..')), false);
  const s = scratch();
  assert.equal(realPathOfPossiblyMissing(path.join(s.root, 'no', 'such', 'file.txt')).toLowerCase(), path.join(fs.realpathSync.native(s.root), 'no', 'such', 'file.txt').toLowerCase());
});
