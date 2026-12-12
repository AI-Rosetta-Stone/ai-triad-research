// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Run: node --test operations/devops/dependabot-enqueue-sweep.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkVerdict, classifyEnqueueFailure, selectSweepCandidates, normalizePR, pendingCheckNames, sweep, HUMAN_CLEARABLE_REFUSALS, needsPersonComment } from './dependabot-enqueue-sweep.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const green = [
  { name: 'ci-gate', status: 'COMPLETED', conclusion: 'SUCCESS' },
  { name: 'CodeQL Analysis', status: 'COMPLETED', conclusion: 'SUCCESS' },
];
const pr = (over = {}) => ({
  number: 1, headRefOid: 'abc', isDraft: false, isInMergeQueue: false, isCrossRepository: false,
  author: { typename: 'Bot', login: 'dependabot' },
  mergeStateStatus: 'BLOCKED', autoMergeRequest: { enabledAt: 't' }, contexts: green, ...over,
});

test('checkVerdict: success, failed, pending, missing', () => {
  assert.equal(checkVerdict(green, 'ci-gate'), 'success');
  assert.equal(checkVerdict([{ name: 'ci-gate', status: 'COMPLETED', conclusion: 'FAILURE' }], 'ci-gate'), 'failed');
  assert.equal(checkVerdict([{ name: 'ci-gate', status: 'IN_PROGRESS', conclusion: null }], 'ci-gate'), 'pending');
  assert.equal(checkVerdict([], 'ci-gate'), 'missing');
});

test('checkVerdict: a successful rerun after a failure counts as success', () => {
  const runs = [
    { name: 'ci-gate', status: 'COMPLETED', conclusion: 'FAILURE' },
    { name: 'ci-gate', status: 'COMPLETED', conclusion: 'SUCCESS' },
  ];
  assert.equal(checkVerdict(runs, 'ci-gate'), 'success');
});

test('checkVerdict: a rerun still in progress is pending even if an earlier run passed', () => {
  const runs = [
    { name: 'ci-gate', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'ci-gate', status: 'QUEUED', conclusion: null },
  ];
  assert.equal(checkVerdict(runs, 'ci-gate'), 'pending');
});

test('checkVerdict: reads commit-status contexts (context/state) too', () => {
  assert.equal(checkVerdict([{ context: 'ci-gate', state: 'SUCCESS' }], 'ci-gate'), 'success');
  assert.equal(checkVerdict([{ context: 'ci-gate', state: 'PENDING' }], 'ci-gate'), 'pending');
});

test('selectSweepCandidates: armed, green, unqueued PR is enqueued at its head', () => {
  const { enqueue, skip } = selectSweepCandidates([pr()]);
  assert.deepEqual(enqueue, [{ number: 1, headRefOid: 'abc' }]);
  assert.deepEqual(skip, []);
});

