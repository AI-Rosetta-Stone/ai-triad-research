// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/391 (TL p/9#81): a scoped merge_group CI. Pins the three conditions:
//   1. fail-safe: every failure to judge the batch means the FULL suite (ci-merge-group-scope.sh);
//   2. ci-gate accepts a skipped gated job on merge_group only on a positive filter verdict;
//   3. (ci-nightly-alert.yml) structure only; its behaviour is a plain issue open/close.
// Run: node --test operations/devops/ci-merge-group-scope.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const SCRIPT = path.join(here, 'ci-merge-group-scope.sh');
const CI = readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');

function bashPath() {
  for (const p of ['/bin/bash', '/usr/bin/bash', 'C:\\Program Files\\Git\\bin\\bash.exe']) if (existsSync(p)) return p;
  try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', ['bash'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return null; }
}
const BASH = bashPath();
const skip = !BASH && 'no bash';

// ── 1. the scope script in a scratch repo ──
function repo() {
  const d = mkdtempSync(path.join(tmpdir(), 't391-'));
  const git = (...a) => execFileSync('git', ['-C', d, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid'); git('config', 'user.name', 't'); git('config', 'core.autocrlf', 'false');
  const commit = (files) => {
    for (const [f, c] of Object.entries(files)) { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), c); git('add', '--', f); }
    git('commit', '-q', '-m', 'c');
    return git('rev-parse', 'HEAD');
  };
  const base = commit({ 'README.md': 'x\n' });
  return { d, base, commit, cleanup: () => rmSync(d, { recursive: true, force: true }) };
}
function scope(cwd, base, head, outcome = 'success') {
  const outFile = path.join(cwd, '.gh-output');
  const r = spawnSync(BASH, [SCRIPT.replace(/\\/g, '/'), base, head, outcome], { cwd, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: outFile } });
  const kv = Object.fromEntries((existsSync(outFile) ? readFileSync(outFile, 'utf8') : '').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  rmSync(outFile, { force: true });
  return { code: r.status, out: r.stdout + r.stderr, ...kv };
}

test('docs-only batch: full=false (families follow the filter)', { skip }, () => {
  const r = repo();
  try {
    const head = r.commit({ 'docs/a.md': 'a\n', 'operations/devops/notes.md': 'n\n' });
    const s = scope(r.d, r.base, head);
    assert.equal(s.code, 0); assert.equal(s.full, 'false', s.out);
    assert.match(s.reason, /touches no shared code/);
  } finally { r.cleanup(); }
});

for (const f of ['lib/debate/x.ts', 'taxonomy-editor/src/server/a.ts', '.github/workflows/ci.yml', '.github/actions/a/action.yml', '.github/ci/tier-paths.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json', 'taxonomy-editor/package.json', 'lib/tsconfig.json', 'tsconfig.base.json', '.github/scripts/test-electron-matrix-membership.mjs', '.npmrc', '.nvmrc', 'eslint.config.mjs']) {
  test(`shared code ${f}: full=true`, { skip }, () => {
    const r = repo();
    try {
      const head = r.commit({ [f]: '{}\n' });
      const s = scope(r.d, r.base, head);
      assert.equal(s.full, 'true', s.out);
      assert.match(s.reason, /shared code/);
      assert.doesNotMatch(s.out, /::warning::/, 'shared code is a decision, not a fallback');
    } finally { r.cleanup(); }
  });
}

test('a batch of a docs PR plus a lib PR: the union decides, full=true', { skip }, () => {
  const r = repo();
  try {
    r.commit({ 'docs/a.md': 'a\n' });
    const head = r.commit({ 'lib/b.ts': 'b\n' });
    assert.equal(scope(r.d, r.base, head).full, 'true');
  } finally { r.cleanup(); }
});

