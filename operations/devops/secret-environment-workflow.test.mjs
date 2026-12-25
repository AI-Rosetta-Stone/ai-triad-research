// t/908 (t/853 workflow half): each secret moved to a main-only environment is read ONLY inside a job that
// declares that environment, so the secret resolves from the environment (whose branch policy is main, or
// main + v* tags for `release`) and never from the repo-level store a branch push or PR could reach.
// Text-based: jobs are the 2-space-indented keys under `jobs:` (the convention every workflow here uses).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const wfDir = path.join(root, '.github', 'workflows');

const DEPLOY_ENVS = Object.freeze(['production', 'staging']);
/**
 * Secret -> the environments a job reading it may declare (Security's table, t/853#2; t/908#1; Lead p/233#426).
 * The deploy keys, and FREE_TIER_GEMINI_KEY's deploy read, resolve from production/staging.
 */
export const SECRET_ENV = Object.freeze({
  PSGALLERY_API_KEY: ['release'],
  DEPENDABOT_MERGE_APP_PRIVATE_KEY: ['ops-apps'],
  DATA_ALARM_APP_ID: ['ops-apps'],
  DATA_ALARM_APP_PRIVATE_KEY: ['ops-apps'],
  FREE_TIER_GEMINI_KEY: ['ai-batch', ...DEPLOY_ENVS],
  AI_API_KEY: ['ai-batch'],
  GEMINI_PAID_KEY: [...DEPLOY_ENVS],
  FREE_TIER_GEMINI_KEY_STAGING: [...DEPLOY_ENVS],
});

/** Reads that stay as they are, by decision (t/908#1). Keyed `file:job`; each lists the secrets it may read. */
export const EXEMPT = Object.freeze({
  // t/1000 (PI decision t/853 step 6, option a): debate-eval reads a separate low-quota CI-only key kept at repo level, not the
  // prod free-pool key. A pull_request job on a branch cannot read environment secrets, so this one stays at repo level.
  'ci.yml:debate-eval': ['CI_GEMINI_KEY'],
});

