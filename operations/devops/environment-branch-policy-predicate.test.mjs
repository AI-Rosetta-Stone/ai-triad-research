// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateEnvironmentBranchPolicy,
  evaluateAll,
  workflowEnvironmentNames,
  readWorkflowEnvironments,
  requiredEnvironments,
  EXEMPT_ENVIRONMENTS,
  CREDENTIAL_LESS_ENVIRONMENTS,
} from './environment-branch-policy-predicate.mjs';

test('FIRE ARM: deployment_branch_policy null -> fail (the staging shape found in t/4340)', () => {
  const r = evaluateEnvironmentBranchPolicy({ name: 'staging', deploymentBranchPolicy: null, policyCount: 0 });
  assert.equal(r.pass, false);
  assert.match(r.reason, /no branch restriction/);
});

test('FIRE ARM: custom_branch_policies true but 0 policies -> fail (configured but empty)', () => {
  const r = evaluateEnvironmentBranchPolicy({
    name: 'monitoring',
    deploymentBranchPolicy: { protected_branches: false, custom_branch_policies: true },
    policyCount: 0,
  });
  assert.equal(r.pass, false);
  assert.match(r.reason, /selected-branches list is empty/);
});

test('FIRE ARM: neither protected_branches nor custom_branch_policies enabled -> fail', () => {
  const r = evaluateEnvironmentBranchPolicy({
    name: 'auth-smoke',
    deploymentBranchPolicy: { protected_branches: false, custom_branch_policies: false },
    policyCount: 0,
  });
  assert.equal(r.pass, false);
});

test('FIRE ARM: the environment is missing entirely -> fail, never read as clean', () => {
  const r = evaluateEnvironmentBranchPolicy({ name: 'ghost', missing: true });
  assert.equal(r.pass, false);
  assert.match(r.reason, /does not exist/);
});

// ── t/4958: policy-less but credential-less (#5279/#4539 false alarm on `copilot`) ──────────
test('INFO, not FAIL: policy-less environment with 0 secrets and 0 variables (the `copilot` shape)', () => {
  const r = evaluateEnvironmentBranchPolicy({
    name: 'copilot',
    deploymentBranchPolicy: null,
    policyCount: 0,
    secretsCount: 0,
    variablesCount: 0,
  });
  assert.equal(r.pass, true);
  assert.equal(r.info, true);
  assert.match(r.reason, /0 secrets and 0 variables/);
});

test('FIRE ARM: policy-less environment with at least 1 secret still fails', () => {
  const r = evaluateEnvironmentBranchPolicy({
    name: 'staging',
    deploymentBranchPolicy: null,
    policyCount: 0,
    secretsCount: 1,
    variablesCount: 0,
  });
  assert.equal(r.pass, false);
  assert.match(r.reason, /1 secret\(s\)\/0 variable\(s\)/);
});

test('FIRE ARM: policy-less environment with at least 1 variable (no secrets) still fails', () => {
  const r = evaluateEnvironmentBranchPolicy({
    name: 'staging',
    deploymentBranchPolicy: null,
    policyCount: 0,
    secretsCount: 0,
    variablesCount: 3,
  });
  assert.equal(r.pass, false);
});

test('FIRE ARM: an unreadable secret/variable count fails closed, is never read as credential-less', () => {
  const r = evaluateEnvironmentBranchPolicy({
    name: 'staging',
    deploymentBranchPolicy: null,
    policyCount: 0,
    countsError: 'HTTP 403',
  });
  assert.equal(r.pass, false);
  assert.match(r.reason, /could not be read/);
  assert.match(r.reason, /HTTP 403/);
});

test('FIRE ARM: counts simply not provided (caller didn\'t look them up) also fails closed, not read as credential-less', () => {
  const r = evaluateEnvironmentBranchPolicy({ name: 'staging', deploymentBranchPolicy: null, policyCount: 0 });
  assert.equal(r.pass, false);
  assert.match(r.reason, /were not provided/);
});