test('FAIL-SAFE: every way the scope cannot be judged means full=true with a WARN', { skip }, () => {
  const r = repo();
  try {
    const head = r.commit({ 'docs/a.md': 'a\n' });
    const cases = {
      'filter step failed': scope(r.d, r.base, head, 'failure'),
      'filter step skipped/empty': scope(r.d, r.base, head, ''),
      'base missing': scope(r.d, '', head),
      'base malformed': scope(r.d, 'not-a-sha', head),
      'base unknown to git': scope(r.d, 'a'.repeat(40), head),
      'empty diff': scope(r.d, head, head),
    };
    for (const [name, s] of Object.entries(cases)) {
      assert.equal(s.code, 0, name);
      assert.equal(s.full, 'true', `${name}: ${s.out}`);
      assert.match(s.out, /::warning::t\/391 merge_group scope: FULL suite \(fail-safe\)/, name);
    }
  } finally { r.cleanup(); }
});

// ── 2. ci.yml wiring ──
test('ci.yml: changes runs on merge_group, diffs the batch, and never fails the job on merge_group', () => {
  assert.match(CI, /^  changes:\n(?:    #.*\n)*    if: github\.event_name == 'pull_request' \|\| github\.event_name == 'push' \|\| github\.event_name == 'merge_group'$/m);
  assert.match(CI, /if: github\.event_name == 'push' \|\| github\.event_name == 'merge_group'\n        with:\n          fetch-depth: 0/);
  assert.match(CI, /id: filter\n(?:        #.*\n)*        continue-on-error: \$\{\{ github\.event_name == 'merge_group' \}\}\n        with:\n(?:          #.*\n)*          base: \$\{\{ steps\.mgbase\.outputs\.base \}\}\n          ref: \$\{\{ github\.event\.merge_group\.head_sha \}\}/);
  assert.match(CI, /      full: \$\{\{ steps\.scope\.outputs\.full \}\}/);
  assert.match(CI, /id: scope\n        if: always\(\) && github\.event_name == 'merge_group'\n[\s\S]*?run: bash operations\/devops\/ci-merge-group-scope\.sh "\$BASE_SHA" "\$HEAD_SHA" "\$FILTER_OUTCOME"/);
});

test("ci.yml: every gated family trims on merge_group only on a positive full=='false'", () => {
  assert.doesNotMatch(CI, /github\.event_name == 'merge_group' \|\| needs\.changes/, 'a bare merge_group clause would still run everything');
  assert.doesNotMatch(CI, /'workflow_dispatch' \|\| github\.event_name == 'merge_group' \|\|/);
  // 21, not 26: verify-config, dependency-audit, debate-eval, schema-validation and schema-drift are not in
  // ci-gate's needs and no longer run on merge_group at all (see "never-gating jobs and the merge queue" in ci-gate).
  // t/704: 22. The clause moved from seven folded jobs' job-level if: to their STEP-level if: (fast-checks, advisory-checks), and bicep-aca-resources'
  // two steps each carry it. fold-checks-workflow.test.mjs pins each folded step's condition against operations/devops/fold-checks-verdict.mjs's REGISTRY.
  // t/2811: 23, the 'AI pack compatibility' job.
  assert.equal(CI.split("(github.event_name == 'merge_group' && needs.changes.outputs.full != 'false')").length - 1, 23);
});

// ── 2b. never-gating jobs skip on merge_group (t/702) ──
// The job list is read from ONE place: ci-gate's comment "never-gating jobs and the merge queue".
// Pure: takes ci.yml's text, returns { listed, problems }.
const NEVER_GATING_TERM = "always() && !cancelled() && github.event_name != 'merge_group' && ";
function jobIf(ci, job) {
  const L = ci.split('\n');
  const jobsAt = L.indexOf('jobs:');
  const s = L.findIndex((l, i) => i > jobsAt && l === `  ${job}:`);
  if (s < 0) return null;
  for (let i = s + 1; i < L.length && !/^ {2}\S/.test(L[i]); i++) {
    const m = L[i].match(/^ {4}if: (.*)$/);
    if (!m) continue;
    if (m[1] !== '>-' && m[1] !== '>') return m[1].trim();
    const parts = [];
    for (let k = i + 1; k < L.length && /^ {6}\S/.test(L[k]); k++) parts.push(L[k].trim());
    return parts.join(' ');
  }
  return '';
}
function neverGatingProblems(ci) {
  const problems = [];
  const c = ci.match(/ {4}# ── never-gating jobs and the merge queue ──\n((?: {4}#.*\n)+)/);
  if (!c) return { listed: [], problems: ['ci-gate: the "never-gating jobs and the merge queue" comment was not found'] };
  const text = c[1].replace(/^ {4}# ?/gm, '').replace(/\n/g, ' ');
  const m = text.match(/NOT in the needs above, so their result cannot hold a merge-queue batch back: ([a-z0-9, -]+)\. /);
  if (!m) return { listed: [], problems: ['ci-gate: the never-gating comment no longer carries its job list ("…batch back: a, b, c.")'] };
  const listed = m[1].split(',').map((x) => x.trim()).filter(Boolean);
  const g = ci.match(/ {2}ci-gate:\n {4}name: ci-gate\n {4}needs: \[([^\]]+)\]/);
  if (!g) return { listed, problems: ['ci-gate: its header (name, then a one-line needs list) was not found, so the never-gating jobs cannot be checked against its needs'] };
  const gateNeeds = g[1].split(',').map((x) => x.trim());
  for (const j of listed) {
    const cond = jobIf(ci, j);
    if (cond === null) { problems.push(`${j}: listed as never-gating but there is no such job in ci.yml`); continue; }
    if (!cond.startsWith(NEVER_GATING_TERM)) problems.push(`${j}: its if must start with "${NEVER_GATING_TERM.trim()}" (found: ${cond || 'no if'})`);
    if (gateNeeds.includes(j)) problems.push(`${j}: listed as never-gating but it is in ci-gate's needs`);
  }
  // The other direction: a job that excludes merge_group outright must be on the list, so the
  // comment cannot fall behind the jobs.
  const L = ci.split('\n');
  const jobsAt = L.indexOf('jobs:');
  for (let i = jobsAt + 1; i < L.length; i++) {
    const jm = L[i].match(/^ {2}([A-Za-z0-9_-]+):$/);
    if (!jm || listed.includes(jm[1])) continue;
    if ((jobIf(ci, jm[1]) ?? '').includes("github.event_name != 'merge_group'")) problems.push(`${jm[1]}: excludes merge_group but is not in ci-gate's never-gating list`);
  }
  return { listed, problems };
}

test('t/702: every never-gating job ci-gate lists skips on merge_group by the explicit term, and is not a need', () => {
  const { listed, problems } = neverGatingProblems(CI);
  assert.ok(listed.length >= 7, `expected the seven never-gating jobs, parsed ${listed.length}: ${listed.join(', ')}`);
  assert.deepEqual(problems, []);
});

test('t/702 arms: a missing term, a missing job, a job in needs, an unlisted excluder and a lost list are each reported', () => {
  const term = "github.event_name != 'merge_group' && ";
  // Arm 1b: the term removed from a single-line if.
  const oneLine = "    if: always() && !cancelled() && github.event_name != 'merge_group' && needs.changes.result != 'cancelled' && (needs.changes.result != 'success' || needs.changes.outputs.action-pins == 'true')";
  const apr = CI.indexOf('\n  action-pin-resolution:\n');
  const at = CI.indexOf(oneLine, apr);
  assert.ok(apr >= 0 && at > apr, 'fixture: action-pin-resolution\'s single-line if was not found');
  const noTermOneLine = CI.slice(0, at) + oneLine.replace(term, '') + CI.slice(at + oneLine.length);
  assert.deepEqual(neverGatingProblems(noTermOneLine).problems.map((p) => p.split(':')[0]), ['action-pin-resolution']);
  // Arm 6: ci-gate's header reshaped (a multi-line needs list): one problem line, no TypeError.
  const reshaped = CI.replace('  ci-gate:\n    name: ci-gate\n    needs: [', '  ci-gate:\n    name: ci-gate\n    needs:\n      [');
  assert.notEqual(reshaped, CI);
  assert.deepEqual(neverGatingProblems(reshaped).problems.map((p) => p.split(':')[0]), ['ci-gate']);
  // Arm 1: the pre-t/702 shape (the term removed from a folded if).
  const noTerm = CI.replace(`always() && !cancelled() &&\n      ${term}(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || needs.changes.outputs.electron == 'true')`,
    "always() && !cancelled() &&\n      (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || needs.changes.outputs.electron == 'true')");
  assert.notEqual(noTerm, CI, 'fixture: dependency-audit\'s if was not found');
  assert.deepEqual(neverGatingProblems(noTerm).problems.map((p) => p.split(':')[0]), ['dependency-audit']);
  // Arm 2: a listed job that does not exist.
  const ghost = CI.replace('schema-validation, debate-eval, action-pin-resolution.', 'schema-validation, debate-eval, action-pin-resolution, no-such-job.');
  assert.notEqual(ghost, CI);
  assert.match(neverGatingProblems(ghost).problems.join('\n'), /^no-such-job: listed as never-gating but there is no such job in ci\.yml$/m);
  // Arm 3: a listed job promoted into ci-gate's needs without leaving the list.
  const promoted = CI.replace('    needs: [changes, test-powershell,', '    needs: [changes, verify-config, test-powershell,');
  assert.notEqual(promoted, CI);
  assert.match(neverGatingProblems(promoted).problems.join('\n'), /^verify-config: listed as never-gating but it is in ci-gate's needs$/m);
  // Arm 4: a job that excludes merge_group but was dropped from the list.
  const unlisted = CI.replace('schema-validation, debate-eval, action-pin-resolution.', 'schema-validation, debate-eval.');
  assert.notEqual(unlisted, CI);
  assert.match(neverGatingProblems(unlisted).problems.join('\n'), /^action-pin-resolution: excludes merge_group but is not in ci-gate's never-gating list$/m);
  // Arm 5: the comment's list sentence reworded away.
  const lost = CI.replace('cannot hold a\n    # merge-queue batch back:', 'cannot hold a\n    # merge-queue batch back, namely');
  assert.notEqual(lost, CI);
  assert.equal(neverGatingProblems(lost).problems.length, 1);
});

// ── 3. ci-gate's merge_group skip-integrity step, run on needs fixtures ──
function integrityScript() {
  const m = CI.match(/- name: Merge-group skip integrity \(t\/391\)[\s\S]*?node -e '\n([\s\S]*?)\n {10}'\n/);
  assert.ok(m, 'ci-gate: skip-integrity step not found');
  return m[1];
}
// JOB_FAMILIES as ci-gate carries it, and as derived from each gated job's own `if:`.
const JOB_FAMILIES = JSON.parse(CI.match(/^ {10}JOB_FAMILIES: '(.*)'$/m)[1]);
function deriveFamilies() {
  const L = CI.split('\n');
  const jobsAt = L.indexOf('jobs:');
  const gateNeeds = CI.match(/ {2}ci-gate:\n {4}name: ci-gate\n {4}needs: \[([^\]]+)\]/)[1].split(',').map((x) => x.trim()).filter((x) => x !== 'changes');
  const map = {};
  for (const j of gateNeeds) {
    const s = L.findIndex((l, i) => i > jobsAt && l === `  ${j}:`);
    assert.ok(s > 0, `gated job ${j} not found`);
    let e = L.findIndex((l, i) => i > s && /^ {2}[a-z0-9_-]+:\s*$/.test(l)); if (e < 0) e = L.length;
    const ifm = L.slice(s, e).join('\n').match(/\n {4}if: (?:>-\n((?: {6}.*\n?)+)|(.*))/);
    const iff = ifm ? (ifm[1] || ifm[2] || '') : '';
    map[j] = [...new Set([...iff.matchAll(/needs\.changes\.outputs\.([a-z0-9-]+) == 'true'/g)].map((m) => m[1]))];
  }
  return map;
}
test('ci-gate JOB_FAMILIES matches every gated job\'s own filter keys (drift guard)', () => {
  assert.deepEqual(JOB_FAMILIES, deriveFamilies());
  assert.deepEqual(JOB_FAMILIES['test-powershell'], ['powershell']);
  assert.deepEqual(JOB_FAMILIES['renderer-tsc'], ['electron', 'lib']);
  assert.deepEqual(JOB_FAMILIES['workflow-lint'], [], 'an always-style job has no filter keys');
});

const POSITIVE = { powershell: 'false', electron: 'false', lib: 'false', container: 'true', 'dockerfile-scan': '[]', full: 'false' };
function gate(needs, families = JOB_FAMILIES) {
  const r = spawnSync(process.execPath, ['-e', integrityScript()], { encoding: 'utf8', env: { ...process.env, NEEDS_JSON: JSON.stringify(needs), JOB_FAMILIES: JSON.stringify(families) } });
  return { code: r.status, out: r.stdout + r.stderr };
}
test('ci-gate integrity: full=false, each skip backed by its own family = false: accepted', () => {
  const g = gate({ changes: { result: 'success', outputs: POSITIVE }, 'test-powershell': { result: 'skipped' }, 'renderer-tsc': { result: 'skipped' }, 'test-container': { result: 'success' } });
  assert.equal(g.code, 0, g.out);
  assert.match(g.out, /each skip backed by its own families = false: test-powershell\[powershell\], renderer-tsc\[electron\+lib\]/);
});
test('C1: a job skipped although ITS OWN family said true: RED (the other families being false does not help)', () => {
  const g = gate({ changes: { result: 'success', outputs: POSITIVE }, 'test-container': { result: 'skipped' } });
  assert.equal(g.code, 1, g.out);
  assert.match(g.out, /test-container \(its filter container="true" is not a positive false\)/);
});
test('C1: a multi-family job skipped while one of its families is not false: RED', () => {
  const g = gate({ changes: { result: 'success', outputs: { ...POSITIVE, lib: 'true' } }, 'renderer-tsc': { result: 'skipped' } });
  assert.equal(g.code, 1); assert.match(g.out, /renderer-tsc \(its filter lib="true"/);
});
test('C1: a job with no filter keys (always-style) skipped: RED', () => {
  const g = gate({ changes: { result: 'success', outputs: POSITIVE }, 'workflow-lint': { result: 'skipped' } });
  assert.equal(g.code, 1); assert.match(g.out, /workflow-lint \(no filter keys: it must never skip\)/);
});
test('a family output that is empty, not a positive false: RED', () => {
  const g = gate({ changes: { result: 'success', outputs: { ...POSITIVE, electron: '' } }, 'test-electron': { result: 'skipped' } });
  assert.equal(g.code, 1); assert.match(g.out, /test-electron \(its filter electron="" is not a positive false\)/);
});
test('a gated job missing from JOB_FAMILIES: RED', () => {
  const g = gate({ changes: { result: 'success', outputs: POSITIVE }, 'brand-new-job': { result: 'success' } });
  assert.equal(g.code, 1); assert.match(g.out, /gated jobs missing from JOB_FAMILIES: brand-new-job/);
});
test('ci-gate integrity: full=true (or missing) with any skipped gated job: RED', () => {
  for (const full of ['true', undefined, '']) {
    const g = gate({ changes: { result: 'success', outputs: { ...POSITIVE, full } }, 'test-powershell': { result: 'skipped' } });
    assert.equal(g.code, 1, `full=${full}`); assert.match(g.out, /full suite expected/);
  }
});
test('ci-gate integrity: full=true with nothing skipped: green', () => {
  assert.equal(gate({ changes: { result: 'success', outputs: { ...POSITIVE, full: 'true' } }, 'test-powershell': { result: 'success' } }).code, 0);
});
test('ci-gate integrity: changes did not succeed: RED whatever else', () => {
  const g = gate({ changes: { result: 'failure', outputs: {} }, 'test-powershell': { result: 'success' } });
  assert.equal(g.code, 1); assert.match(g.out, /changes is failure/);
});

test('ci-nightly-alert.yml: fires on the scheduled CI run on main only', () => {
  const y = readFileSync(path.join(root, '.github', 'workflows', 'ci-nightly-alert.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(y, /workflow_run:\n    workflows: \[CI\]\n    types: \[completed\]\n    branches: \[main\]/);
  assert.match(y, /if: github\.event\.workflow_run\.event == 'schedule'/);
  assert.match(y, /gh issue create/); assert.match(y, /gh issue close/);
});
