// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2297 (Debate Engine, #7506): a camp literal added in a platform .ts file changes the WHOLE-TREE camp-literal baseline; the one test that regenerates the baseline and compares it to the
// committed file (taxonomy-editor/eslint-rules/__tests__/camp-literal-baseline-generator.test.ts) is not reached by `vitest related` on the changed file, so the hook passed what CI failed.
// pre-push-checks.sh now adds that test to the related-files run whenever the push can change the baseline. These tests run the REAL script in a scratch repo against a stub pnpm that logs the
// vitest arguments (same harness idea as pre-push-batches.test.mjs).
// Run: node --test operations/devops/pre-push-camp-baseline.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECKS = path.join(here, 'pre-push-checks.sh');
const SH = ['sh', 'C:\\Program Files\\Git\\bin\\sh.exe'].find((c) => spawnSync(c, ['-c', 'exit 0']).status === 0);
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const CAMP_TEST = 'taxonomy-editor/eslint-rules/__tests__/camp-literal-baseline-generator.test.ts';

const STUB = `#!/bin/sh
case " $* " in
  *" vitest "*) kind=vitest ;;
  *) exit 0 ;;
esac
printf '%s|%s\\n' "$kind" "$*" >> "$STUB_LOG"
exit 0
`;

/** A scratch repo whose base commit holds `baseFiles` and whose pushed commit changes/adds `changed` (relative paths). */
function pushRepo({ baseFiles = [], changed }) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't2297-'));
  const git = (...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', env: cleanEnv });
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  fs.mkdirSync(path.join(r, 'operations', 'devops'), { recursive: true });
  fs.copyFileSync(CHECKS, path.join(r, 'operations', 'devops', 'pre-push-checks.sh'));
  fs.writeFileSync(path.join(r, 'README.md'), 'scratch\n');
  for (const f of baseFiles) { fs.mkdirSync(path.dirname(path.join(r, f)), { recursive: true }); fs.writeFileSync(path.join(r, f), 'export const a = 1;\n'); }
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  for (const f of changed) { fs.mkdirSync(path.dirname(path.join(r, f)), { recursive: true }); fs.writeFileSync(path.join(r, f), 'export const a = 2;\n'); }
  git('add', '-A'); git('commit', '-q', '-m', 'change');
  for (const d of ['taxonomy-editor', 'lib', 'summary-viewer', 'workflow-app']) fs.mkdirSync(path.join(r, d, 'node_modules'), { recursive: true });
  return { r, base, head: git('rev-parse', 'HEAD').trim() };
}