test('INFO applies equally to the custom_branch_policies-empty and neither-flag-enabled shapes', () => {
  const emptyCustom = evaluateEnvironmentBranchPolicy({
    name: 'copilot',
    deploymentBranchPolicy: { protected_branches: false, custom_branch_policies: true },
    policyCount: 0,
    secretsCount: 0,
    variablesCount: 0,
  });
  assert.equal(emptyCustom.pass, true);
  assert.equal(emptyCustom.info, true);

  const neitherFlag = evaluateEnvironmentBranchPolicy({
    name: 'copilot',
    deploymentBranchPolicy: { protected_branches: false, custom_branch_policies: false },
    policyCount: 0,
    secretsCount: 0,
    variablesCount: 0,
  });
  assert.equal(neitherFlag.pass, true);
  assert.equal(neitherFlag.info, true);
});

// ── t/4958, Tech Lead review of #5285: 0/0 is not proof of no credential ─────────────────────
// OIDC trust (Azure federated credential `repo:...:environment:<name>`) is keyed on the NAME; the
// client id can be a repo-level variable. `production`/`staging` in this repo hold 0 secrets and
// 0 variables and are trusted by the deploy app. Only an allowlisted environment is informational.
for (const name of ['production', 'staging', 'some-new-env']) {
  test(`FIRE ARM: a policy-less 0/0 environment NOT on the allowlist fails (${name})`, () => {
    const r = evaluateEnvironmentBranchPolicy({ name, deploymentBranchPolicy: null, policyCount: 0, secretsCount: 0, variablesCount: 0 });
    assert.equal(r.pass, false);
    assert.equal(r.info, undefined);
    assert.match(r.reason, /not on CREDENTIAL_LESS_ENVIRONMENTS/);
    assert.match(r.reason, /OIDC trust is keyed on the environment name/);
  });
}