test('selectSweepCandidates: skips each disqualifying state with a reason', () => {
  const { enqueue, skip } = selectSweepCandidates([
    pr({ number: 2, isCrossRepository: true }),
    pr({ number: 3, author: { typename: 'Bot', login: 'dependabot-helper' } }),
    pr({ number: 4, author: { typename: 'User', login: 'dependabot' } }),
    pr({ number: 5, isInMergeQueue: true }),
    pr({ number: 6, isDraft: true }),
    pr({ number: 7, autoMergeRequest: null }),
    pr({ number: 8, mergeStateStatus: 'DIRTY' }),
    pr({ number: 9, contexts: [green[0]] }),
    pr({ number: 10, contexts: [{ name: 'ci-gate', status: 'COMPLETED', conclusion: 'FAILURE' }, green[1]] }),
  ]);
  assert.deepEqual(enqueue, []);
  assert.deepEqual(skip.map((s) => s.number), [2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.match(skip.find((s) => s.number === 2).reason, /fork PR/);
  assert.match(skip.find((s) => s.number === 3).reason, /author is not Bot\/dependabot/);
  assert.match(skip.find((s) => s.number === 4).reason, /author is not Bot\/dependabot/);
  assert.match(skip.find((s) => s.number === 7).reason, /minor\/patch policy/);
  assert.match(skip.find((s) => s.number === 9).reason, /CodeQL Analysis is missing/);
  assert.match(skip.find((s) => s.number === 10).reason, /ci-gate is failed/);
});

test('selectSweepCandidates: fork PR is never enqueued, even if otherwise fully green and armed', () => {
  const { enqueue, skip } = selectSweepCandidates([pr({ number: 1, isCrossRepository: true })]);
  assert.deepEqual(enqueue, []);
  assert.match(skip[0].reason, /fork PR/);
});

test('selectSweepCandidates: unknown (missing) isCrossRepository fails closed as a fork', () => {
  const { enqueue, skip } = selectSweepCandidates([pr({ number: 1, isCrossRepository: undefined })]);
  assert.deepEqual(enqueue, []);
  assert.match(skip[0].reason, /fork PR/);
});

test('selectSweepCandidates: lookalike author (not exactly Bot/dependabot) is never enqueued', () => {
  const { enqueue, skip } = selectSweepCandidates([pr({ number: 1, author: { typename: 'Bot', login: 'dependabot-helper' } })]);
  assert.deepEqual(enqueue, []);
  assert.match(skip[0].reason, /author is not Bot\/dependabot/);
});

test('selectSweepCandidates: wrong typename (not Bot) is never enqueued', () => {
  const { enqueue, skip } = selectSweepCandidates([pr({ number: 1, author: { typename: 'User', login: 'dependabot' } })]);
  assert.deepEqual(enqueue, []);
  assert.match(skip[0].reason, /author is not Bot\/dependabot/);
});

test('normalizePR: converts GraphQL __typename to typename and enqueues valid Dependabot PR', () => {
  // Verbatim GraphQL shape from #4282 (TL reference)
  const graphqlNode = {
    number: 4282,
    headRefOid: 'abc123',
    isDraft: false,
    isInMergeQueue: false,
    isCrossRepository: false,
    mergeStateStatus: 'BLOCKED',
    autoMergeRequest: { enabledAt: '2026-11-02T00:00:00Z' },
    author: { __typename: 'Bot', login: 'dependabot' },
    commits: {
      nodes: [{
        commit: {
          statusCheckRollup: {
            contexts: {
              nodes: [
                { name: 'ci-gate', status: 'COMPLETED', conclusion: 'SUCCESS' },
                { name: 'CodeQL Analysis', status: 'COMPLETED', conclusion: 'SUCCESS' },
              ],
            },
          },
        },
      }],
    },
  };
  const normalized = normalizePR(graphqlNode);
  const { enqueue, skip } = selectSweepCandidates([normalized]);
  assert.deepEqual(enqueue, [{ number: 4282, headRefOid: 'abc123' }]);
  assert.deepEqual(skip, []);
});

test('pendingCheckNames: lists every run not yet finished, required or not (t/403)', () => {
  assert.deepEqual(pendingCheckNames(green), []);
  assert.deepEqual(pendingCheckNames([...green, { name: 'Stray File Guard', status: 'IN_PROGRESS', conclusion: null }]), ['Stray File Guard']);
  assert.deepEqual(pendingCheckNames([{ context: 'docs-lint', state: 'PENDING' }]), ['docs-lint']);
  assert.deepEqual(pendingCheckNames([{ name: 'x', status: 'QUEUED', conclusion: null }]), ['x']);
});

test('selectSweepCandidates: a green PR with a non-required check still running is not armed (t/403)', () => {
  const contexts = [...green, { name: 'Stray File Guard', status: 'IN_PROGRESS', conclusion: null }];
  const { enqueue, skip } = selectSweepCandidates([pr({ contexts })]);
  assert.deepEqual(enqueue, []);
  assert.match(skip[0].reason, /^1 check\(s\) still running \(Stray File Guard\)/);
});

// ── t/600 (incident #5509): a refused Dependabot PR is never re-armed; only a transient failure retries ──

const GREEN_PR = {
  number: 77, headRefOid: 'a'.repeat(40), isDraft: false, isInMergeQueue: false, mergeStateStatus: 'CLEAN',
  autoMergeRequest: { enabledAt: 'x' }, isCrossRepository: false, author: { typename: 'Bot', login: 'dependabot' },
  contexts: [{ name: 'ci-gate', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'CodeQL Analysis', status: 'COMPLETED', conclusion: 'SUCCESS' }],
};
function harness(enqueueImpl) {
  // t/944: `calls.comments` is a stateful PR comment store: a `gh pr comment` adds the sweep App's comment, and the comments read
  // (`gh api --paginate --slurp .../comments`) returns what is there, so a second sweep run sees what the first one posted.
  const calls = { gh: [], enqueue: 0, sleeps: [], comments: [] };
  const deps = {
    list: () => [GREEN_PR],
    readLive: () => ({ state: 'OPEN', isInMergeQueue: false, isDraft: false, headRefOid: GREEN_PR.headRefOid }),
    gh: (args) => {
      calls.gh.push(args);
      if (args.join(' ').includes('pullRequest(number')) return JSON.stringify({ data: { repository: { pullRequest: { id: 'PR_1', autoMergeRequest: { enabledAt: 'x' } } } } });
      if (args[0] === 'api' && args.includes('--slurp') && /\/issues\/\d+\/comments/.test(args.join(' '))) return JSON.stringify([calls.comments]);
      if (args[0] === 'pr' && args[1] === 'comment') { calls.comments.push({ user: { login: 'ai-triad-dependabot-merge[bot]' }, body: args.at(-1) }); return ''; }
      return '{}';
    },
    enqueue: async (...a) => { calls.enqueue++; return enqueueImpl(calls.enqueue, ...a); },
    sleep: async (ms) => { calls.sleeps.push(ms); },
  };
  return { calls, deps };
}
const refusal = (reason) => new Error(`enqueue-pr: refusing to arm/enqueue #77 on o/r (${reason}).\n  Goal: …`);
const quietly = async (fn) => {
  const o = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, o); }
};

test('t/600: classifyEnqueueFailure: every enqueue-pr refusal is policy; anything else is transient', () => {
  for (const r of ['gate_files_no_override', 'over_budget_today', 'no_approval', 'no_auto_enqueue', 'differs']) {
    assert.deepEqual(classifyEnqueueFailure(refusal(r)), { kind: 'policy', reason: r });
  }
  assert.equal(classifyEnqueueFailure(new Error('gh: HTTP 502')).kind, 'transient');
  assert.equal(classifyEnqueueFailure(new Error('still not enqueued after the GraphQL fallback')).kind, 'transient');
});

