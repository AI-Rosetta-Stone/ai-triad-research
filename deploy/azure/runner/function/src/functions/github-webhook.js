import { app } from '@azure/functions';
import { DefaultAzureCredential } from '@azure/identity';
import { ContainerInstanceManagementClient } from '@azure/arm-containerinstance';
import { createHmac, timingSafeEqual } from 'node:crypto';

const SUBSCRIPTION_ID = process.env.AZURE_SUBSCRIPTION_ID;
const RESOURCE_GROUP = process.env.RUNNER_RESOURCE_GROUP || 'ai-triad';
const LOCATION = process.env.RUNNER_LOCATION || 'eastus';
const RUNNER_IMAGE = process.env.RUNNER_IMAGE || 'myoung34/github-runner:latest';
const RUNNER_CPU = parseFloat(process.env.RUNNER_CPU || '2');
const RUNNER_MEMORY = parseFloat(process.env.RUNNER_MEMORY || '4');
const RUNNER_LABELS = process.env.RUNNER_LABELS || 'self-hosted,aci';
const GITHUB_OWNER = process.env.GITHUB_OWNER || 'AI-Rosetta-Stone';
const GITHUB_REPO = process.env.GITHUB_REPO || 'ai-triad-research';
const GITHUB_PAT = process.env.GITHUB_RUNNER_PAT;

// t/2997 (Security): a value an attacker can guess is not a secret. An unresolved Key Vault reference leaves its own literal text as the
// setting's value, and an older template stored 'not-configured'; this repo is public, so both are known.
function isPlaceholder(value) {
  return !value || value === 'not-configured' || value.startsWith('@Microsoft.KeyVault(');
}

function isUsableWebhookSecret(value) {
  return !isPlaceholder(value) && value.length >= 32;
}

function verifySignature(secret, payload, signature) {
  if (!signature) return false;
  const expected = 'sha256=' + createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

// t/2828 C2: the group (and the runner name) come from the JOB id, which is unique per job. run_id is shared by every job of a
// workflow run and by re-run attempts, so two self-hosted jobs of one run used to collide on one group (the second create
// updated the first, and the first job's `completed` deleted the group under the second job). run_id stays only as a tag.
function containerName(jobId) {
  return `gha-runner-${jobId}`;
}

async function createRunner(jobId, runId, context) {
  if (!SUBSCRIPTION_ID || isPlaceholder(GITHUB_PAT)) {
    context.error('Missing AZURE_SUBSCRIPTION_ID or GITHUB_RUNNER_PAT');
    return;
  }

  const name = containerName(jobId);
  const credential = new DefaultAzureCredential();
  const client = new ContainerInstanceManagementClient(credential, SUBSCRIPTION_ID);

  const tokenRes = await fetch(
    `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/actions/runners/registration-token`,
    {
      method: 'POST',
      headers: {
        Authorization: `token ${GITHUB_PAT}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    }
  );
  if (!tokenRes.ok) {
    context.error(`Failed to get registration token: ${tokenRes.status} ${await tokenRes.text()}`);
    return;
  }
  const { token } = await tokenRes.json();

  context.log(`Creating ACI runner: ${name}`);

  await client.containerGroups.beginCreateOrUpdateAndWait(RESOURCE_GROUP, name, {
    location: LOCATION,
    osType: 'Linux',
    restartPolicy: 'Never',
    containers: [
      {
        name: 'runner',
        image: RUNNER_IMAGE,
        resources: { requests: { cpu: RUNNER_CPU, memoryInGB: RUNNER_MEMORY } },
        environmentVariables: [
          { name: 'REPO_URL', value: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}` },
          // t/2828 C1: the image treats ACCESS_TOKEN as a PAT (it POSTs to the registration-token endpoint with it); a registration
          // token is RUNNER_TOKEN. Checked against myoung34/github-runner@sha256:8c4082079ac5523744fc6aea6d63fec8a433910207e666abb5aa6d9ad7546540
          // (entrypoint.sh :147/:164/:189, token.sh :36). The function's PAT never leaves the function.
          { name: 'RUNNER_TOKEN', secureValue: token },
          { name: 'RUNNER_NAME', value: name },
          { name: 'RUNNER_SCOPE', value: 'repo' },
          { name: 'LABELS', value: RUNNER_LABELS },
          { name: 'EPHEMERAL', value: '1' },
          { name: 'DISABLE_AUTO_UPDATE', value: '1' },
          { name: 'DOCKER_ENABLED', value: 'true' },
          { name: 'DOCKERD_IN_RUNNER', value: 'true' },
        ],
      },
    ],
    tags: {
      purpose: 'github-actions-runner',
      'github-run-id': String(runId),
      'github-job-id': String(jobId),
      'managed-by': 'runner-webhook-function',
    },
  });

  context.log(`Runner ${name} created successfully`);
}

async function deleteRunner(jobId, context) {
  if (!SUBSCRIPTION_ID) return;

  const name = containerName(jobId);
  const credential = new DefaultAzureCredential();
  const client = new ContainerInstanceManagementClient(credential, SUBSCRIPTION_ID);

  try {
    context.log(`Deleting ACI runner: ${name}`);
    await client.containerGroups.beginDeleteAndWait(RESOURCE_GROUP, name);
    context.log(`Runner ${name} deleted`);
  } catch (err) {
    if (err.statusCode === 404) {
      context.log(`Runner ${name} already gone`);
    } else {
      context.error(`Failed to delete runner ${name}: ${err.message}`);
    }
  }
}

app.http('github-webhook', {
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const body = await request.text();
    const signature = request.headers.get('x-hub-signature-256');

    const secret = process.env.GITHUB_RUNNER_WEBHOOK_SECRET;
    if (!isUsableWebhookSecret(secret)) {
      context.error('GITHUB_RUNNER_WEBHOOK_SECRET is unset, a placeholder, an unresolved Key Vault reference or shorter than 32 characters; rejecting all requests (fail-closed)');
      return { status: 500, body: 'Webhook secret not configured' };
    }

    if (!verifySignature(secret, body, signature)) {
      context.warn('Invalid webhook signature');
      return { status: 401, body: 'Invalid signature' };
    }

    const event = request.headers.get('x-github-event');
    if (event !== 'workflow_job') {
      return { status: 200, body: 'Ignored event: ' + event };
    }

    const payload = JSON.parse(body);
    const { action, workflow_job: job } = payload;

    const labels = job?.labels || [];
    if (!labels.includes('self-hosted')) {
      return { status: 200, body: 'Not a self-hosted job — skipping' };
    }

    const runId = job?.run_id;
    const jobId = job?.id;
    if (!runId || !jobId) {
      return { status: 400, body: 'Missing run_id or job id' };
    }
    // t/2925 (Security p/249#398): the job id becomes part of an Azure resource name; GitHub sends a number, so only a positive safe integer passes.
    if (!Number.isSafeInteger(jobId) || jobId <= 0) {
      context.warn(`Refused job id that is not a positive safe integer (type ${typeof jobId})`);
      return { status: 400, body: 'Invalid job id' };
    }

    if (action === 'queued') {
      context.log(`Job queued: job_id=${jobId}, run_id=${runId}, labels=${labels.join(',')}`);
      await createRunner(jobId, runId, context);
      return { status: 201, body: `Runner created for job ${jobId}` };
    }

    if (action === 'completed') {
      context.log(`Job completed: job_id=${jobId}, run_id=${runId}`);
      await deleteRunner(jobId, context);
      return { status: 200, body: `Runner cleanup for job ${jobId}` };
    }

    return { status: 200, body: `Ignored action: ${action}` };
  },
});