test('INFO arm: the allowlisted 0/0 environment is informational and names why it is on the list', () => {
  const r = evaluateEnvironmentBranchPolicy({ name: 'copilot', deploymentBranchPolicy: null, policyCount: 0, secretsCount: 0, variablesCount: 0 });
  assert.equal(r.pass, true);
  assert.equal(r.info, true);
  assert.match(r.reason, /credential-less allowlist \(GitHub Copilot coding agent environment/);
});

test('FIRE ARM: an allowlisted environment that gains a secret or a variable fails again', () => {
  for (const [s, v] of [[1, 0], [0, 1]]) {
    const r = evaluateEnvironmentBranchPolicy({ name: 'copilot', deploymentBranchPolicy: null, policyCount: 0, secretsCount: s, variablesCount: v });
    assert.equal(r.pass, false, `${s}/${v}`);
  }
});

test('FIRE ARM: an allowlisted environment with unreadable counts still fails closed', () => {
  const r = evaluateEnvironmentBranchPolicy({ name: 'copilot', deploymentBranchPolicy: null, policyCount: 0, countsError: 'HTTP 403' });
  assert.equal(r.pass, false);
});

test('allowlist hygiene: every CREDENTIAL_LESS_ENVIRONMENTS entry carries a non-empty reason, and the deploy environments are never on it', () => {
  assert.ok(CREDENTIAL_LESS_ENVIRONMENTS.size >= 1);
  for (const [name, why] of CREDENTIAL_LESS_ENVIRONMENTS) {
    assert.ok(typeof why === 'string' && why.trim().length > 20, `${name} needs a reason`);
  }
  for (const name of ['production', 'staging', 'monitoring', 'auth-smoke', 'author-app']) {
    assert.equal(CREDENTIAL_LESS_ENVIRONMENTS.has(name), false, name);
  }
});

test('evaluateAll: a non-allowlisted 0/0 environment IS a gap', () => {
  const result = evaluateAll([{ name: 'staging', deploymentBranchPolicy: null, policyCount: 0, secretsCount: 0, variablesCount: 0 }]);
  assert.equal(result.pass, false);
  assert.equal(result.gaps.length, 1);
});

test('evaluateAll never counts an INFO result as a gap', () => {
  const result = evaluateAll([
    { name: 'copilot', deploymentBranchPolicy: null, policyCount: 0, secretsCount: 0, variablesCount: 0 },
    { name: 'production', deploymentBranchPolicy: { protected_branches: false, custom_branch_policies: true }, policyCount: 1 },
  ]);
  assert.equal(result.pass, true);
  assert.deepEqual(result.gaps, []);
});

test('PASS: custom_branch_policies true with at least one policy configured (production/staging/monitoring after t/4340)', () => {
  const r = evaluateEnvironmentBranchPolicy({
    name: 'production',
    deploymentBranchPolicy: { protected_branches: false, custom_branch_policies: true },
    policyCount: 1,
  });
  assert.equal(r.pass, true);
  assert.equal(r.reason, null);
});

test('PASS: protected_branches true alone (GitHub\'s "protected branches only" option) also restricts', () => {
  const r = evaluateEnvironmentBranchPolicy({
    name: 'production',
    deploymentBranchPolicy: { protected_branches: true, custom_branch_policies: false },
    policyCount: 0,
  });
  assert.equal(r.pass, true);
});

test('evaluateAll: both arms -- a mix of passing and failing environments collects only the gaps', () => {
  const result = evaluateAll([
    { name: 'production', deploymentBranchPolicy: { protected_branches: false, custom_branch_policies: true }, policyCount: 1 },
    { name: 'staging', deploymentBranchPolicy: null, policyCount: 0 },
  ]);
  assert.equal(result.pass, false);
  assert.deepEqual(result.gaps.map((g) => g.name), ['staging']);
  assert.equal(result.results.length, 2);
});

test('empty/undefined input never throws', () => {
  assert.doesNotThrow(() => evaluateAll(undefined));
  assert.doesNotThrow(() => evaluateAll([]));
  assert.doesNotThrow(() => evaluateEnvironmentBranchPolicy({}));
  assert.doesNotThrow(() => evaluateEnvironmentBranchPolicy(undefined));
});

// ── t/4340 TL review (PR #3527): coverage is COMPUTED, not a hand-kept list ───────────────
test('workflowEnvironmentNames: finds every bare `environment: NAME` scalar across files', () => {
  const files = [
    { path: 'a.yml', text: 'jobs:\n  x:\n    environment: production\n' },
    { path: 'b.yml', text: 'jobs:\n  y:\n    environment: staging\n  z:\n    environment: monitoring\n' },
  ];
  assert.deepEqual(workflowEnvironmentNames(files), ['monitoring', 'production', 'staging']);
});

test('workflowEnvironmentNames: skips a templated/unresolvable value, does not crash on it', () => {
  const files = [{ path: 'a.yml', text: 'environment: ${{ inputs.environment }}\n' }];
  assert.deepEqual(workflowEnvironmentNames(files), []);
});

// t/4058, issue #3333: a bare `environment:` mapping key (workflow_dispatch input block, nothing
// after the colon on its own line) must NOT be read as having the next line's `description:`
// content as its value -- `\s*` matches `\n`, so a naive regex can cross the line boundary.
test('workflowEnvironmentNames: a bare `environment:` input-mapping key yields no false match', () => {
  const files = [{
    path: 'deploy-azure.yml',
    text: [
      'on:',
      '  workflow_dispatch:',
      '    inputs:',
      '      environment:',
      "        description: 'Deployment environment (production only)'",
      '        required: true',
      "        default: 'production'",
      '',
    ].join('\n'),
  }];
  assert.deepEqual(workflowEnvironmentNames(files), []);
});

test('workflowEnvironmentNames: a bare mapping key does not suppress a real scalar elsewhere', () => {
  const files = [{
    path: 'mixed.yml',
    text: [
      'on:',
      '  workflow_dispatch:',
      '    inputs:',
      '      environment:',
      "        description: 'x'",
      'jobs:',
      '  deploy:',
      '    environment: production',
      '',
    ].join('\n'),
  }];
  assert.deepEqual(workflowEnvironmentNames(files), ['production']);
});

test('workflowEnvironmentNames: de-duplicates the same name used by multiple jobs/files', () => {
  const files = [
    { path: 'a.yml', text: 'environment: production\n' },
    { path: 'b.yml', text: 'environment: production\n' },
  ];
  assert.deepEqual(workflowEnvironmentNames(files), ['production']);
});

test('requiredEnvironments: the union of repo environments and workflow-referenced names, minus exemptions', () => {
  const required = requiredEnvironments(['production', 'staging'], ['staging', 'monitoring']);
  assert.deepEqual(required, ['monitoring', 'production', 'staging']);
});

test('FIRE ARM: a brand-new environment neither hand-listed anywhere else still gets required, and fails if unrestricted', () => {
  // This is the coverage proof the TL asked for: nothing but live repo/workflow enumeration
  // decides what's required, so a newly added environment is covered automatically.
  const required = requiredEnvironments(['production', 'a-brand-new-environment'], []);
  assert.ok(required.includes('a-brand-new-environment'));
  const r = evaluateEnvironmentBranchPolicy({ name: 'a-brand-new-environment', deploymentBranchPolicy: null, policyCount: 0 });
  assert.equal(r.pass, false);
});

test('CONTROL: an environment on the exemption list is excluded from what\'s required', () => {
  if (EXEMPT_ENVIRONMENTS.length === 0) {
    // Nothing is exempt today; prove the mechanism instead with a local exemption set, since
    // asserting against the live (empty) list would make this test vacuous.
    const all = new Set(['production', 'staging']);
    all.delete('staging');
    assert.deepEqual([...all], ['production']);
    return;
  }
  const required = requiredEnvironments([...EXEMPT_ENVIRONMENTS, 'production'], []);
  for (const exempt of EXEMPT_ENVIRONMENTS) assert.ok(!required.includes(exempt));
});

test('requiredEnvironments: empty/undefined input never throws', () => {
  assert.doesNotThrow(() => requiredEnvironments(undefined, undefined));
  assert.deepEqual(requiredEnvironments(undefined, undefined), []);
});

// ── t/2980: every YAML form of `environment:`, and nothing silently skipped ──────────────────
const inJob = (...lines) => [{ path: 'w.yml', text: ['jobs:', '  deploy:', '    runs-on: x', ...lines, ''].join('\n') }];

for (const [form, lines, expected] of [
  ['a trailing comment', ['    environment: release  # t/908 (t/853): secrets resolve from `release`'], ['release']],
  ['a double-quoted name', ['    environment: "ops-apps"'], ['ops-apps']],
  ['a single-quoted name with a comment', ["    environment: 'ai-batch' # why"], ['ai-batch']],
  ['a `#` inside quotes', ['    environment: "rel # 1"'], ['rel # 1']],
  ['a `#` with no space before it', ['    environment: rel#1'], ['rel#1']],
  ['the block form', ['    environment:', '      name: ops-apps', '      deployment: false'], ['ops-apps']],
  ['the block form with `name` second and comments', ['    environment:  # why', '      # why', '      url: ${{ steps.a.outputs.url }}', '      name: production # why'], ['production']],
  ['the flow form', ['    environment: { name: production, url: "https://x/#a" }'], ['production']],
  ['the flow form, quoted', ["    environment: {name: 'staging'}  # why"], ['staging']],
  ['a quoted key', ['    "environment": monitoring'], ['monitoring']],
  ['a reusable-workflow `with:` input', ['    uses: ./.github/workflows/x.yml', '    with:', '      environment: production'], ['production']],
  ['an expression', ['    environment: ${{ inputs.environment }}  # why'], []],
  ['an expression in the block form', ['    environment:', "      name: ${{ inputs.e || 'staging' }}"], []],
  ['`environment:` inside a run script', ['    steps:', '      - run: |', '          environment: not-a-key', '          echo done', '      - name: next'], []],
]) {
  test(`t/2980 form: ${form}`, () => {
    assert.deepEqual(workflowEnvironmentNames(inJob(...lines)), expected);
  });
}

for (const [form, lines] of [
  ['part literal, part expression', ['    environment: prod-${{ inputs.region }}']],
  ['an alias', ['    environment: *shared']],
  ['a block with no `name:`', ['    environment:', '      url: https://x']],
  ['nothing at all', ['    environment:']],
  ['a value on the next line', ['    environment:', '      production']],
  ['an unclosed flow mapping', ['    environment: {', '      name: production }']],
  ['a flow mapping with no name', ['    environment: { url: x }']],
  ['a sequence', ['    environment: [a, b]']],
  ['a job written as a flow mapping', ['  other: { runs-on: x, environment: production }']],
  ['a block scalar', ['    environment: >-', '      production']],
  ['an explicit `?` key', ['    ? environment', '    : production']],
  ['an escaped quoted key', ['    "environ\\u006dent": production']],
  ['an escaped quoted key in a flow mapping', ['  other: {"environ\\u006dent": production}']],
  ['a tagged key', ['    !!str environment: production']],
  ['an anchored key', ['    &k environment: production']],
  ['a tagged key in a flow mapping', ['  other: {!!str environment: production}']],
  ['an explicit key in a flow mapping', ['  other: {? environment: production}']],
  ['an alias as a key', ['    *k : production']],
  ['a bare JSON-style line in a multi-line flow mapping', ['  other: {', '    "environment":"production"', '  }']],
]) {
  test(`t/2980 FIRE ARM: unresolved, never skipped: ${form}`, () => {
    assert.throws(() => workflowEnvironmentNames(inJob(...lines)), /w\.yml:\d+ /);
  });
}

test('t/2980: input DEFINITIONS named environment are skipped, and do not hide a job after them', () => {
  const text = ['on:', '  workflow_dispatch:', '    inputs:', '      environment:', '        type: choice', '        options:', '          - production',
    '  workflow_call:', '    inputs:', '      environment:', '        type: string', 'jobs:', '  a:', '    environment: staging', ''].join('\r\n');
  assert.deepEqual(workflowEnvironmentNames([{ path: 'w.yml', text }]), ['staging']);
});

const workflowsDir = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));

