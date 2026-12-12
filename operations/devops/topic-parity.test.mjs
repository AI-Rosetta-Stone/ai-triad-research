// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2056: tests for topic-parity-fetch.mjs, topic-parity-report.mjs and the topic-manifest-parity.yml alert job.
// Run: node --test operations/devops/topic-parity.test.mjs   (picked up by gate-self-health's operations/devops/*.test.mjs)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fetchTopic, gitBlobId } from './topic-parity-fetch.mjs';
import { buildReport, classify, clean, MESSAGE_CAP, parityMessage, summaryMarkdown } from './topic-parity-report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = fs.readFileSync(path.join(HERE, '..', '..', '.github', 'workflows', 'topic-manifest-parity.yml'), 'utf8');

// ── fetch ───────────────────────────────────────────────────────────────────────────────────────────────
const BODY = Buffer.from('{"topic":{"id":"ai-policy"}}\n');
const COMMIT = 'a'.repeat(40);
const okFetch = (over = {}) => async (url) => {
  if (url.includes('/commits/main')) return { ok: true, json: async () => ({ sha: COMMIT, ...over.commit }) };
  return { ok: true, json: async () => ({ type: 'file', encoding: 'base64', content: BODY.toString('base64'), sha: gitBlobId(BODY), ...over.file }) };
};