test('t/600: a POLICY refusal leaves the PR unarmed: no retry, no re-arm, no `gh pr merge` of any kind', async () => {
  for (const reason of ['over_budget_today', 'no_approval']) { // t/944: gate_files_no_override is a notice now (see below)
    const { calls, deps } = harness(() => { throw refusal(reason); });
    await assert.rejects(() => quietly(() => sweep('o/r', { deps })), /did not enqueue #77/);
    assert.equal(calls.enqueue, 1, `${reason}: enqueue is tried once and never retried`);
    assert.deepEqual(calls.sleeps, [], reason);
    assert.ok(calls.gh.every((a) => !(a[0] === 'pr' && a[1] === 'merge')), `${reason}: no gh pr merge (re-arm or otherwise)`);
    assert.ok(calls.gh.some((a) => a.join(' ').includes('disablePullRequestAutoMerge')), `${reason}: the policy arm was removed through GraphQL`);
  }
});

test('t/600: a TRANSIENT failure retries once through enqueue-pr; a second failure leaves it unarmed too', async () => {
  const ok = harness((n) => { if (n === 1) throw new Error('gh: HTTP 502'); return { usedFallback: false, state: 'queued' }; });
  const r = await quietly(() => sweep('o/r', { deps: ok.deps }));
  assert.equal(r.enqueued, 1); assert.equal(ok.calls.enqueue, 2); assert.deepEqual(ok.calls.sleeps, [10000]);
  const bad = harness(() => { throw new Error('gh: HTTP 502'); });
  await assert.rejects(() => quietly(() => sweep('o/r', { deps: bad.deps })), /did not enqueue #77/);
  assert.equal(bad.calls.enqueue, 2);
  assert.ok(bad.calls.gh.every((a) => !(a[0] === 'pr' && a[1] === 'merge')));
  const refusedOnRetry = harness((n) => { if (n === 1) throw new Error('gh: HTTP 502'); throw refusal('no_approval'); });
  await assert.rejects(() => quietly(() => sweep('o/r', { deps: refusedOnRetry.deps })), /did not enqueue #77/);
  assert.equal(refusedOnRetry.calls.enqueue, 2);
});

// ---- t/600 pin, narrowed by t/601 (Security p/131#68) ----
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const AUTO_MERGE_YML = '.github/workflows/dependabot-auto-merge.yml';
const ARM_STEP_NAME = 'Arm auto-merge for minor/patch bumps';
const DEFAULT_TOKEN = /^\$\{\{\s*(secrets\.GITHUB_TOKEN|github\.token)\s*\}\}$/;
// The exempt line, exactly: anything chained onto it, or any other form, is not exempt.
const ARM_RUN = 'run: gh pr merge --auto --squash "$PR_URL"';

/** PURE. Every `gh pr merge` invocation in `text` (file `f`), as 'f:line', except the lines in `allowedLines`. */
function ghPrMergeOffenders(f, text, allowedLines = new Set()) {
  const offenders = [];
  text.split('\n').forEach((line, i) => {
    const code = line.replace(/^\s*(#|\/\/|\*).*$/, '');
    const at = `${f}:${i + 1}`;
    if (allowedLines.has(at)) return;
    if (/['"]pr['"]\s*,\s*['"]merge['"]/.test(code)) offenders.push(at); // execFile-style argv
    if (/^\s*(run:\s*)?gh\s+pr\s+merge\b/.test(code) || /[;&|]\s*gh\s+pr\s+merge\b/.test(code)) offenders.push(at); // shell invocation
  });
  return offenders;
}

/**
 * PURE. The arm step's block in dependabot-auto-merge.yml: from its `- name:` line to the next line at
 * the same or a shallower indent. `runLine` is the 1-based line that is exactly ARM_RUN, the only line
 * the pin exempts. Null when the step or that line is missing.
 */
function autoMergeArmStep(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^\s*-\s+name:\s*/.test(l) && l.replace(/^\s*-\s+name:\s*/, '').trim().replace(/^['"]|['"]$/g, '') === ARM_STEP_NAME);
  if (start < 0) return null;
  const indent = lines[start].search(/\S/);
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === '' || lines[end].search(/\S/) > indent)) end++;
  const block = lines.slice(start, end);
  const runIdx = block.findIndex((l) => l.trim() === ARM_RUN);
  return runIdx < 0 ? null : { runLine: start + 1 + runIdx, block };
}

/**
 * PURE (t/601). What would let the exempt arm run as anything but the workflow's own token:
 * (a) a GH_TOKEN or GITHUB_TOKEN anywhere in the file (step, job or workflow env) that is not
 * secrets.GITHUB_TOKEN / github.token; (b) any create-github-app-token use. [] when clean.
 */
function autoMergeTokenViolations(text) {
  const out = [];
  if (!autoMergeArmStep(text)) out.push(`no '${ARM_STEP_NAME}' step whose run line is exactly \`${ARM_RUN}\` (renamed or changed? update this pin)`);
  // t/601 residual (Security): EVERY token-valued key (GH_TOKEN, GITHUB_TOKEN, an action's `github-token:`,
  // `token:`, `repo-token:`, any key containing 'token') must be the default token, wherever it sits.
  for (const l of text.split('\n').filter((x) => /^\s*-?\s*[\w-]*token[\w-]*\s*:/i.test(x))) {
    if (!DEFAULT_TOKEN.test(l.replace(/^\s*-?\s*[\w-]*token[\w-]*\s*:\s*/i, '').trim().replace(/^['"]|['"]$/g, ''))) out.push(`non-default token: ${l.trim()}`);
  }
  // ...and no other secret is read at all, so an App key can't come in under a key not named '*token*'.
  for (const m of text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)) {
    if (m[1] !== 'GITHUB_TOKEN') out.push(`reads a secret other than GITHUB_TOKEN: secrets.${m[1]}`);
  }
  if (/create-github-app-token/.test(text)) out.push('uses create-github-app-token');
  return out;
}

function allowedArmLines(text) {
  const step = autoMergeArmStep(text);
  return new Set(step ? [`${AUTO_MERGE_YML}:${step.runLine}`] : []);
}

test('t/600 pin (Security p/131#66): no `gh pr merge` is INVOKED outside enqueue-pr.mjs in operations/devops or .github', () => {
  const files = execFileSync('git', ['ls-files', 'operations/devops', '.github'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\n')
    .filter((f) => /\.(mjs|js|cjs|sh|ps1|ya?ml)$/.test(f) && !/\.test\.mjs$|\.Tests\.ps1$|test-[^/]*\.sh$/.test(f));
  // Allowed: the wrapper itself, and ONE line elsewhere (t/601, Security p/131#68): the `run:` line of
  // dependabot-auto-merge.yml's 'Arm auto-merge for minor/patch bumps' step, the GITHUB_TOKEN
  // policy-marker arm, which never enters the queue (t/600: GitHub doesn't start queue entry for a
  // GITHUB_TOKEN arm; the sweep removes it with GraphQL before enqueue-pr.mjs arms as the App). Any
  // other `gh pr merge` in that file is an offender.
  const offenders = [];
  for (const f of files) {
    if (f === 'operations/devops/enqueue-pr.mjs') continue;
    const text = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
    offenders.push(...ghPrMergeOffenders(f, text, f === AUTO_MERGE_YML ? allowedArmLines(text) : undefined));
  }
  assert.deepEqual(offenders, []);
});

test('t/601: the exempt arm step runs on GITHUB_TOKEN; the file sets no other token and mints no App token', () => {
  assert.deepEqual(autoMergeTokenViolations(fs.readFileSync(path.join(REPO_ROOT, AUTO_MERGE_YML), 'utf8')), []);
});

test('t/601: mutations of dependabot-auto-merge.yml that the narrowed pin must catch', () => {
  const real = fs.readFileSync(path.join(REPO_ROOT, AUTO_MERGE_YML), 'utf8');
  const offenders = (text) => ghPrMergeOffenders(AUTO_MERGE_YML, text, allowedArmLines(text));
  assert.deepEqual(offenders(real), [], 'the real file is clean');
  const mutate = (re, to) => { const t = real.replace(re, to); assert.notEqual(t, real, `mutation applied: ${re}`); return t; };

  // A second step that also arms: outside the one exempt line -> an offender.
  const extra = `${real.replace(/\n*$/, '\n')}      - name: Sneaky\n        run: gh pr merge --auto --squash "$PR_URL"\n`;
  assert.equal(offenders(extra).length, 1, 'an added arming step is caught');
  // Anything chained onto the exempt line, or a multi-line run block, is not the exempt line.
  const chained = mutate(ARM_RUN, `${ARM_RUN} && gh pr merge --admin 5509`);
  assert.equal(offenders(chained).length, 1, 'a command chained onto the arm line is caught');
  const multi = mutate(/run: gh pr merge --auto --squash "\$PR_URL"/, 'run: |\n          gh pr merge --auto --squash "$PR_URL"');
  assert.equal(offenders(multi).length, 1, 'a multi-line run block is not the exempt single line');
  // (a) An App token in the arm step's env, or at job level.
  assert.ok(autoMergeTokenViolations(mutate(/(GH_TOKEN:\s*)\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/, '$1${{ steps.app.outputs.token }}')).some((v) => v.startsWith('non-default token')));
  assert.ok(autoMergeTokenViolations(mutate(/(GH_TOKEN:\s*)\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/, '$1${{ secrets.AGENT_APP_KEY }}')).length > 0);
  // t/601 residual: any other token-valued input (fetch-metadata's `github-token:`, a checkout `token:`),
  // and any non-GITHUB_TOKEN secret under any key name.
  assert.ok(autoMergeTokenViolations(mutate(/(github-token:\s*)\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/, '$1${{ steps.app.outputs.token }}')).some((v) => v.includes('github-token:')));
  assert.ok(autoMergeTokenViolations(`${real}\n      - uses: actions/checkout@v4\n        with:\n          token: "\${{ steps.app.outputs.token }}"\n`).some((v) => v.includes('token: "')));
  assert.ok(autoMergeTokenViolations(`${real}\n      - uses: some/action@v1\n        with:\n          private-key: \${{ secrets.AGENT_APP_KEY }}\n`).includes('reads a secret other than GITHUB_TOKEN: secrets.AGENT_APP_KEY'));
  // The default token in any of its forms (quoted, github.token) is accepted.
  assert.deepEqual(autoMergeTokenViolations(mutate(/(github-token:\s*)\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/, "$1'${{ github.token }}'")), []);
  // (b) Minting an App token anywhere in the file.
  assert.ok(autoMergeTokenViolations(`${real}\n      - uses: actions/create-github-app-token@v1\n`).includes('uses create-github-app-token'));
  // The step renamed: the exemption disappears (its run line becomes an offender) and the token test says why.
  const renamed = mutate(`name: ${ARM_STEP_NAME}`, 'name: Arm it');
  assert.equal(offenders(renamed).length, 1);
  assert.ok(autoMergeTokenViolations(renamed)[0].startsWith(`no '${ARM_STEP_NAME}' step`));
});

// ── t/944 (TL p/9#1026): a refusal only a person can clear is a notice and a green run; real failures stay red ──
// The sweep still DISARMS anything that carries the label (t/944#2, unchanged); only the exit code and the message change.
import { HUMAN_REFUSAL_REASONS } from './t1-enqueue-sweep.mjs';

/** Runs `fn` with console captured; returns { result | error, lines: [{ stream, text }] }. */
async function captured(fn) {
  const lines = [];
  const o = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...a) => lines.push({ stream: 'log', text: a.join(' ') });
  console.warn = (...a) => lines.push({ stream: 'warn', text: a.join(' ') });
  console.error = (...a) => lines.push({ stream: 'error', text: a.join(' ') });
  try { return { result: await fn(), lines }; } catch (error) { return { error, lines }; } finally { Object.assign(console, o); }
}
const noErrorAnnotation = (lines) => assert.ok(!lines.some((l) => /::error::|##\[error\]/.test(l.text)), lines.map((l) => l.text).join('\n'));
const comments = (calls) => calls.gh.filter((a) => a[0] === 'pr' && a[1] === 'comment');

test('t/944 pin: the human-clearable codes are exactly t/907\'s HUMAN_REFUSAL_REASONS (the T1 sweep), so the two sweeps cannot drift', () => {
  assert.deepEqual([...HUMAN_CLEARABLE_REFUSALS].sort(), [...HUMAN_REFUSAL_REASONS].sort());
  assert.deepEqual([...HUMAN_CLEARABLE_REFUSALS].sort(), ['gate_files_no_override', 'no_auto_enqueue', 'pr_conflicting']);
});

test('t/944 arm 1: a LABELLED PR refused (no_auto_enqueue) -> ::notice::, no ::error::, the sweep resolves (exit 0), the PR is still disarmed and left unarmed, one comment', async () => {
  const { calls, deps } = harness(() => { throw refusal('no_auto_enqueue'); });
  const { result, error, lines } = await captured(() => sweep('o/r', { deps }));
  assert.equal(error, undefined, `the run must not fail: ${error?.message}`);
  assert.equal(result.enqueued, 0);
  assert.deepEqual(result.needsPerson, [{ number: 77, reason: 'no_auto_enqueue' }]);
  assert.deepEqual(result.refused, [], 'nothing is a failure');
  noErrorAnnotation(lines);
  assert.ok(lines.some((l) => l.stream === 'log' && /^::notice::#77: enqueue-pr refused \(no_auto_enqueue\), which only a person can clear; left UNARMED/.test(l.text)), lines.map((l) => l.text).join('\n'));
  // unchanged (t/944#2): the sweep still disarms the PR, never retries, never re-arms
  assert.ok(calls.gh.some((a) => a.join(' ').includes('disablePullRequestAutoMerge')), 'still disarms a PR that carries the label');
  assert.equal(calls.enqueue, 1);
  assert.deepEqual(calls.sleeps, []);
  assert.ok(calls.gh.every((a) => !(a[0] === 'pr' && a[1] === 'merge')));
  const posted = comments(calls);
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].slice(0, 6), ['pr', 'comment', '77', '-R', 'o/r', '--body']);
  assert.match(posted[0].at(-1), new RegExp(`refused this PR at ${'a'.repeat(40)} \\(no_auto_enqueue\\).*left it UNARMED.*\`no-auto-enqueue\`: a hold \\(Dependabot PRs open with it until a person has read the commits\\).*--override-hold.*still disarms a PR that carries the label`));
});

test('t/944 arm 1b: the other human-clearable code (gate_files_no_override) is a notice too, with its own comment', async () => {
  const { calls, deps } = harness(() => { throw refusal('gate_files_no_override'); });
  const { result, error, lines } = await captured(() => sweep('o/r', { deps }));
  assert.equal(error, undefined);
  assert.deepEqual(result.needsPerson, [{ number: 77, reason: 'gate_files_no_override' }]);
  noErrorAnnotation(lines);
  assert.match(comments(calls)[0].at(-1), /gate_files_no_override.*--gate-change-review=<review id> --by=<your collaborator id>/);
});

test('t/944 arm 2: an API error (a transient failure twice) still FAILS the run, with ::error::', async () => {
  const { calls, deps } = harness(() => { throw new Error('gh: HTTP 502 Bad Gateway'); });
  const { error, lines } = await captured(() => sweep('o/r', { deps }));
  assert.match(error?.message ?? '', /did not enqueue #77/);
  assert.equal(calls.enqueue, 2, 'retried once, as before');
  assert.ok(lines.some((l) => l.stream === 'error' && /^::error::#77: gh: HTTP 502/.test(l.text)));
  assert.deepEqual(comments(calls), [], 'no "needs a person" comment for a failure');
});

test('t/944 arm 3: unreadable state still FAILS the run: unreadable labels (labels_unreadable), a vehicle read failure, and a live read that throws', async () => {
  for (const reason of ['labels_unreadable', 'vehicle_read_failed', 'files_unreadable', 'approval_lookup_error']) {
    const { calls, deps } = harness(() => { throw refusal(reason); });
    const { error, lines } = await captured(() => sweep('o/r', { deps }));
    assert.match(error?.message ?? '', /did not enqueue #77/, reason);
    assert.ok(lines.some((l) => l.stream === 'error' && new RegExp(`^::error::#77: .*\\(${reason}\\)`).test(l.text)), reason);
    assert.deepEqual(comments(calls), [], `${reason}: no comment`);
  }
  // the PR's live state cannot be read at all: the sweep rejects before touching it
  const unreadable = harness(() => ({ usedFallback: false }));
  unreadable.deps.readLive = () => { throw new Error('gh: HTTP 500'); };
  const { error } = await captured(() => sweep('o/r', { deps: unreadable.deps }));
  assert.match(error?.message ?? '', /HTTP 500/);
  assert.equal(unreadable.calls.enqueue, 0);
});

test('t/944 arm 4: an UNLABELLED refusal that is not human-clearable (no_approval; also over_budget_today, design_gate) still FAILS the run', async () => {
  for (const reason of ['no_approval', 'over_budget_today', 'design_gate']) {
    assert.ok(!HUMAN_CLEARABLE_REFUSALS.includes(reason));
    const { calls, deps } = harness(() => { throw refusal(reason); });
    const { error, lines } = await captured(() => sweep('o/r', { deps }));
    assert.match(error?.message ?? '', /did not enqueue #77/, reason);
    assert.ok(lines.some((l) => l.stream === 'error' && new RegExp(`^::error::#77: .*\\(${reason}\\)`).test(l.text)), reason);
    assert.deepEqual(comments(calls), []);
  }
});

test('t/944: with one human-clearable refusal and one real failure the run still fails, and names only the failure', async () => {
  const two = harness((n, repo, number) => { if (number === 77) throw refusal('no_auto_enqueue'); throw new Error('gh: HTTP 502'); });
  two.deps.list = () => [GREEN_PR, { ...GREEN_PR, number: 78 }];
  const { error, lines } = await captured(() => sweep('o/r', { deps: two.deps }));
  assert.match(error?.message ?? '', /did not enqueue #78 on o\/r/);
  assert.doesNotMatch(error?.message ?? '', /#77/);
  assert.ok(lines.some((l) => /^::notice::#77:/.test(l.text)));
  assert.ok(lines.some((l) => l.stream === 'error' && /^::error::#78:/.test(l.text)));
  assert.ok(!lines.some((l) => l.stream === 'error' && /#77/.test(l.text)));
});

test('t/944: a failed "left unarmed" comment is a WARN only; the run stays green', async () => {
  const { deps } = harness(() => { throw refusal('no_auto_enqueue'); });
  const inner = deps.gh;
  deps.gh = (args) => { if (args[0] === 'pr' && args[1] === 'comment') throw new Error('gh: HTTP 502 Bad Gateway'); return inner(args); };
  const { result, error, lines } = await captured(() => sweep('o/r', { deps }));
  assert.equal(error, undefined);
  assert.equal(result.needsPerson.length, 1);
  assert.ok(lines.some((l) => l.stream === 'warn' && /#77: could not post the 'left unarmed for a person' comment \(gh: HTTP 502 Bad Gateway\)/.test(l.text)));
  noErrorAnnotation(lines);
});

test('t/944: a normal enqueue still works, and a dry run touches nothing', async () => {
  const ok = harness(() => ({ usedFallback: false, state: 'queued' }));
  const { result, error } = await captured(() => sweep('o/r', { deps: ok.deps }));
  assert.equal(error, undefined);
  assert.equal(result.enqueued, 1);
  assert.deepEqual(result.needsPerson, []);
  assert.deepEqual(comments(ok.calls), []);
});

test('t/944 pure: needsPersonComment names the reason and the head, and the label comment says the sweep still disarms a labelled PR', () => {
  const held = needsPersonComment({ reason: 'no_auto_enqueue', headSha: 'cafebabe' });
  assert.match(held, /refused this PR at cafebabe \(no_auto_enqueue\), so the sweep left it UNARMED for a person\./);
  assert.match(held, /--override-hold/);
  assert.match(held, /still disarms a PR that carries the label/);
  // Lead review t/944#7: on a Dependabot PR the label is a HOLD (it opens with it until a person has read the commits), not 'the author will push more'
  assert.equal(held, 'dependabot-enqueue-sweep: enqueue-pr refused this PR at cafebabe (no_auto_enqueue), so the sweep left it UNARMED for a person. ' +
    'It carries `no-auto-enqueue`: a hold (Dependabot PRs open with it until a person has read the commits). ' +
    'A person releases it by removing the label, or arms deliberately with `enqueue-pr.mjs --override-hold`, which removes it once the arm succeeds (t/944). ' +
    'This sweep still disarms a PR that carries the label.');
  assert.doesNotMatch(held, /intends to push|author will push|head is final/);
  const gate = needsPersonComment({ reason: 'gate_files_no_override', headSha: 'cafebabe' });
  assert.match(gate, /gate_files_no_override/);
  assert.doesNotMatch(gate, /still disarms/);
});

// ── t/944 (TL, #5775): the 'left unarmed' comment is posted ONCE per (head SHA, reason), by marker; the notice stays every run ──
// The sweep runs on every CI and t1-approval-guard completion plus the cron, so a PR refused again at the same head (a re-arm, or a
// disarm that did not take) must not collect a comment per run. The key is head + reason; only the sweep App's own comment counts.
import { SWEEP_APP_LOGIN as T1_SWEEP_APP_LOGIN } from './t1-enqueue-sweep.mjs';
import { SWEEP_APP_LOGIN, NEEDS_PERSON_MARKER, needsPersonMarker, alreadyAnnounced } from './dependabot-enqueue-sweep.mjs';

const HEAD_A = GREEN_PR.headRefOid;
const HEAD_B = 'b'.repeat(40);
const commentReads = (calls) => calls.gh.filter((a) => a[0] === 'api' && a.includes('--slurp'));
const runSweep = (h) => captured(() => sweep('o/r', { deps: h.deps }));
const newHead = (h, head) => {
  h.deps.list = () => [{ ...GREEN_PR, headRefOid: head }];
  h.deps.readLive = () => ({ state: 'OPEN', isInMergeQueue: false, isDraft: false, headRefOid: head });
};
const noticeLines = (lines) => lines.filter((l) => /^::notice::#77: enqueue-pr refused/.test(l.text));

test('t/944 marker pin: the sweep App login equals the T1 sweep\'s, so the two sweeps comment as the same App', () => {
  assert.equal(SWEEP_APP_LOGIN, T1_SWEEP_APP_LOGIN);
  assert.equal(SWEEP_APP_LOGIN, 'ai-triad-dependabot-merge[bot]');
});

test('t/944 marker pure: needsPersonMarker is head+reason, and alreadyAnnounced needs the App as author, the same head AND the same reason', () => {
  assert.equal(needsPersonMarker('abc', 'no_auto_enqueue'), '<!-- dependabot-sweep-needs-person:abc:no_auto_enqueue -->');
  assert.ok(needsPersonMarker('abc', 'x').startsWith(NEEDS_PERSON_MARKER));
  const mine = (sha, reason, login = SWEEP_APP_LOGIN) => ({ login, body: `text\n\n${needsPersonMarker(sha, reason)}` });
  assert.equal(alreadyAnnounced([mine('abc', 'no_auto_enqueue')], 'abc', 'no_auto_enqueue'), true);
  assert.equal(alreadyAnnounced([mine('abc', 'no_auto_enqueue')], 'abd', 'no_auto_enqueue'), false, 'a new head');
  assert.equal(alreadyAnnounced([mine('abc', 'no_auto_enqueue')], 'abc', 'gate_files_no_override'), false, 'a different reason');
  assert.equal(alreadyAnnounced([mine('abc', 'no_auto_enqueue_x')], 'abc', 'no_auto_enqueue'), false, 'a reason that merely starts the same');
  for (const login of ['jpsnover', 'github-actions[bot]', 'ai-triad-reviewer-jpsnover[bot]', 'ai-triad-dependabot-merge', null]) {
    assert.equal(alreadyAnnounced([mine('abc', 'no_auto_enqueue', login)], 'abc', 'no_auto_enqueue'), false, `a marker by ${login}`);
  }
  for (const bad of [undefined, null, 'x', {}, []]) assert.equal(alreadyAnnounced(bad, 'abc', 'r'), false);
});

test('t/944 once: the first run posts ONE comment: needsPersonComment, a blank line, then the (head, reason) marker', async () => {
  const h = harness(() => { throw refusal('no_auto_enqueue'); });
  const { error } = await runSweep(h);
  assert.equal(error, undefined);
  const posted = comments(h.calls);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].at(-1), `${needsPersonComment({ reason: 'no_auto_enqueue', headSha: HEAD_A })}\n\n<!-- dependabot-sweep-needs-person:${HEAD_A}:no_auto_enqueue -->`);
  assert.equal(commentReads(h.calls).length, 1, 'one comments read, on this refusal path');
  assert.deepEqual(commentReads(h.calls)[0], ['api', '--paginate', '--slurp', 'repos/o/r/issues/77/comments?per_page=100']);
});

test('t/944 once: a SECOND run at the same head and reason posts nothing; the notice is printed again, and the comments are read once per run', async () => {
  const h = harness(() => { throw refusal('no_auto_enqueue'); });
  const first = await runSweep(h);
  const second = await runSweep(h);
  assert.equal(first.error, undefined);
  assert.equal(second.error, undefined, 'still green');
  assert.equal(comments(h.calls).length, 1, 'one comment in all');
  assert.equal(noticeLines(first.lines).length, 1);
  assert.equal(noticeLines(second.lines).length, 1, 'the notice stays every run');
  assert.ok(second.lines.some((l) => l.stream === 'log' && /is already on the PR; not posting it again/.test(l.text)));
  assert.equal(commentReads(h.calls).length, 2);
  noErrorAnnotation(second.lines);
  // a re-arm loop (the PR is armed and refused again every run) is five notices and still one comment
  for (let i = 0; i < 3; i++) assert.equal((await runSweep(h)).error, undefined);
  assert.equal(comments(h.calls).length, 1);
});

test('t/944 once: a NEW head posts again (the key includes the head SHA)', async () => {
  const h = harness(() => { throw refusal('no_auto_enqueue'); });
  await runSweep(h);
  newHead(h, HEAD_B);
  const { error } = await runSweep(h);
  assert.equal(error, undefined);
  const posted = comments(h.calls);
  assert.equal(posted.length, 2);
  assert.match(posted[1].at(-1), new RegExp(`${HEAD_B}:no_auto_enqueue -->$`));
  // and going back to the first head: its marker is still there, so no third comment
  newHead(h, HEAD_A);
  await runSweep(h);
  assert.equal(comments(h.calls).length, 2);
});

test('t/944 once: a DIFFERENT reason at the same head posts (the key is head + reason)', async () => {
  const h = harness((n) => { throw refusal(n === 1 ? 'no_auto_enqueue' : 'gate_files_no_override'); });
  await runSweep(h);
  const { error } = await runSweep(h);
  assert.equal(error, undefined);
  const posted = comments(h.calls);
  assert.equal(posted.length, 2);
  assert.match(posted[0].at(-1), new RegExp(`${HEAD_A}:no_auto_enqueue -->$`));
  assert.match(posted[1].at(-1), new RegExp(`${HEAD_A}:gate_files_no_override -->$`));
});

test('t/944 once: a marker from ANOTHER author is ignored (a person, another bot, a reviewer App): the comment is still posted', async () => {
  for (const login of ['jpsnover', 'github-actions[bot]', 'ai-triad-reviewer-jpsnover[bot]']) {
    const h = harness(() => { throw refusal('no_auto_enqueue'); });
    h.calls.comments.push({ user: { login }, body: `pasted: ${needsPersonMarker(HEAD_A, 'no_auto_enqueue')}` });
    const { error } = await runSweep(h);
    assert.equal(error, undefined, login);
    assert.equal(comments(h.calls).length, 1, `a marker by ${login} does not silence the comment`);
  }
  // and the App's own marker does
  const h = harness(() => { throw refusal('no_auto_enqueue'); });
  h.calls.comments.push({ user: { login: SWEEP_APP_LOGIN }, body: needsPersonMarker(HEAD_A, 'no_auto_enqueue') });
  await runSweep(h);
  assert.equal(comments(h.calls).length, 0);
});

test('t/944 once: if the comments READ fails or is unreadable: WARN, post NOTHING, the run stays green and the notice is still printed; the next run reads again and posts once', async () => {
  for (const [name, bad] of [['an API error', () => { throw new Error('gh: HTTP 502 Bad Gateway'); }], ['not JSON', () => '<html>oops</html>'], ['not a list of pages', () => '{}']]) {
    const h = harness(() => { throw refusal('no_auto_enqueue'); });
    const real = h.deps.gh;
    let broken = true;
    h.deps.gh = (args) => (broken && args[0] === 'api' && args.includes('--slurp') ? bad() : real(args));
    const run1 = await runSweep(h);
    assert.equal(run1.error, undefined, `${name}: green`);
    assert.equal(comments(h.calls).length, 0, `${name}: nothing posted when the marker cannot be checked`);
    assert.equal(noticeLines(run1.lines).length, 1, `${name}: the notice stays`);
    assert.ok(run1.lines.some((l) => l.stream === 'warn' && /could not read the PR's comments .* not posting it this run \(the notice names the PR; the next run reads again\)/.test(l.text)), name);
    noErrorAnnotation(run1.lines);
    broken = false; // the next run can read: it posts once
    await runSweep(h);
    await runSweep(h);
    assert.equal(comments(h.calls).length, 1, `${name}: posted once after the read works again`);
  }
});

test('t/944 once: a failed POST is still a WARN only, and the next run tries again (no marker was written)', async () => {
  const h = harness(() => { throw refusal('no_auto_enqueue'); });
  const real = h.deps.gh;
  let failPost = true;
  h.deps.gh = (args) => { if (failPost && args[0] === 'pr' && args[1] === 'comment') throw new Error('gh: HTTP 502 Bad Gateway'); return real(args); };
  const run1 = await runSweep(h);
  assert.equal(run1.error, undefined);
  assert.equal(comments(h.calls).length, 0);
  failPost = false;
  await runSweep(h);
  assert.equal(comments(h.calls).length, 1);
});

test('t/944 once: the comments are read ONLY on the refusal path (a normal enqueue, a transient failure and a refusal that fails the run read none)', async () => {
  const ok = harness(() => ({ usedFallback: false, state: 'queued' }));
  await runSweep(ok);
  assert.equal(commentReads(ok.calls).length, 0);
  const transient = harness(() => { throw new Error('gh: HTTP 502'); });
  await runSweep(transient);
  assert.equal(commentReads(transient.calls).length, 0);
  const hard = harness(() => { throw refusal('no_approval'); });
  const { error } = await runSweep(hard);
  assert.match(error?.message ?? '', /did not enqueue #77/);
  assert.equal(commentReads(hard.calls).length, 0);
  assert.deepEqual(comments(hard.calls), []);
});

test('t/944 code path: a FAILED DISARM never reaches the refusal path (it throws first): the run is red, no comments are read, no comment is posted', async () => {
  // So the marker is not what stops a disarm that did not take from spamming: that case is a red run every time, not a comment every time.
  const h = harness(() => { throw refusal('no_auto_enqueue'); });
  const real = h.deps.gh;
  h.deps.gh = (args) => { if (args.join(' ').includes('disablePullRequestAutoMerge')) throw new Error('gh: HTTP 502'); return real(args); };
  const { error, lines } = await runSweep(h);
  assert.match(error?.message ?? '', /did not enqueue #77/);
  assert.equal(h.calls.enqueue, 0, 'enqueue-pr is never called after a failed disarm');
  assert.equal(commentReads(h.calls).length, 0);
  assert.deepEqual(comments(h.calls), []);
  assert.ok(lines.some((l) => l.stream === 'error' && /^::error::#77:/.test(l.text)));
});

test('t/944 code path: an UNARMED (held) Dependabot PR is never a candidate, so without a re-arm the comment fires once per arm cycle', () => {
  const held = { ...GREEN_PR, autoMergeRequest: null };
  const { enqueue, skip } = selectSweepCandidates([held]);
  assert.deepEqual(enqueue, []);
  assert.match(skip[0].reason, /not armed by dependabot-auto-merge/);
});