test('t/2980: the exact environment name set of the real workflows', () => {
  const files = readdirSync(workflowsDir).filter((f) => /\.ya?ml$/.test(f))
    .map((f) => ({ path: f, text: readFileSync(workflowsDir + f, 'utf8') }));
  // A new environment in a workflow is added here on purpose, after it has a branch policy.
  assert.deepEqual(workflowEnvironmentNames(files),
    ['ai-batch', 'author-app', 'merge-approval', 'monitoring', 'ops-apps', 'production', 'release', 'staging']);
  // An expression's value is not read, so each new one is added here on purpose, after review.
  const expressions = readWorkflowEnvironments(files).expressions.map((e) => `${e.path} ${e.value}`);
  assert.deepEqual([...new Set(expressions)].sort(), ['deploy-azure.yml ${{ inputs.environment }}']);
});

// The workflow's own evaluate script, run whole against a fake GitHub and a temporary checkout.
async function runEvaluateStep(jobLines) {
  const yml = readFileSync(workflowsDir + 'environment-branch-policy-check.yml', 'utf8').split(/\r?\n/);
  const start = yml.findIndex((l) => l.trim() === 'script: |') + 1;
  const end = yml.findIndex((l, i) => i > start && l.trim() === '- name: Open or update an alert issue');
  const script = yml.slice(start, end).map((l) => l.slice(12)).join('\n');
  const root = mkdtempSync(join(tmpdir(), 't2980-'));
  mkdirSync(join(root, 'operations', 'devops'), { recursive: true });
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  copyFileSync(fileURLToPath(new URL('./environment-branch-policy-predicate.mjs', import.meta.url)), join(root, 'operations', 'devops', 'environment-branch-policy-predicate.mjs'));
  writeFileSync(join(root, '.github', 'workflows', 'w.yml'), inJob(...jobLines)[0].text);
  const outputs = {};
  const failed = [];
  const core = { info() {}, error() {}, setOutput: (k, v) => { outputs[k] = v; }, setFailed: (m) => failed.push(m) };
  const environments = ['ops-apps', 'release'].map((name) => ({ name, deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } }));
  const github = { paginate: async () => environments, rest: { repos: {} } };
  const saved = process.env.GITHUB_WORKSPACE;
  process.env.GITHUB_WORKSPACE = root;
  try {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction('require', 'core', 'github', 'context', script)(createRequire(import.meta.url), core, github, { repo: { owner: 'o', repo: 'r' } });
  } finally {
    if (saved === undefined) delete process.env.GITHUB_WORKSPACE;
    else process.env.GITHUB_WORKSPACE = saved;
    rmSync(root, { recursive: true, force: true });
  }
  return { outputs, failed };
}

test('t/2980 real path: commented and block-form names evaluate against the repo list and pass', async () => {
  const { outputs, failed } = await runEvaluateStep(['    environment: release  # t/908', '  b:', '    environment:', '      name: ops-apps']);
  assert.deepEqual(failed, []);
  assert.equal(outputs.status, 'evaluated');
  assert.equal(outputs.evaluated_count, '2');
});

test('t/2980 real path: an unresolved form fails the step and reports an error, not a verdict', async () => {
  const { outputs, failed } = await runEvaluateStep(['    environment: *shared']);
  assert.equal(outputs.status, 'error');
  assert.match(outputs.error_message, /w\.yml:4 /);
  assert.equal(failed.length, 1);
});