const unquote = (v) => v.replace(/^['"]|['"]$/g, '');
/**
 * PURE. { jobName: { env: string|null, deployment: string|null, text } } for a workflow's text. `environment:`
 * is read in both forms: `environment: x` and the mapping `environment:` / `name: x` / `deployment: false`.
 */
export function jobsOf(yml) {
  const lines = yml.split(/\r?\n/);
  const at = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (at < 0) return {};
  const jobs = {};
  let cur = null;
  let inEnv = false;
  for (const l of lines.slice(at + 1)) {
    if (/^\S/.test(l)) break; // next top-level key
    const m = /^  ([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) { cur = m[1]; jobs[cur] = { env: null, deployment: null, text: '' }; inEnv = false; continue; }
    if (!cur) continue;
    jobs[cur].text += `${l}\n`;
    if (/^    environment:\s*(#.*)?$/.test(l)) { inEnv = true; continue; }
    if (inEnv) {
      const k = /^      (name|deployment):\s*(.+?)\s*(#.*)?$/.exec(l);
      if (k) { jobs[cur][k[1] === 'name' ? 'env' : 'deployment'] = unquote(k[2]); continue; }
      if (/^      /.test(l) || /^\s*(#.*)?$/.test(l)) continue;
      inEnv = false;
    }
    const e = /^    environment:\s*(.+?)\s*(#.*)?$/.exec(l);
    if (e) jobs[cur].env = unquote(e[1]);
  }
  return jobs;
}

/**
 * PURE. The options of a `type: choice` input `name` under workflow_dispatch / workflow_call, or null when no
 * trigger declares it, or any trigger declares it as something other than a non-empty choice (a free string
 * could name any environment).
 */
export function choiceOptions(yml, name) {
  const lines = yml.split(/\r?\n/);
  const onAt = lines.findIndex((l) => /^on:\s*$/.test(l));
  if (onAt < 0) return null;
  let trigger = null; let inInputs = false; let cur = null; let inOptions = false;
  const seen = {}; // trigger -> { type, options }
  for (const l of lines.slice(onAt + 1)) {
    if (/^\S/.test(l)) break;
    let m;
    if ((m = /^  ([a-z_]+):/.exec(l))) { trigger = m[1]; inInputs = false; cur = null; continue; }
    if (/^    inputs:\s*$/.test(l)) { inInputs = true; cur = null; continue; }
    if (/^    \S/.test(l)) { inInputs = false; cur = null; continue; }
    if (!inInputs) continue;
    if ((m = /^      ([A-Za-z0-9_-]+):\s*$/.exec(l))) { cur = m[1] === name ? (seen[trigger] = { type: null, options: [] }) : null; inOptions = false; continue; }
    if (!cur) continue;
    if ((m = /^        type:\s*(\S+)/.exec(l))) { cur.type = m[1]; inOptions = false; continue; }
    if (/^        options:\s*$/.test(l)) { inOptions = true; continue; }
    if (inOptions && (m = /^          -\s*['"]?([^'"#\s]+)['"]?/.exec(l))) { cur.options.push(m[1]); continue; }
    if (/^        \S/.test(l)) inOptions = false;
  }
  const entries = Object.values(seen);
  if (!entries.length || entries.some((e) => e.type !== 'choice' || !e.options.length)) return null;
  return [...new Set(entries.flatMap((e) => e.options))];
}

/** PURE. The environments a job's `environment:` can resolve to: a literal, or a choice input's options; else []. */
export function resolvedEnvs(yml, env) {
  if (env == null) return [];
  const m = /^\$\{\{\s*inputs\.([A-Za-z0-9_-]+)\s*\}\}$/.exec(env);
  if (!m) return /\$\{\{/.test(env) ? [] : [env];
  return choiceOptions(yml, m[1]) ?? [];
}

/** PURE. Violations for one workflow: [{ file, job, secret, want, got }]. */
export function violations(file, yml) {
  const out = [];
  for (const [job, j] of Object.entries(jobsOf(yml))) {
    for (const [secret, want] of Object.entries(SECRET_ENV)) {
      if (!new RegExp(`secrets\\.${secret}\\b(?!_)`).test(j.text)) continue;
      const exempt = EXEMPT[`${file}:${job}`];
      if (exempt?.includes(secret)) continue;
      const envs = resolvedEnvs(yml, j.env);
      if (!envs.length || !envs.every((e) => want.includes(e))) out.push({ file, job, secret, want: want.join('|'), got: j.env });
    }
  }
  return out;
}

const workflows = readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => [f, readFileSync(path.join(wfDir, f), 'utf8')]);

test('t/908: every read of a moved secret is inside a job with the matching main-only environment', () => {
  const v = workflows.flatMap(([f, y]) => violations(f, y));
  assert.deepEqual(v, [], v.map((x) => `${x.file}:${x.job} reads ${x.secret} with environment ${x.got ?? '(none)'}, want ${x.want}`).join('\n'));
});

test('t/908: the expected jobs carry the environment (the secrets are still read there)', () => {
  const want = [
    ['release.yml', 'build-ps-module', 'release'],
    ['dequeue-on-changes-request.yml', 'dequeue', 'ops-apps'],
    ['enqueue-sweep.yml', 'sweep', 'ops-apps'],
    ['compliance-live.yml', 'situation-bdi-compliance', 'ops-apps'],
    ['evidence-index-freshness.yml', 'evidence-index-freshness', 'ops-apps'],
    ['key-pool-health.yml', 'key-pool-health', 'ai-batch'],
    ['models-drift.yml', 'models-drift', 'ai-batch'],
    ['batch-summarize.yml', 'summarize', 'ai-batch'],
    ['deploy-azure.yml', 'deploy', '${{ inputs.environment }}'],
  ];
  const byName = Object.fromEntries(workflows);
  for (const [f, job, env] of want) {
    const j = jobsOf(byName[f])[job];
    assert.ok(j, `${f}: job ${job} exists`);
    assert.equal(j.env, env, `${f}:${job}`);
    const envs = resolvedEnvs(byName[f], j.env);
    assert.ok(Object.entries(SECRET_ENV).some(([s, e]) => envs.every((x) => e.includes(x)) && new RegExp(`secrets\\.${s}\\b(?!_)`).test(j.text)), `${f}:${job} still reads a secret of its environment (else drop the environment)`);
  }
});

test('t/908 (Lead p/233#426): deploy-azure deploy resolves only to production/staging, through a choice input', () => {
  const y = Object.fromEntries(workflows)['deploy-azure.yml'];
  const envs = resolvedEnvs(y, jobsOf(y).deploy.env);
  assert.ok(envs.length > 0 && envs.every((e) => ['production', 'staging'].includes(e)), `deploy resolves to ${JSON.stringify(envs)}`);
  for (const s of ['GEMINI_PAID_KEY', 'FREE_TIER_GEMINI_KEY_STAGING', 'FREE_TIER_GEMINI_KEY']) assert.match(jobsOf(y).deploy.text, new RegExp(`secrets\\.${s}\\b(?!_)`), `deploy still reads ${s}`);
});

test('t/908 choice input: production/staging options pass; a string input, an extra option, or a non-input expression fail', () => {
  const wf = (inputs, env = '${{ inputs.environment }}') => `on:\n  workflow_dispatch:\n    inputs:\n${inputs}jobs:\n  deploy:\n    runs-on: x\n    environment: ${env}\n    steps:\n      - run: echo \${{ secrets.GEMINI_PAID_KEY }}\n`;
  const choice = (opts) => `      environment:\n        description: d\n        type: choice\n        options:\n${opts.map((o) => `          - ${o}\n`).join('')}`;
  assert.deepEqual(violations('d.yml', wf(choice(['production']))), []);
  assert.deepEqual(violations('d.yml', wf(choice(['production', 'staging']))), []);
  assert.equal(violations('d.yml', wf(choice(['production', 'dev']))).length, 1, 'an option outside production/staging');
  assert.equal(violations('d.yml', wf('      environment:\n        type: string\n')).length, 1, 'a free string input');
  assert.equal(violations('d.yml', wf(choice(['production']), '${{ github.event.inputs.environment }}')).length, 1, 'not an inputs.<name> expression');
  assert.equal(violations('d.yml', wf(choice(['production']), '${{ inputs.other }}')).length, 1, 'an undeclared input');
  // a workflow_call declaring the same input as a string poisons it, even with a choice under workflow_dispatch
  const both = `on:\n  workflow_dispatch:\n    inputs:\n${choice(['production'])}  workflow_call:\n    inputs:\n      environment:\n        type: string\njobs:\n  deploy:\n    runs-on: x\n    environment: \${{ inputs.environment }}\n    steps:\n      - run: echo \${{ secrets.GEMINI_PAID_KEY }}\n`;
  assert.equal(violations('d.yml', both).length, 1);
  assert.equal(violations('d.yml', wf(choice(['production']), 'production')).length, 0, 'a literal production is fine');
  assert.equal(violations('d.yml', wf(choice(['production']), 'ai-batch')).length, 1, 'a deploy key under ai-batch');
});

test('t/908 (Lead p/233#426): deployment: false only on the two merge-queue jobs, in the mapping form', () => {
  const on = [];
  for (const [f, y] of workflows) for (const [job, j] of Object.entries(jobsOf(y))) if (j.deployment != null) on.push(`${f}:${job}:${j.env}:${j.deployment}`);
  assert.deepEqual(on.sort(), ['dequeue-on-changes-request.yml:dequeue:ops-apps:false', 'enqueue-sweep.yml:sweep:ops-apps:false']);
});

test('t/908: no job carrying a main-only environment runs on pull_request / pull_request_target / merge_group', () => {
  for (const [f, y] of workflows) {
    const envs = Object.values(jobsOf(y)).map((j) => j.env).filter((e) => ['release', 'ops-apps', 'ai-batch'].includes(e));
    if (!envs.length) continue;
    const on = y.slice(y.search(/^on:/m), y.search(/^jobs:/m));
    assert.doesNotMatch(on, /^\s{2}(pull_request|pull_request_target|merge_group)\s*:/m, `${f} runs on a PR event but has a main-only environment`);
  }
});

/** Removes t/908's environment declarations (both forms), i.e. main before t/908. */
const strip = (y) => y
  .replace(/^    environment: (release|ops-apps|ai-batch)\b.*\n/gm, '')
  .replace(/^    environment:\s*\n      name: (release|ops-apps|ai-batch)\b.*\n(      deployment:.*\n)?/gm, '');

test('t/908 red arm: with the environment lines removed (main before t/908), each moved read is a violation', () => {
  const v = workflows.map(([f, y]) => [f, strip(y)]).flatMap(([f, y]) => violations(f, y));
  const got = [...new Set(v.map((x) => `${x.file}:${x.job}:${x.secret}`))].sort();
  assert.deepEqual(got, [
    'batch-summarize.yml:summarize:AI_API_KEY',
    'compliance-live.yml:situation-bdi-compliance:DATA_ALARM_APP_ID',
    'compliance-live.yml:situation-bdi-compliance:DATA_ALARM_APP_PRIVATE_KEY',
    'dequeue-on-changes-request.yml:dequeue:DEPENDABOT_MERGE_APP_PRIVATE_KEY',
    'enqueue-sweep.yml:sweep:DEPENDABOT_MERGE_APP_PRIVATE_KEY',
    'evidence-index-freshness.yml:evidence-index-freshness:DATA_ALARM_APP_ID',
    'evidence-index-freshness.yml:evidence-index-freshness:DATA_ALARM_APP_PRIVATE_KEY',
    'key-pool-health.yml:key-pool-health:FREE_TIER_GEMINI_KEY',
    'models-drift.yml:models-drift:FREE_TIER_GEMINI_KEY',
    'release.yml:build-ps-module:PSGALLERY_API_KEY',
  ]);
});

test('t/908 red arm: the deploy-azure environment input widened from a choice to a string is a violation for all three deploy keys', () => {
  const y = Object.fromEntries(workflows)['deploy-azure.yml'];
  const widened = y.replace(/(\n      environment:\n(?:        .*\n)*?)        type: choice\n/, '$1        type: string\n');
  assert.notEqual(widened, y, 'the mutation applied');
  const got = violations('deploy-azure.yml', widened).map((x) => `${x.job}:${x.secret}`).sort();
  assert.deepEqual(got, ['deploy:FREE_TIER_GEMINI_KEY', 'deploy:FREE_TIER_GEMINI_KEY_STAGING', 'deploy:GEMINI_PAID_KEY']);
});

test('t/908 parser: a _STAGING lookalike is its own secret; a wrong environment and an unlisted job are caught', () => {
  const y = 'on:\n  schedule: []\njobs:\n  a:\n    runs-on: x\n    environment: ai-batch\n    steps:\n      - run: echo ${{ secrets.FREE_TIER_GEMINI_KEY }}\n  b:\n    runs-on: x\n    steps:\n      - run: echo ${{ secrets.FREE_TIER_GEMINI_KEY_STAGING }}\n  c:\n    runs-on: x\n    environment: ops-apps\n    steps:\n      - run: echo ${{ secrets.AI_API_KEY }}\n  d:\n    runs-on: x\n    environment:\n      name: ai-batch\n      deployment: false\n    steps:\n      - run: echo ${{ secrets.AI_API_KEY }}\n';
  assert.deepEqual(violations('x.yml', y), [
    { file: 'x.yml', job: 'b', secret: 'FREE_TIER_GEMINI_KEY_STAGING', want: 'production|staging', got: null },
    { file: 'x.yml', job: 'c', secret: 'AI_API_KEY', want: 'ai-batch', got: 'ops-apps' },
  ]);
  assert.equal(jobsOf(y).d.env, 'ai-batch');
  assert.equal(jobsOf(y).d.deployment, 'false');
});
