// Run: node --test .githooks/mutant-lint-step.test.mjs
// t/2373: the pre-push mutant-write step. One test for the block, one for the override, and the fail-safe paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { step, safeStep, flaggedFiles, blockMessage, BLOCK_EXIT } from './mutant-lint-step.mjs';

const io = (over = {}) => {
  const errs = [];
  return { errs, env: {}, root: '/repo', exists: () => true, run: () => ({ status: 0, stdout: '', stderr: '' }), out: () => {}, err: (l) => errs.push(l), ...over };
};
const FLAG = 'FLAGGED refactorer-complex/gate/t2120-mutants.mjs mentions mutant and writes a file but does not use safe-mutant-write.mjs (t/2231, t/2355)\n  Next: ...\nFLAGGED scripts/x-mutant.ps1 mentions mutant and writes a file but does not use safe-mutant-write.mjs\n';

test('BLOCK: exit 1 from the lint blocks the push and names each file, its owner and how to clear it', () => {
  const t = io({ run: () => ({ status: 1, stdout: '', stderr: FLAG }) });
  assert.equal(step(t), BLOCK_EXIT);
  const msg = t.errs.join('\n');
  assert.match(msg, /^pre-push: BLOCKED/);
  assert.match(msg, /refactorer-complex\/gate\/t2120-mutants\.mjs\n\s+owner: run resolve-owner/);
  assert.match(msg, /scripts\/x-mutant\.ps1\n\s+owner: run resolve-owner/);
  assert.match(msg, /delete it/);
  assert.match(msg, /withMutant\(\)/);
  assert.match(msg, /lint:mutant-write-ok <reason>/);
});

test('OVERRIDE: AITRIAD_MUTANT_LINT=skip passes, never runs the lint, and the push output says it was used', () => {
  let ran = false;
  const t = io({ env: { AITRIAD_MUTANT_LINT: 'skip' }, run: () => { ran = true; return { status: 1, stderr: FLAG }; } });
  assert.equal(step(t), 0);
  assert.equal(ran, false);
  assert.match(t.errs.join('\n'), /WARN the mutant-write lint was SKIPPED by AITRIAD_MUTANT_LINT=skip/);
});

test('AITRIAD_PREPUSH=skip is not this override', () => {
  const t = io({ env: { AITRIAD_PREPUSH: 'skip' }, run: () => ({ status: 1, stdout: '', stderr: FLAG }) });
  assert.equal(step(t), BLOCK_EXIT);
});

test('a clean lint passes silently', () => {
  const t = io();
  assert.equal(step(t), 0);
  assert.deepEqual(t.errs, []);
});

test('fail-safe: lint missing, lint exit 3, or lint could not run: a visible WARN and a pass, never "clean"', () => {
  const missing = io({ exists: () => false });
  assert.equal(step(missing), 0);
  assert.match(missing.errs.join('\n'), /^pre-push: WARN mutant-write lint unavailable/);
  const three = io({ run: () => ({ status: 3, stdout: '', stderr: 'git ls-files failed' }) });
  assert.equal(step(three), 0);
  assert.match(three.errs.join('\n'), /exited 3 .*NEVER clean/);
  const crash = io({ run: () => ({ status: null, error: new Error('spawn ENOENT') }) });
  assert.equal(step(crash), 0);
  assert.match(crash.errs.join('\n'), /could not run \(spawn ENOENT\); NOT clean/);
});

test('exit 1 with no FLAGGED line is the lint crashing: a WARN with its output, not a block', () => {
  const t = io({ run: () => ({ status: 1, stdout: '', stderr: 'something odd' }) });
  assert.equal(step(t), 0);
  assert.match(t.errs.join('\n'), /WARN mutant-write lint exited 1 with no FLAGGED line .*NOT clean.*something odd/);
});

test('flaggedFiles and blockMessage: the owner is looked up with resolve-owner, never guessed from a table', () => {
  assert.deepEqual(flaggedFiles(FLAG), ['refactorer-complex/gate/t2120-mutants.mjs', 'scripts/x-mutant.ps1']);
  assert.match(blockMessage(['a.mjs']), /a\.mjs\n\s+owner: run resolve-owner/);
});

test('a crash in the step itself is a WARN and a pass, never a block (TL p/7#959)', () => {
  const t1 = io({ run: () => { throw new Error('boom'); } });
  assert.equal(safeStep(t1), 0);
  assert.match(t1.errs.join('\n'), /^pre-push: WARN the mutant-write step itself crashed \(boom\); NOT clean, not blocking/);
  const t2 = io({ exists: () => { throw new Error('fs gone'); } });
  assert.equal(safeStep(t2), 0);
  assert.equal(safeStep(io({ run: () => ({ status: 1, stdout: '', stderr: FLAG }) })), BLOCK_EXIT, 'a real flag still blocks through safeStep');
});

test('the entry point: BLOCK_EXIT is 4, never 1 (a node crash exits 1 and must not read as a flag); the skip override exits 0 with a WARN', () => {
  assert.equal(BLOCK_EXIT, 4);
  const script = fileURLToPath(new URL('./mutant-lint-step.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script], { env: { ...process.env, AITRIAD_MUTANT_LINT: 'skip' }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /SKIPPED by AITRIAD_MUTANT_LINT=skip/);
});

test('the entry point exits 4 for a flagged lint, 0 for a clean one, and 0 (WARN) when the lint crashes: the exit code pre-push keys on', () => {
  const run = (lintBody) => {
    const root = mkdtempSync(join(tmpdir(), 'mutstep-'));
    try {
      mkdirSync(join(root, '.githooks'), { recursive: true });
      mkdirSync(join(root, 'operations/devops/refactorer'), { recursive: true });
      copyFileSync(fileURLToPath(new URL('./mutant-lint-step.mjs', import.meta.url)), join(root, '.githooks/mutant-lint-step.mjs'));
      writeFileSync(join(root, 'operations/devops/refactorer/lint-mutant-writes.mjs'), lintBody);
      const env = { ...process.env }; delete env.AITRIAD_MUTANT_LINT;
      return spawnSync(process.execPath, [join(root, '.githooks/mutant-lint-step.mjs')], { env, encoding: 'utf8', timeout: 30000 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  };
  const flagged = run("console.error('FLAGGED scripts/x-mutant.ps1 mentions mutant and writes a file'); process.exit(1);");
  assert.equal(flagged.status, 4, flagged.stderr);
  assert.match(flagged.stderr, /BLOCKED a script that says "mutant"/);
  assert.equal(run('process.exit(0);').status, 0);
  const crashed = run('throw new Error("boom");');
  assert.equal(crashed.status, 0, 'a lint that crashes is a WARN and a pass, never a block');
  assert.match(crashed.stderr, /WARN/);
});