test('gitBlobId matches git: sha1 of "blob <size>" NUL bytes', () => {
  assert.equal(gitBlobId(Buffer.from('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('fetchTopic returns the bytes, the pinned commit, the blob id and the sha256', async () => {
  const r = await fetchTopic({ fetchImpl: okFetch() });
  assert.equal(r.commit, COMMIT);
  assert.equal(r.blob, gitBlobId(BODY));
  assert.equal(r.sha256, createHash('sha256').update(BODY).digest('hex'));
  assert.equal(r.size, BODY.length);
});

test('fetchTopic reads the file at the commit it resolved, not at "main" (no race between the two calls)', async () => {
  const urls = [];
  await fetchTopic({ fetchImpl: async (u) => { urls.push(u); return okFetch()(u); } });
  assert.match(urls[1], new RegExp(`ref=${COMMIT}$`));
});

test('fetchTopic fails (never passes) on: a bad commit answer, a non-file, bytes that do not hash to the API blob, an empty file', async () => {
  await assert.rejects(fetchTopic({ fetchImpl: okFetch({ commit: { sha: 'nope' } }) }), /no commit sha/);
  await assert.rejects(fetchTopic({ fetchImpl: okFetch({ file: { type: 'dir' } }) }), /not a readable file/);
  await assert.rejects(fetchTopic({ fetchImpl: okFetch({ file: { sha: 'b'.repeat(40) } }) }), /hash to blob/);
  await assert.rejects(fetchTopic({ fetchImpl: okFetch({ file: { content: '' , sha: gitBlobId(Buffer.alloc(0)) } }) }), /outside 1\.\./);
});

test('fetchTopic retries once on a transient failure and fails on a second one', async () => {
  let n = 0;
  const flaky = async (u) => { n += 1; if (n === 1) throw new Error('socket reset'); return okFetch()(u); };
  assert.equal((await fetchTopic({ fetchImpl: flaky })).commit, COMMIT);
  await assert.rejects(fetchTopic({ fetchImpl: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
});

// ── report ──────────────────────────────────────────────────────────────────────────────────────────────
test('classify: a fetch failure is never reported as a difference; a run that could not run is not a difference either', () => {
  assert.equal(classify({ fetchOutcome: 'failure', installOutcome: 'skipped', parityOutcome: 'skipped' }), 'fetch_failed');
  assert.equal(classify({ fetchOutcome: 'success', installOutcome: 'failure', parityOutcome: 'skipped' }), 'check_failed');
  assert.equal(classify({ fetchOutcome: 'success', installOutcome: 'success', parityOutcome: 'failure' }), 'difference');
  assert.equal(classify({ fetchOutcome: 'success', installOutcome: 'success', parityOutcome: 'cancelled' }), 'check_failed');
  assert.equal(classify({ fetchOutcome: 'success', installOutcome: 'success', parityOutcome: 'success' }), 'ok');
});

test('clean strips ANSI and control characters and caps the length', () => {
  assert.equal(clean('a\u001b[31mred\u001b[0m\u0001b'), 'aredb');
  const long = clean('x'.repeat(MESSAGE_CAP + 500));
  assert.ok(long.length < MESSAGE_CAP + 60 && long.includes('cut at'));
});

test('parityMessage keeps the lines that name the difference and drops the rest', () => {
  const log = 'noise\n topic.issue: manifest "A" vs built-in "B"\nmore noise\nAssertionError: x\n';
  const m = parityMessage(log);
  assert.match(m, /topic\.issue: manifest "A" vs built-in "B"/);
  assert.ok(!m.includes('more noise'));
});

test('buildReport: ok has no message; difference carries the capped message; the hand-off is plain data', () => {
  const env = { FETCH_OUTCOME: 'success', INSTALL_OUTCOME: 'success', PARITY_OUTCOME: 'failure', VITEST_LOG: 'x', DOCTORED: 'true', TP_COMMIT: COMMIT, TP_BLOB: 'b', TP_SHA256: 's', TP_BYTES: '9' };
  const r = buildReport(env, () => 'AssertionError: topic.issue differs\n');
  assert.equal(r.kind, 'difference');
  assert.equal(r.doctored, true);
  assert.match(r.message, /topic\.issue differs/);
  assert.equal(buildReport({ ...env, PARITY_OUTCOME: 'success' }, () => '').message, '');
  assert.match(summaryMarkdown(r), /DOCTORED COPY/);
});

// ── the alert job, run against a hostile manifest value ─────────────────────────────────────────────────
/** The github-script body of the alert step, read from the workflow text. */
function alertScript() {
  const lines = WORKFLOW.split('\n');
  const at = lines.findIndex((l) => l.includes('script: |') && lines.slice(0, lines.indexOf(l)).length > 0 && lines.slice(lines.indexOf(l)).some((x) => x.includes('const owner = context.repo.owner')));
  const start = lines.findIndex((l, i) => i > lines.findIndex((x) => x.includes('name: Open, update or close the alert issue')) && l.trim() === 'script: |');
  assert.ok(start > 0 && at >= 0);
  const body = [];
  for (let i = start + 1; i < lines.length && (lines[i].startsWith('            ') || lines[i].trim() === ''); i += 1) body.push(lines[i].slice(12));
  return body.join('\n');
}

async function runAlert({ report, checkResult, openIssues = [] }) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || process.env.TEMP || '/tmp'), 'alert-'));
  const cwd = process.cwd();
  const calls = [];
  try {
    if (report) { fs.mkdirSync(path.join(dir, 'report')); fs.writeFileSync(path.join(dir, 'report', 'report.json'), JSON.stringify(report)); }
    process.chdir(dir);
    process.env.CHECK_RESULT = checkResult;
    process.env.TOPIC_LABEL = 'topic-manifest-parity';
    const github = { rest: { issues: {
      listForRepo: async () => ({ data: openIssues }),
      create: async (a) => { calls.push(['create', a]); return {}; },
      createComment: async (a) => { calls.push(['comment', a]); return {}; },
      update: async (a) => { calls.push(['update', a]); return {}; },
    } } };
    const context = { repo: { owner: 'o', repo: 'r' }, serverUrl: 'https://github.com', runId: 1 };
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction('github', 'context', 'require', 'process', alertScript())(github, context, (m) => (m === 'fs' ? fs : null), process);
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return calls;
}

const HOSTILE = 'x$(touch /tmp/pwn); `id` ``` [click](http://evil.example) @everyone <img src=x>';
const redReport = (over = {}) => ({ kind: 'difference', message: `topic.issue: manifest "${HOSTILE}" vs built-in "B"`, commit: COMMIT, blob: 'b'.repeat(40), sha256: 's'.repeat(64), bytes: '2555', ...over });

test('alert: a hostile value lands only inside a code fence longer than any backtick run in it, never as live markup', async () => {
  const calls = await runAlert({ report: redReport(), checkResult: 'failure' });
  assert.equal(calls.length, 1);
  const [kind, a] = calls[0];
  assert.equal(kind, 'create');
  assert.deepEqual(a.labels, ['topic-manifest-parity', 'alert-escalated']);
  const body = a.body;
  const open = body.indexOf('````text\n');
  assert.ok(open > 0, 'a 4-backtick fence (the message holds a 3-backtick run)');
  assert.ok(body.indexOf(HOSTILE) > open, 'the hostile value is inside the fence');
  assert.ok(body.trimEnd().endsWith('````'), 'the fence closes after it, so nothing after it is markup');
});

test('alert: a second red run comments on the open issue instead of opening another; a green run resolves and closes it', async () => {
  const open = [{ number: 7 }];
  assert.deepEqual((await runAlert({ report: redReport(), checkResult: 'failure', openIssues: open })).map((c) => c[0]), ['comment']);
  assert.deepEqual((await runAlert({ report: { kind: 'ok', message: '' }, checkResult: 'success', openIssues: open })).map((c) => c[0]), ['comment', 'update']);
  assert.deepEqual(await runAlert({ report: { kind: 'ok', message: '' }, checkResult: 'success', openIssues: [] }), []);
});

test('alert: a fetch failure is titled as one, and a missing report is red (never read as green)', async () => {
  const fetchFail = await runAlert({ report: redReport({ kind: 'fetch_failed', message: 'could not fetch' }), checkResult: 'failure' });
  assert.match(fetchFail[0][1].title, /FETCH FAILURE/);
  const none = await runAlert({ report: null, checkResult: 'failure' });
  assert.equal(none[0][0], 'create');
  assert.match(none[0][1].body, /no_report/);
  const noneButGreen = await runAlert({ report: null, checkResult: 'success' });
  assert.equal(noneButGreen[0][0], 'create', 'a green check result with no report must not be read as ok');
});

// ── the workflow's own shape ────────────────────────────────────────────────────────────────────────────
test('workflow: not required, schedule + dispatch + PR on its own files, read-only check, alert has issues: write only and no checkout', () => {
  assert.match(WORKFLOW, /^on:\n  schedule:/m);
  assert.match(WORKFLOW, /workflow_dispatch:/);
  const alert = WORKFLOW.slice(WORKFLOW.indexOf('\n  alert:'));
  assert.ok(!alert.includes('actions/checkout'), 'the alert job checks out nothing');
  assert.match(alert, /permissions:\n      issues: write\n      actions: read/);
  const check = WORKFLOW.slice(WORKFLOW.indexOf('\n  check:'), WORKFLOW.indexOf('\n  # Schedule only.'));
  assert.ok(check.length > 500, 'found the check job');
  assert.match(check, /permissions:\n      contents: read\n/);
  assert.ok(!/issues: write/.test(check));
  assert.match(check, /persist-credentials: false/);
});

test('workflow: no workflow input or message is interpolated into a run: or script: body (only env: and if:)', () => {
  for (const line of WORKFLOW.split('\n')) {
    if (!line.includes('${{')) continue;
    const t = line.trim();
    const allowed = /^(if|name|group|path|with|[A-Z0-9_]+|FORCE_JAVASCRIPT_ACTIONS_TO_NODE24|working-directory|uses|persist-credentials):/.test(t) || t.startsWith('#') || /^(cache|version|node-version)/.test(t);
    assert.ok(allowed, `a \${{ }} outside env/if/with: ${t}`);
  }
  assert.ok(!/inputs\.doctor_issue/.test(WORKFLOW.replace(/DOCTOR_ISSUE: \$\{\{ inputs\.doctor_issue \}\}/, '').replace(/if: .*inputs\.doctor_issue != ''/, '')), 'doctor_issue only reaches the step through env');
});
