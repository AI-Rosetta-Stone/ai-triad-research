// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2362 (t/2355 B; Lead p/233#1608): the mutant RUNNER, not just the helper, refuses a bad target and writes nothing. runMutation (mutation.mjs, TS/JS and PowerShell packets) now
// guards its packet file through safe-mutant-write.mjs BEFORE any test or write runs; these tests drive runMutation itself, for a TS file and a .ps1 file, with the REAL target guard.
// Only the linked-worktree check is stood in for (a scratch dir is not a worktree; worktree-guard.test.mjs covers it, and the last test here uses the real one on a nested repo).
// Scratch dirs are made INSIDE this worktree (never os.tmpdir() or C:\tmp) and removed after. No hand mutants (t/2355): a refusal is proved by what is left on disk and by the test command never running.
// Run: node --test operations/devops/refactorer/mutation-runners-refuse.test.mjs
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runMutation } from './mutation.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
afterEach(() => { while (made.length) fs.rmSync(made.pop(), { recursive: true, force: true }); });

function scratch() {
  const tmp = fs.mkdtempSync(path.join(here, '.t2362-tmp-')); made.push(tmp);
  const root = path.join(tmp, 'root'); const outside = path.join(tmp, 'outside');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  return { tmp, root, outside };
}
const TREE = (env = { PSModulePath: '' }) => ({ assertWorktree: (d) => d, env });   // stands in for the linked-worktree guard ONLY
const EXTS = [['a.mjs', 'TS/JS'], ['a.ps1', 'PowerShell']];
const packetFor = (file) => ({ id: 'p1', file, startLine: 1, endLine: 2, testCommand: 'node -e "0"' });
const harness = (root, safeWrite) => {
  const calls = [];
  const opts = { repoRoot: root, run: async (...a) => { calls.push(a); return { status: 0, out: '', timedOut: false, spawnError: null }; }, timeoutMs: 1000, safeWrite };
  return { calls, opts };
};
const REFUSED = (re) => (e) => e.actionable === true && /Nothing was written/.test(e.message) && re.test(e.message);

for (const [name, kind] of EXTS) {
  test(`runMutation (${kind}) REFUSES a packet file outside the worktree (.. escape and absolute path); nothing runs, the outside file is unchanged`, async () => {
    const s = scratch();
    const victim = path.join(s.outside, name); fs.writeFileSync(victim, 'outside file\n');
    for (const file of [`../outside/${name}`, victim]) {
      const h = harness(s.root, TREE());
      await assert.rejects(runMutation(packetFor(file), h.opts), REFUSED(/outside the worktree/));
      assert.equal(h.calls.length, 0, 'the test command never ran'); assert.equal(fs.readFileSync(victim, 'utf8'), 'outside file\n');
    }
  });

  test(`runMutation (${kind}) REFUSES a packet file under a PSModulePath entry (the Pester.ps1 incident), however the path is spelled`, async () => {
    const s = scratch();
    const mods = path.join(s.root, 'Modules'); fs.mkdirSync(path.join(mods, 'Pester'), { recursive: true });
    const target = path.join(mods, 'Pester', name); fs.writeFileSync(target, 'module code\n');
    for (const file of [path.join('Modules', 'Pester', name), target, path.join('Modules', '.', 'Pester', '..', 'Pester', name)]) {
      const h = harness(s.root, TREE({ PSModulePath: [path.join(s.tmp, 'elsewhere'), mods].join(path.delimiter) }));
      await assert.rejects(runMutation(packetFor(file), h.opts), REFUSED(/PowerShell module path entry/));
      assert.equal(h.calls.length, 0); assert.equal(fs.readFileSync(target, 'utf8'), 'module code\n');
    }
  });

  test(`runMutation (${kind}) REFUSES a node_modules file`, async () => {
    const s = scratch();
    const dep = path.join(s.root, 'node_modules', 'pkg'); fs.mkdirSync(dep, { recursive: true });
    fs.writeFileSync(path.join(dep, name), 'dependency\n');
    const h = harness(s.root, TREE());
    await assert.rejects(runMutation(packetFor(path.join('node_modules', 'pkg', name)), h.opts), REFUSED(/node_modules/));
    assert.equal(h.calls.length, 0); assert.equal(fs.readFileSync(path.join(dep, name), 'utf8'), 'dependency\n');
  });

  test(`runMutation (${kind}) REFUSES a file reached through a junction/symlink out of the tree, and a hard link to an outside file`, async (t) => {
    const s = scratch();
    const victim = path.join(s.outside, name); fs.writeFileSync(victim, 'outside file\n');
    try { fs.symlinkSync(s.outside, path.join(s.root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) { t.skip(`cannot create a link here: ${e.code}`); return; }
    const h = harness(s.root, TREE());
    await assert.rejects(runMutation(packetFor(`linked/${name}`), h.opts), REFUSED(/outside the worktree/));
    fs.linkSync(victim, path.join(s.root, `hard-${name}`));
    await assert.rejects(runMutation(packetFor(`hard-${name}`), h.opts), REFUSED(/hard links/));
    assert.equal(h.calls.length, 0); assert.equal(fs.readFileSync(victim, 'utf8'), 'outside file\n');
  });
}

test('runMutation uses the REAL worktree guard by default: a main working tree (a nested scratch repo) is refused before anything runs', async () => {
  const s = scratch();
  execFileSync('git', ['-C', s.root, 'init', '-q', '-b', 'main'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(s.root, 'a.mjs'), 'export const x = 1;\n');
  const calls = [];
  await assert.rejects(runMutation(packetFor('a.mjs'), { repoRoot: s.root, run: async () => { calls.push(1); return { status: 0, out: '' }; }, timeoutMs: 1000, safeWrite: { env: { GITHUB_ACTIONS: '', PSModulePath: '' } } }),
    (e) => e.actionable === true && /MAIN working tree/.test(e.message));
  assert.equal(calls.length, 0); assert.equal(fs.readFileSync(path.join(s.root, 'a.mjs'), 'utf8'), 'export const x = 1;\n');
});

test('static pin: no runner file writes a file by any route but safe-mutant-write.mjs (mutation.mjs none; mutation-ps.mjs only the documented os.tmpdir fallback; ps-mutants.ps1 no write cmdlet at all)', () => {
  const code = (f) => fs.readFileSync(path.join(here, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|#|\*|\/\*)/.test(l)).join('\n');
  const WRITE_JS = /\b(writeFileSync|writeFile|appendFileSync|copyFileSync|renameSync|unlinkSync|truncateSync|createWriteStream|rmSync|rmdirSync)\b/g;
  assert.deepEqual(code('mutation.mjs').match(WRITE_JS) ?? [], [], 'mutation.mjs writes only through withMutant');
  assert.deepEqual(code('mutation-ps.mjs').match(WRITE_JS) ?? [], ['writeFileSync', 'rmSync'], 'mutation-ps.mjs: the os.tmpdir fallback write and the scratch-dir cleanup, nothing else');
  assert.match(code('mutation-ps.mjs'), /safeMutantWrite\(opts\.scratchDir/, 'the scratch write goes through the helper');
  const ps = fs.readFileSync(path.join(here, 'ps-mutants.ps1'), 'utf8');
  assert.doesNotMatch(ps.replace(/^\s*#.*$/gm, ''), /\b(Set-Content|Add-Content|Out-File|Remove-Item|Copy-Item|Move-Item|New-Item|Rename-Item|Tee-Object|Export-Clixml|Export-Csv)\b|\[System\.IO\.File\]::(Write|Delete|Copy|Move|Append|Create)/i, 'ps-mutants.ps1 only reads and parses');
});
