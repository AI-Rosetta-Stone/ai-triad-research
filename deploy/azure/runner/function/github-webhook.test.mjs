// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2828 (Security p/131#451): the runner webhook function's two correctness findings, pinned through the REAL handler.
//   C1: the container must get the registration token as RUNNER_TOKEN (the image treats ACCESS_TOKEN as a PAT), and never the PAT.
//   C2: the ACI group is named from the JOB id; two jobs of one run (same run_id) must not share a group.
// Only the external I/O is mocked: @azure/functions (captures the registered handler), @azure/identity, the ACI client and global fetch.
// Run: node --test --experimental-test-module-mocks deploy/azure/runner/function/github-webhook.test.mjs  (run `npm ci` in deploy/azure/runner/function first: the SDKs are mocked, but on Node 26 mock.module resolves the specifier eagerly, so without the install the file fails ERR_MODULE_NOT_FOUND).
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const SECRET = 'test-webhook-secret-of-32-chars-or-more';
const PAT = 'test-pat-value-never-in-the-container';
const REG_TOKEN = 'test-registration-token';

process.env.GITHUB_RUNNER_WEBHOOK_SECRET = SECRET;
process.env.GITHUB_RUNNER_PAT = PAT;
process.env.AZURE_SUBSCRIPTION_ID = '00000000-0000-0000-0000-000000000000';
process.env.RUNNER_RESOURCE_GROUP = 'rg-test';

let handler;
const creates = [];
const deletes = [];
const fetches = [];

mock.module('@azure/functions', { exports: { app: { http: (_name, opts) => { handler = opts.handler; } } } });
mock.module('@azure/identity', { exports: { DefaultAzureCredential: class {} } });
mock.module('@azure/arm-containerinstance', {
  exports: {
    ContainerInstanceManagementClient: class {
      containerGroups = {
        beginCreateOrUpdateAndWait: async (rg, name, body) => { creates.push({ rg, name, body }); },
        beginDeleteAndWait: async (rg, name) => { deletes.push({ rg, name }); },
      };
    },
  },
});
globalThis.fetch = async (url, init) => {
  fetches.push({ url: String(url), auth: init?.headers?.Authorization });
  return { ok: true, status: 201, json: async () => ({ token: REG_TOKEN }), text: async () => '' };
};

await import('./src/functions/github-webhook.js');

const context = { log() {}, warn() {}, error() {} };

function event(action, { jobId, runId, labels = ['self-hosted', 'aci'] }) {
  const body = JSON.stringify({ action, workflow_job: { id: jobId, run_id: runId, labels } });
  const sig = 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex');
  return {
    text: async () => body,
    headers: { get: (h) => ({ 'x-hub-signature-256': sig, 'x-github-event': 'workflow_job' })[h.toLowerCase()] ?? null },
  };
}

beforeEach(() => { creates.length = 0; deletes.length = 0; fetches.length = 0; });

test('C1: the container gets the registration token as RUNNER_TOKEN, never as ACCESS_TOKEN, and never the PAT', async () => {
  const res = await handler(event('queued', { jobId: 111, runId: 900 }), context);
  assert.equal(res.status, 201);
  assert.equal(creates.length, 1);
  const env = creates[0].body.containers[0].environmentVariables;
  const names = env.map((e) => e.name);
  assert.ok(names.includes('RUNNER_TOKEN'), 'RUNNER_TOKEN is present');
  assert.ok(!names.includes('ACCESS_TOKEN'), 'ACCESS_TOKEN is absent');
  assert.equal(env.find((e) => e.name === 'RUNNER_TOKEN').secureValue, REG_TOKEN);
  assert.ok(!JSON.stringify(creates[0].body).includes(PAT), 'the PAT is not anywhere in the container spec');
  assert.equal(fetches.length, 1, 'the PAT is used once, by the function, to get the registration token');
  assert.equal(fetches[0].auth, `token ${PAT}`);
});

test('C2: two jobs of ONE run get two different groups; completing one deletes only its own', async () => {
  await handler(event('queued', { jobId: 111, runId: 900 }), context);
  await handler(event('queued', { jobId: 222, runId: 900 }), context);
  assert.deepEqual(creates.map((c) => c.name), ['gha-runner-111', 'gha-runner-222']);
  assert.equal(creates[0].body.containers[0].environmentVariables.find((e) => e.name === 'RUNNER_NAME').value, 'gha-runner-111');
  assert.equal(creates[0].body.tags['github-run-id'], '900');
  assert.equal(creates[0].body.tags['github-job-id'], '111');
  await handler(event('completed', { jobId: 111, runId: 900 }), context);
  assert.deepEqual(deletes, [{ rg: 'rg-test', name: 'gha-runner-111' }]);
});

test('a job without an id is refused before anything is created', async () => {
  const res = await handler(event('queued', { jobId: undefined, runId: 900 }), context);
  assert.equal(res.status, 400);
  assert.equal(creates.length, 0);
  assert.equal(fetches.length, 0);
});

// t/2925 (Security p/249#398): the job id becomes part of an Azure resource name, so only a positive safe integer is accepted.
for (const bad of ['../x', '12abc', 1.5, -3, 2 ** 60, '0x10']) {
  test(`a job id that is not a positive safe integer (${String(bad)}) is refused before anything is created`, async () => {
    for (const action of ['queued', 'completed']) {
      const res = await handler(event(action, { jobId: bad, runId: 900 }), context);
      assert.equal(res.status, 400, `${action} with job id ${String(bad)}`);
    }
    assert.equal(creates.length, 0);
    assert.equal(deletes.length, 0);
    assert.equal(fetches.length, 0);
  });
}

// t/2997: each value is one an outsider can know or guess; the request is correctly signed WITH it and must still be refused.
for (const [name, value] of [
  ['empty', ''],
  ['the old template placeholder', 'not-configured'],
  ['an unresolved Key Vault reference', '@Microsoft.KeyVault(SecretUri=https://vault.example/secrets/github-runner-webhook-secret)'],
  ['shorter than 32 characters', 'x'.repeat(31)],
]) {
  test(`a request signed with a webhook secret that is ${name} is refused and creates nothing`, async () => {
    const body = JSON.stringify({ action: 'queued', workflow_job: { id: 333, run_id: 900, labels: ['self-hosted'] } });
    const sig = 'sha256=' + createHmac('sha256', value).update(body).digest('hex');
    process.env.GITHUB_RUNNER_WEBHOOK_SECRET = value;
    try {
      const res = await handler({ text: async () => body, headers: { get: (h) => ({ 'x-hub-signature-256': sig, 'x-github-event': 'workflow_job' })[h.toLowerCase()] ?? null } }, context);
      assert.equal(res.status, 500);
      assert.equal(creates.length, 0);
      assert.equal(fetches.length, 0);
    } finally {
      process.env.GITHUB_RUNNER_WEBHOOK_SECRET = SECRET;
    }
  });
}

test('an unsigned or wrongly signed event is refused; a non-self-hosted job is ignored', async () => {
  const bad = event('queued', { jobId: 1, runId: 2 });
  bad.headers = { get: (h) => (h.toLowerCase() === 'x-hub-signature-256' ? 'sha256=00' : null) };
  assert.equal((await handler(bad, context)).status, 401);
  const res = await handler(event('queued', { jobId: 1, runId: 2, labels: ['ubuntu-latest'] }), context);
  assert.equal(res.status, 200);
  assert.equal(creates.length, 0);
});