function run(repo) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't2297bin-'));
  fs.writeFileSync(path.join(bin, 'pnpm'), STUB, { mode: 0o755 });
  const log = path.join(bin, 'calls.txt');
  const res = spawnSync(SH, [path.join(repo.r, 'operations/devops/pre-push-checks.sh'), repo.base, repo.head], {
    cwd: repo.r, encoding: 'utf8',
    env: { ...cleanEnv, PATH: `${bin}${path.delimiter}${process.env.PATH}`, STUB_LOG: log, AITRIAD_PREPUSH_LOCK_DIR: path.join(bin, 'lock') },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  return { res, calls, out: `${res.stdout}${res.stderr}`, bin };
}
const tsFiles = (calls) => calls.filter((c) => c.startsWith('vitest|')).flatMap((l) => l.split(/\s+/).filter((t) => t.endsWith('.ts')));
const campCount = (calls) => tsFiles(calls).filter((f) => f.endsWith('camp-literal-baseline-generator.test.ts')).length;

function scenario(opts, check) {
  const repo = pushRepo(opts);
  const { res, calls, out, bin } = run(repo);
  try { assert.equal(res.status, 0, out.slice(-1500)); check({ calls, out, files: tsFiles(calls) }); }
  finally { fs.rmSync(repo.r, { recursive: true, force: true }); fs.rmSync(bin, { recursive: true, force: true }); }
}
const skip = !SH && 'needs sh';

test('t/2297: a new prompt file under lib/debate/prompts adds the camp-literal baseline test, once (the #7506 case)', { skip }, () => {
  scenario({ baseFiles: [CAMP_TEST], changed: ['lib/debate/prompts/roundTitles.ts'] }, ({ calls, files }) => {
    assert.equal(campCount(calls), 1, files.join('\n'));
    assert.ok(files.some((f) => f.endsWith('lib/debate/prompts/roundTitles.ts')), 'the changed file is still tested');
  });
});

test('t/2297: a platform .ts in each scanned area adds it (taxonomy-editor/src, summary-viewer, workflow-app, lib)', { skip }, () => {
  for (const f of ['taxonomy-editor/src/server/x.ts', 'summary-viewer/src/main/x.ts', 'workflow-app/src/main/x.ts', 'lib/topic/x.ts']) {
    scenario({ baseFiles: [CAMP_TEST], changed: [f] }, ({ calls }) => assert.equal(campCount(calls), 1, f));
  }
});

test('t/2297: the baseline, its generator, the rule and the test itself add it (once when it is itself changed)', { skip }, () => {
  for (const f of ['lib/eslint-rules/camp-literal-baseline.json', 'lib/eslint-rules/generate-camp-literal-baseline.mjs', 'lib/eslint-rules/no-camp-literal.js']) {
    scenario({ baseFiles: [CAMP_TEST], changed: [f] }, ({ calls }) => assert.equal(campCount(calls), 1, f));
  }
  scenario({ baseFiles: [CAMP_TEST], changed: [CAMP_TEST] }, ({ calls }) => assert.equal(campCount(calls), 1, 'the changed test is not listed twice'));
});

test('t/2297: pushes that cannot change the baseline do not add it (docs, a test file, a fixture, a non-TS file, another area)', { skip }, () => {
  for (const f of ['docs/guide.md', 'lib/debate/__tests__/x.test.ts', 'taxonomy-editor/src/__fixtures__/x.ts', 'taxonomy-editor/src/x.json', 'operations/devops/x.ts', 'taxonomy-editor/node_modules/x/y.ts']) {
    scenario({ baseFiles: [CAMP_TEST], changed: [f] }, ({ calls }) => assert.equal(campCount(calls), 0, f));
  }
});

test('t/2297: a tree without the baseline test (a scratch or old checkout) is not given a path that does not exist', { skip }, () => {
  scenario({ baseFiles: [], changed: ['lib/debate/prompts/roundTitles.ts'] }, ({ calls }) => assert.equal(campCount(calls), 0));
});

// ---- t/2376 (TL p/143#507): the DELTA run (a pass marker from an earlier push) must also run the baseline test ----
function runWith(repo, base, head, env) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't2376bin-'));
  fs.writeFileSync(path.join(bin, 'pnpm'), STUB, { mode: 0o755 });
  const log = path.join(bin, 'calls.txt');
  const res = spawnSync(SH, [path.join(repo.r, 'operations/devops/pre-push-checks.sh'), base, head], {
    cwd: repo.r, encoding: 'utf8',
    env: { ...cleanEnv, PATH: `${bin}${path.delimiter}${process.env.PATH}`, STUB_LOG: log, AITRIAD_PREPUSH_LOCK_DIR: path.join(bin, 'lock'), ...env },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  return { res, calls, out: `${res.stdout}${res.stderr}`, bin };
}

test('t/2376: a RETRY push (delta run, pass marker present) that can change the baseline still runs the baseline test; one that cannot does not', { skip }, () => {
  const repo = pushRepo({ baseFiles: [CAMP_TEST, 'lib/debate/a.ts'], changed: ['lib/debate/a.ts'] });
  const markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2376marker-'));
  const dirs = [markerDir];
  const git = (...a) => execFileSync('git', ['-C', repo.r, ...a], { encoding: 'utf8', env: cleanEnv }).trim();
  try {
    const first = runWith(repo, repo.base, repo.head, { AITRIAD_PREPUSH_MARKER_DIR: markerDir });
    dirs.push(first.bin);
    assert.equal(first.res.status, 0, first.out.slice(-1500));
    assert.equal(campCount(first.calls), 1, 'the first (full) push runs it');
    // second push: a lib .ts changes; the marker makes it a DELTA run
    fs.mkdirSync(path.join(repo.r, 'lib/debate'), { recursive: true });
    fs.writeFileSync(path.join(repo.r, 'lib/debate/b.ts'), 'export const b = 1;\n');
    git('add', '-A'); git('commit', '-q', '-m', 'second');
    const head2 = git('rev-parse', 'HEAD');
    const second = runWith(repo, repo.head, head2, { AITRIAD_PREPUSH_MARKER_DIR: markerDir });
    dirs.push(second.bin);
    assert.equal(second.res.status, 0, second.out.slice(-1500));
    assert.match(second.out, /DELTA only/, 'it really was a delta run');
    assert.equal(campCount(second.calls), 1, `the delta run also runs the baseline test:\n${second.calls.join('\n')}`);
    assert.ok(tsFiles(second.calls).some((f) => f.endsWith('lib/debate/b.ts')), 'the changed file is still tested');
    // third push: only a doc changes: the delta stays free of it
    fs.writeFileSync(path.join(repo.r, 'README.md'), 'more\n');
    git('add', '-A'); git('commit', '-q', '-m', 'third');
    const third = runWith(repo, head2, git('rev-parse', 'HEAD'), { AITRIAD_PREPUSH_MARKER_DIR: markerDir });
    dirs.push(third.bin);
    assert.equal(third.res.status, 0, third.out.slice(-1500));
    assert.equal(campCount(third.calls), 0, 'a push that cannot change the baseline does not add it to a delta run');
  } finally { for (const d of [...dirs, repo.r]) fs.rmSync(d, { recursive: true, force: true }); }
});
