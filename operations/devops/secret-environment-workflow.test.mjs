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

/** Secret -> the environment a job reading it must declare (Security's table, t/853#2; t/908#1). */
export const SECRET_ENV = Object.freeze({
  PSGALLERY_API_KEY: 'release',
  DEPENDABOT_MERGE_APP_PRIVATE_KEY: 'ops-apps',
  DATA_ALARM_APP_ID: 'ops-apps',
  DATA_ALARM_APP_PRIVATE_KEY: 'ops-apps',
  FREE_TIER_GEMINI_KEY: 'ai-batch',
  AI_API_KEY: 'ai-batch',
});

/** Reads that stay as they are, by decision (t/908#1). Keyed `file:job`; each lists the secrets it may read. */
export const EXEMPT = Object.freeze({
  // The PI's step-6 decision on debate-eval is pending: FREE_TIER_GEMINI_KEY stays at repo level for it.
  'ci.yml:debate-eval': ['FREE_TIER_GEMINI_KEY'],
  // deploy-azure's deploy job runs under `environment: ${{ inputs.environment }}` (production/staging), left alone.
  'deploy-azure.yml:deploy': ['FREE_TIER_GEMINI_KEY'],
});

/** PURE. { jobName: { env: string|null, text } } for a workflow's text. */
export function jobsOf(yml) {
  const lines = yml.split(/\r?\n/);
  const at = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (at < 0) return {};
  const jobs = {};
  let cur = null;
  for (const l of lines.slice(at + 1)) {
    if (/^\S/.test(l)) break; // next top-level key
    const m = /^  ([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) { cur = m[1]; jobs[cur] = { env: null, text: '' }; continue; }
    if (!cur) continue;
    jobs[cur].text += `${l}\n`;
    const e = /^    environment:\s*(.+?)\s*(#.*)?$/.exec(l);
    if (e) jobs[cur].env = e[1].replace(/^['"]|['"]$/g, '');
  }
  return jobs;
}

/** PURE. Violations for one workflow: [{ file, job, secret, want, got }]. */
export function violations(file, yml) {
  const out = [];
  for (const [job, j] of Object.entries(jobsOf(yml))) {
    for (const [secret, want] of Object.entries(SECRET_ENV)) {
      if (!new RegExp(`secrets\\.${secret}\\b(?!_)`).test(j.text)) continue;
      const exempt = EXEMPT[`${file}:${job}`];
      if (exempt?.includes(secret)) continue;
      if (j.env !== want) out.push({ file, job, secret, want, got: j.env });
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
    ['enqueue-sweep.yml', 'sweep', 'ops-apps'],
    ['compliance-live.yml', 'situation-bdi-compliance', 'ops-apps'],
    ['key-pool-health.yml', 'key-pool-health', 'ai-batch'],
    ['models-drift.yml', 'models-drift', 'ai-batch'],
    ['batch-summarize.yml', 'summarize', 'ai-batch'],
  ];
  const byName = Object.fromEntries(workflows);
  for (const [f, job, env] of want) {
    const j = jobsOf(byName[f])[job];
    assert.ok(j, `${f}: job ${job} exists`);
    assert.equal(j.env, env, `${f}:${job}`);
    assert.ok(Object.entries(SECRET_ENV).some(([s, e]) => e === env && j.text.includes(`secrets.${s}`)), `${f}:${job} still reads a ${env} secret (else drop the environment)`);
  }
});

test('t/908: no job carrying a main-only environment runs on pull_request / pull_request_target / merge_group', () => {
  for (const [f, y] of workflows) {
    const envs = Object.values(jobsOf(y)).map((j) => j.env).filter((e) => ['release', 'ops-apps', 'ai-batch'].includes(e));
    if (!envs.length) continue;
    const on = y.slice(y.search(/^on:/m), y.search(/^jobs:/m));
    assert.doesNotMatch(on, /^\s{2}(pull_request|pull_request_target|merge_group)\s*:/m, `${f} runs on a PR event but has a main-only environment`);
  }
});

test('t/908 red arm: with the environment lines removed (main before t/908), each moved read is a violation', () => {
  const stripped = workflows.map(([f, y]) => [f, y.replace(/^    environment: (release|ops-apps|ai-batch)\b.*\n/gm, '')]);
  const v = stripped.flatMap(([f, y]) => violations(f, y));
  const got = [...new Set(v.map((x) => `${x.file}:${x.job}:${x.secret}`))].sort();
  assert.deepEqual(got, [
    'batch-summarize.yml:summarize:AI_API_KEY',
    'compliance-live.yml:situation-bdi-compliance:DATA_ALARM_APP_ID',
    'compliance-live.yml:situation-bdi-compliance:DATA_ALARM_APP_PRIVATE_KEY',
    'enqueue-sweep.yml:sweep:DEPENDABOT_MERGE_APP_PRIVATE_KEY',
    'key-pool-health.yml:key-pool-health:FREE_TIER_GEMINI_KEY',
    'models-drift.yml:models-drift:FREE_TIER_GEMINI_KEY',
    'release.yml:build-ps-module:PSGALLERY_API_KEY',
  ]);
});

test('t/908 parser: a _STAGING lookalike is not the secret; a wrong environment and a new unlisted job are caught', () => {
  const y = 'on:\n  schedule: []\njobs:\n  a:\n    runs-on: x\n    environment: ai-batch\n    steps:\n      - run: echo ${{ secrets.FREE_TIER_GEMINI_KEY }}\n  b:\n    runs-on: x\n    steps:\n      - run: echo ${{ secrets.FREE_TIER_GEMINI_KEY_STAGING }}\n  c:\n    runs-on: x\n    environment: ops-apps\n    steps:\n      - run: echo ${{ secrets.AI_API_KEY }}\n';
  assert.deepEqual(violations('x.yml', y), [{ file: 'x.yml', job: 'c', secret: 'AI_API_KEY', want: 'ai-batch', got: 'ops-apps' }]);
});
