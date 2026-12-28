// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4103, e/291: the tier-check skew fallback must judge R1 with SELF-CONTAINED code in the
// workflow, never the PR's own (head) predicate module. These tests extract the exact
// BEGIN/END r1-inline block from .github/workflows/tier-check.yml and run it, so they test the
// code the workflow actually executes, not a copy of it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { consultHoldLabelAction, checkApiVersion, TIER_CHECK_API } from './tier-check-predicate.mjs';
// t/2647#5: the combined-route test reaches the exports by property access, so a base tip that
// predates an export reads as undefined (a clean per-test failure) instead of a load-time error.
import * as predicateModule from './tier-check-predicate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const workflow = readFileSync(path.join(root, '.github', 'workflows', 'tier-check.yml'), 'utf8');
const config = JSON.parse(readFileSync(path.join(root, '.github', 'ci', 'tier-paths.json'), 'utf8'));

function extractBlock() {
  const start = workflow.indexOf('// BEGIN r1-inline');
  const end = workflow.indexOf('// END r1-inline');
  assert.ok(start >= 0 && end > start, 'r1-inline markers must exist in tier-check.yml');
  return workflow.slice(start, end);
}

function loadInline() {
  // eslint-disable-next-line no-new-func
  return new Function(`${extractBlock()}\nreturn inlineR1Fallback;`)();
}

function extractRequirementsNoteBlock() {
  const start = workflow.indexOf('// BEGIN requirements-note');
  const end = workflow.indexOf('// END requirements-note');
  assert.ok(start >= 0 && end > start, 'requirements-note markers must exist in tier-check.yml');
  return workflow.slice(start, end);
}

function loadTierRequirementsNote() {
  // eslint-disable-next-line no-new-func
  return new Function(`${extractRequirementsNoteBlock()}\nreturn tierRequirementsNote;`)();
}

const files = (...names) => names.map((filename) => ({ filename, status: 'modified' }));

test('the inline fallback imports and references no predicate module (head or base)', () => {
  // Code lines only: the block's comment legitimately names the old head call it replaces.
  const block = extractBlock().split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  for (const banned of ['import(', 'require(', 'headModule', 'baseModule', 'evaluateR1Only', 'factsFromListFiles', 'extractTier']) {
    assert.ok(!block.includes(banned), `inline block must not reference ${banned}`);
  }
});

test('r1FallbackCheck calls the inline fallback, not the head module', () => {
  const fn = workflow.slice(workflow.indexOf('async function r1FallbackCheck'), workflow.indexOf('if (baseConfigText === null)'));
  assert.match(fn, /inlineR1Fallback\(files, pr\.body, config\)/);
  assert.ok(!fn.includes('headModule'), 'r1FallbackCheck must not use headModule');
});

test('ATTACK ARM: a predicate-only PR that bumps TIER_CHECK_API and stubs evaluateR1Only still gets R1', () => {
  // The skew path is reached because the head bumped TIER_CHECK_API. Whatever the head module
  // now says (a stubbed evaluateR1Only returning no hits), the fallback never consults it.
  const inline = loadInline();
  const r = inline(files('operations/devops/tier-check-predicate.mjs'), 'Tier: T1 (small fix)', config);
  assert.equal(r.pass, false);
  assert.deepEqual(r.comments, ['R1: touches operations/devops/tier-check-predicate.mjs, must declare Tier: T2']);
});

test('CONTROL: a non-R1 PR on the same skew path stays a clean skip', () => {
  const r = loadInline()(files('lib/debate/aiAdapter.ts', 'docs/notes.md'), 'Tier: T0', config);
  assert.equal(r.pass, true);
  assert.deepEqual(r.comments, []);
});

test('an R1 path declared T2 passes', () => {
  const r = loadInline()(files('.github/ci/tier-paths.json'), 'Tier: T2 (gate config)', config);
  assert.equal(r.pass, true);
});

test('R1 globs match (Move-PiCredential*.ps1) and a missing tier line still fails', () => {
  const r = loadInline()(files('operations/devops/Move-PiCredentialToKeePass.ps1'), 'no tier line here', config);
  assert.equal(r.pass, false);
  assert.equal(r.tier, null);
});

test('reads the REST listFiles field `filename`, ignoring malformed entries', () => {
  const r = loadInline()([{ path: '.github/ci/tier-paths.json' }, null, { filename: 'README.md' }], 'Tier: T0', config);
  assert.equal(r.pass, true, 'an entry with only `path` (the GraphQL shape) must not count');
});

// ── e/291 SO C1: the head predicate is never imported anywhere in the step ──────────────────
function scriptCodeLines() {
  return workflow.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
}

// t/4182: the import() check above only ever caught `import()`. A `require(` or a
// `createRequire(...)(...)` of the head predicate text (e.g. the path read at
// `GITHUB_WORKSPACE/.../tier-check-predicate.mjs`) would execute the untrusted head code just
// as surely, and this test previously would not have noticed. Pure, so a fixture string can
// drive it without a real workflow file.
function structureIssues(code) {
  const issues = [];
  const imports = code.match(/import\([^)]*\)/g) ?? [];
  // Exactly two imports, both base-tip temp files (git show, never the PR tree): the predicate,
  // and the t/4819 GitHub retry helper (github-retry-workflow.test.mjs pins its git-show source).
  const allowed = ['import(pathToFileURL(helperPath)', 'import(pathToFileURL(predicatePath)'];
  if (!(imports.length === allowed.length && [...imports].sort().every((imp, i) => imp === allowed[i]))) {
    issues.push(`unexpected imports: ${imports.join(' | ')}`);
  }
  if (code.includes('headModule')) issues.push('no headModule binding may exist');
  const headRequires = [...code.matchAll(/require\(([^)]*)\)/g)].filter(([, arg]) => arg.includes('tier-check-predicate'));
  if (headRequires.length) issues.push(`head predicate must not be require()'d: ${headRequires.map((m) => m[0]).join(', ')}`);
  if (code.includes('createRequire')) {
    issues.push("createRequire must not appear (it can dynamically require the head predicate, bypassing the text-read discipline)");
  }
  return issues;
}

test('C1: the whole step imports only the BASE copy (a temp file), never the head predicate', () => {
  const code = scriptCodeLines();
  assert.deepEqual(structureIssues(code), []);
  assert.match(code, /readFromHead\('operations\/devops\/tier-check-predicate\.mjs'\)/,
    'the head predicate is read as TEXT, through the API (t/4266 P1 -- never a local checkout of the head)');
  assert.match(code, /baseModule\.checkApiVersion\(baseModule\.TIER_CHECK_API, headApi\)/, 'the version check runs base code');
});

test('RED ARM (t/4819): the two allowed base-tip imports plus any third import still fail the structure check', () => {
  const fixture = `
    await import(pathToFileURL(helperPath).href);
    await import(pathToFileURL(predicatePath).href);
    await import(pathToFileURL(headPredicatePath).href);
  `;
  assert.ok(structureIssues(fixture).some((i) => i.startsWith('unexpected imports')));
  const swapped = `
    await import(pathToFileURL(helperPath).href);
    await import(pathToFileURL(headPredicatePath).href);
  `;
  assert.ok(structureIssues(swapped).some((i) => i.startsWith('unexpected imports')), 'helper + a non-predicate import must fail');
});

// ── t/4266 P1: pull_request_target migration -- the workflow file itself is sourced from
// `main`, never the PR, and the job never checks out or git-diffs the PR's head commit ──────
test('P1: triggers on pull_request_target, not pull_request (a PR can no longer disable evaluation by editing this file)', () => {
  assert.match(workflow, /^on:\s*\n\s*pull_request_target:/m);
  assert.ok(!/^\s*pull_request:\s*\n\s*types:/m.test(workflow), 'must not also trigger on plain pull_request');
});

test('P1: checkout never persists credentials, and the step never shells `git diff`/`git show` against the head SHA', () => {
  assert.match(workflow, /persist-credentials:\s*false/);
  const code = scriptCodeLines();
  assert.ok(!/git (diff|show) \$\{?headSha/.test(code) && !code.includes('git diff ${baseSha} ${headSha}'),
    'the head commit must never be passed to a local git diff/show -- only to the API (readFromHead/getContent)');
  assert.match(code, /repos\.getContent\(\{ owner, repo, path: repoPath, ref: headSha \}\)/, 'the head is read via the Contents API');
});

test('P1: R2a/R2c diff lines come from the already-fetched pulls.listFiles patch, never a local git diff', () => {
  const code = scriptCodeLines();
  assert.match(code, /filesByPath\.get\(path\)\?\.patch/);
  assert.ok(!code.includes('git diff'), 'no git diff invocation may remain in the step');
});

// ── t/4266: the self-test suite moved to ci.yml's gate-self-health job (plain pull_request,
// zero permissions). This job must have no knowledge of it at all -- a PR that rewrites its own
// predicate's test file to always pass cannot influence THIS verdict, because this job never
// reads any test result and never executes any PR-authored test file in the first place ──────
test('P2 fix 4 (t/4266#13) + t/544: comments trigger directly, and reviews arrive via the relay (workflow_run), so R6 re-evaluates once approval arrives (no deadlock)', () => {
  // `edited`, `deleted` and `dismissed` (SO condition on #5176): withdrawn evidence must re-evaluate.
  assert.match(workflow, /^\s*issue_comment:\s*\n\s*types: \[created, edited, deleted\]/m);
  assert.match(workflow, /^\s*workflow_run:\s*\n\s*workflows: \[t1-approval-review-relay\]\s*\n\s*types: \[completed\]/m);
  const relay = readFileSync(path.join(root, '.github', 'workflows', 't1-approval-review-relay.yml'), 'utf8');
  assert.match(relay, /^\s*pull_request_review:\s*\n\s*types: \[submitted, dismissed\]/m, 'the relay carries both review actions, dismissal included');
});

// ── t/544 (TL p/143#30): a review evaluates with MAIN's workflow and predicate, never the head's ──
const onBlock = () => workflow.slice(workflow.indexOf('\non:\n'), workflow.indexOf('\npermissions:'));

test('t/544: no trigger runs this file from the PR side (no pull_request_review, no pull_request); reviews come by workflow_run, which runs main\'s file', () => {
  const on = onBlock();
  assert.doesNotMatch(on, /^\s*pull_request_review:/m, 'a pull_request_review run takes the workflow from the PR head (the #5482 stale-copy crash)');
  assert.doesNotMatch(on, /^\s*pull_request:/m);
  assert.match(on, /^\s*pull_request_target:/m);
  assert.match(on, /^\s*workflow_run:/m);
  // The relay that triggers it holds no permissions and runs nothing but an echo, so a PR that edits
  // the relay can at most add or drop a re-evaluation; it cannot choose the code that evaluates.
  const relay = readFileSync(path.join(root, '.github', 'workflows', 't1-approval-review-relay.yml'), 'utf8');
  assert.match(relay, /^permissions: \{\}$/m);
  assert.equal((relay.match(/^\s+run: /gm) || []).length, 1);
  assert.doesNotMatch(relay, /uses:|github-script|actions\/checkout/);
});

test('t/544: on a relay run, the predicate still loads from the base branch tip (git show <baseTip>), never the PR head', () => {
  const code = scriptCodeLines();
  assert.match(code, /git show \$\{baseTipSha\}:/, 'modules come from the base tip');
  assert.doesNotMatch(code, /git show \$\{headSha\}|git show \$\{pr\.head\.sha\}|ref: \$\{\{ github\.event\.workflow_run\.head/);
  assert.deepEqual(structureIssues(code), [], 'the one-predicate-import structure check still passes');
});

// The resolver from the workflow itself, run against fakes (the shipped code, not a copy).
function loadResolver(payload, apiPrs = []) {
  const m = /\n {12}async function resolvePrNumber\(\) \{[\s\S]*?\n {12}\}\n/.exec(workflow);
  assert.ok(m, 'resolvePrNumber is defined');
  const calls = [];
  const github = { rest: { repos: { listPullRequestsAssociatedWithCommit: async (a) => { calls.push(a); return { data: apiPrs }; } } } };
  const fn = new Function('context', 'github', 'owner', 'repo', 'retry', `${m[0]}\nreturn resolvePrNumber;`)({ payload }, github, 'o', 'r', (label, f) => f());
  return { fn, calls };
}
const wr = (over = {}) => ({ workflow_run: { event: 'pull_request_review', head_sha: 'h'.repeat(40), head_repository: { full_name: 'o/r' }, pull_requests: [{ number: 7 }], ...over } });

test('t/544: the relay run resolves its PR under the guard\'s rules (same-repo pull_requests, else the open PR at head_sha; other events ignored)', async () => {
  assert.equal(await loadResolver(wr()).fn(), 7);
  const fork = loadResolver(wr({ head_repository: { full_name: 'evil/r' }, pull_requests: [{ number: 99 }] }), [{ number: 8, state: 'open', head: { sha: 'h'.repeat(40) } }]);
  assert.equal(await fork.fn(), 8, 'a fork run ignores pull_requests[0] and asks the API');
  assert.equal(fork.calls.length, 1);
  assert.equal(await loadResolver(wr({ event: 'push' })).fn(), null, 'only the relay\'s pull_request_review runs re-evaluate');
  assert.equal(await loadResolver(wr({ pull_requests: [], head_repository: { full_name: 'o/r' } }), [{ number: 3, state: 'closed', head: { sha: 'h'.repeat(40) } }]).fn(), null);
});

test('t/544: a stale relay run (the PR moved since the review) is skipped before anything is posted', () => {
  const run = workflow.slice(workflow.indexOf('async function run()'));
  const iGet = run.indexOf("retry('pulls.get'");
  const iStale = run.indexOf('if (relayHead && headSha !== relayHead)');
  const iFirstPost = run.search(/postVerdictComment\(|createComment|updateComment/);
  assert.ok(iGet > 0 && iStale > iGet && iStale < iFirstPost, 'pulls.get, then the stale check, then any post');
  assert.match(run.slice(iStale, iStale + 300), /return;/);
});

test('P2 fix 4: issue_comment is filtered to PRs via resolvePrNumber, same shape as t1-approval-guard.yml', () => {
  const code = scriptCodeLines();
  assert.match(code, /context\.payload\.issue && context\.payload\.issue\.pull_request/);
});

test('ATTACK ARM (t/4266): fully decoupled from gate-self-health -- rewriting the self-test to always pass cannot touch the verdict', () => {
  assert.ok(!/needs:\s*\[[^\]]*gate-self-health/.test(workflow), 'tier-check.yml\'s job must not declare a `needs:` on the self-test job');
  assert.ok(!/needs\.gate-self-health/.test(workflow), 'the step must not read gate-self-health\'s outcome');
  assert.ok(!scriptCodeLines().includes('node --test'), 'tier-check.yml must never execute a test suite itself (moved to ci.yml, t/4266)');
});

test('CONTROL: legitimate require() of node builtins in the step preamble does not false-positive', () => {
  // require('url'), require('child_process'), require('fs'), require('os'), require('path')
  // are all present in the real step and must not trip the head-require check.
  const code = scriptCodeLines();
  assert.ok(/require\('url'\)/.test(code) && /require\('path'\)/.test(code), 'fixture precondition: builtin requires are present');
  assert.deepEqual(structureIssues(code), []);
});

test('RED ARM: a fixture require()-ing the head predicate path fails the structure check', () => {
  const fixture = `
    const { pathToFileURL } = require('url');
    import(pathToFileURL(predicatePath));
    const headModuleBad = require(path.join(process.env.GITHUB_WORKSPACE, 'operations', 'devops', 'tier-check-predicate.mjs'));
  `;
  const issues = structureIssues(fixture);
  assert.ok(issues.some((i) => i.includes("head predicate must not be require()'d")), `expected a head-require issue, got: ${issues.join(' | ')}`);
});

test('RED ARM: a fixture using createRequire fails the structure check', () => {
  const fixture = `
    const { createRequire } = require('module');
    const req = createRequire(import.meta.url);
    import(pathToFileURL(predicatePath));
    req('operations/devops/tier-check-predicate.mjs');
  `;
  const issues = structureIssues(fixture);
  assert.ok(issues.some((i) => i.includes('createRequire')), `expected a createRequire issue, got: ${issues.join(' | ')}`);
});

test('C1: the head API is parsed from text; anything malformed reads as null (forces the skew path)', () => {
  const src = /\/(\^export const TIER_CHECK_API[^\n]*?)\/m\.exec/.exec(workflow);
  assert.ok(src, 'the fixed regex must be present in the workflow');
  const re = new RegExp(src[1], 'm');
  const parse = (t) => { const m = re.exec(t); return m ? Number(m[1]) : null; };
  assert.equal(parse('// x\nexport const TIER_CHECK_API = 3;\n'), 3);
  assert.equal(parse('export const TIER_CHECK_API = globalThis.x;'), null, 'a computed value must not parse');
  assert.equal(parse('export let TIER_CHECK_API = 3;'), null);
  assert.equal(parse('  export const TIER_CHECK_API = 3;'), null, 'must be a top-level declaration at line start');
  assert.equal(parse(''), null);
});

// ── e/291 SO C2: a rename away from an R1 path is still an R1 change ──────────────────────
test('C2: a rename AWAY from an R1 path, declared T1, fails (inline fallback)', () => {
  const renamed = [{ filename: 'docs/old-tier-paths.json', previous_filename: '.github/ci/tier-paths.json', status: 'renamed' }];
  const r = loadInline()(renamed, 'Tier: T1', config);
  assert.equal(r.pass, false);
  assert.deepEqual(r.comments, ['R1: touches .github/ci/tier-paths.json, must declare Tier: T2']);
});

test('C2: factsFromListFiles (main path) also judges the previous name of a rename', async () => {
  const { factsFromListFiles, checkR1 } = await import('./tier-check-predicate.mjs');
  const { paths } = factsFromListFiles([{ filename: 'docs/x.yml', previous_filename: '.github/workflows/tier-check.yml', patch: '@@' }]);
  assert.deepEqual(paths, ['docs/x.yml', '.github/workflows/tier-check.yml']);
  assert.equal(checkR1(paths, config), '.github/workflows/tier-check.yml');
});

// ── e/291 SO C3: inline fallback and checkR1 agree on every entry and near-miss ──────────
test('C3: inlineR1Fallback agrees with the predicate checkR1 on every r1 entry, glob sample and near-miss', async () => {
  const { checkR1 } = await import('./tier-check-predicate.mjs');
  const inline = loadInline();
  const candidates = new Set();
  for (const p of config.r1Paths) {
    for (const v of [p, `${p}.bak`, `x/${p}`, p.toUpperCase(), p.slice(1), `${p}/`]) candidates.add(v);
  }
  for (const g of config.r1Globs ?? []) {
    for (const fill of ['', 'X', 'a/b', '.ps1']) candidates.add(g.split('*').join(fill));
    candidates.add(`x/${g.split('*').join('Y')}`);
  }
  assert.ok(candidates.size > 30, 'the parity set must be substantial');
  for (const p of candidates) {
    const fromPredicate = checkR1([p], config) !== null;
    const fromInline = !inline(files(p), 'Tier: T1', config).pass;
    assert.equal(fromInline, fromPredicate, `parity broken for "${p}": inline=${fromInline} predicate=${fromPredicate}`);
  }
});

// ── t/4343: early visibility into what a declared tier still needs before merge ────────────
const FIXTURE_CHANGE_TIERS_URL = 'https://github.com/AI-Rosetta-Stone/ai-triad-research/blob/main/AGENTS.md#change-tiers-and-decision-rights-t4092-pi-approved-2026-10-07';

test('tierRequirementsNote: T1 names the reviewer-App approval (comment accepted during transition) and the enforcing gate', () => {
  const note = loadTierRequirementsNote()('T1', FIXTURE_CHANGE_TIERS_URL);
  assert.match(note, /Approved \(<role>\):/);
  assert.match(note, /reviewer-App review/);
  assert.match(note, /accepted during the transition/);
  assert.match(note, /t1-approval-guard/);
});

test('tierRequirementsNote: T2 names the TL approval path and the PI-only exception, not a bare "PI"', () => {
  const note = loadTierRequirementsNote()('T2', FIXTURE_CHANGE_TIERS_URL);
  assert.match(note, /Second Opinion/);
  assert.match(note, /consult-hold/);
  assert.match(note, /\bTL\b/);
  assert.match(note, /dissents or didn't review/);
  assert.match(note, /PI-only decision/);
  assert.match(note, /consult-hold-guard/);
});

test('both notes render an ABSOLUTE link (not a bare repo-relative AGENTS.md#... that 404s in a PR comment)', () => {
  const t1 = loadTierRequirementsNote()('T1', FIXTURE_CHANGE_TIERS_URL);
  const t2 = loadTierRequirementsNote()('T2', FIXTURE_CHANGE_TIERS_URL);
  for (const note of [t1, t2]) {
    assert.match(note, /https:\/\//, 'the link must be absolute, not repo-relative');
    assert.match(note, /\/blob\/main\/AGENTS\.md#/);
  }
});

test('the call site builds the link from context.serverUrl, not a hardcoded host, and anchors it to blob/main', () => {
  const endIdx = workflow.indexOf('// END requirements-note');
  assert.ok(endIdx >= 0);
  const code = workflow.slice(endIdx, endIdx + 1000);
  assert.match(code, /context\.serverUrl/, 'the URL must come from context.serverUrl, not a hardcoded github.com');
  assert.match(code, /\/blob\/main\/AGENTS\.md#change-tiers-and-decision-rights-t4092-pi-approved-2026-10-07/);
});

test('the Change Tiers heading linked by both notes still exists verbatim in root AGENTS.md', () => {
  const rootAgentsMd = readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.match(rootAgentsMd, /^## Change Tiers and Decision Rights \(t\/4092, PI-approved 2026-10-07\)$/m,
    'the heading the notes link to must still exist verbatim in root AGENTS.md -- a rename here must fail this test, not drift silently');
});

test('CONTROL: tierRequirementsNote returns null for T0 and for an undeclared tier', () => {
  const fn = loadTierRequirementsNote();
  assert.equal(fn('T0'), null);
  assert.equal(fn(null), null);
  assert.equal(fn(undefined), null);
});

// ── t/544 binding (Security p/131#33): the enqueue path never decides on tier-check's check run ──
test('t/544 binding: a forged tier-check result cannot change whether a PR is enqueued (it only adds a T0 warning)', async () => {
  const { approvalFromApiVerdict } = await import('./t1-approval-at-head.mjs');
  const cases = [
    { tier: 'T0', isDraft: false, headSha: 'h', inputs: null },
    { tier: 'T1', isDraft: false, headSha: 'h', inputs: { error: new Error('x') } },
    { tier: 'T2', isDraft: false, headSha: 'h', inputs: { error: new Error('x') } },
    { tier: 'T1', isDraft: true, headSha: 'h', inputs: null },
  ];
  for (const c of cases) {
    const a = approvalFromApiVerdict({ ...c, tierCheckDisagreesOnT0: false });
    const b = approvalFromApiVerdict({ ...c, tierCheckDisagreesOnT0: true });
    assert.deepEqual([a.allow, a.reason], [b.allow, b.reason], `${c.tier}${c.isDraft ? ' draft' : ''}: the tier-check signal changed the decision`);
  }
  // enqueue-pr reads tier-check's run only for T0's warning, and nowhere else.
  const src = readFileSync(path.join(here, 'enqueue-pr.mjs'), 'utf8');
  const uses = src.split('\n').filter((l) => /tierCheckDisagreesAt\(/.test(l) && !/^\s*(\/\/|\*|export function)/.test(l));
  assert.equal(uses.length, 1, uses.join('\n'));
  assert.match(uses[0], /tier === 'T0' \? tierCheckDisagreesAt\(/);
});

// ── t/674 items 4 and 5 ──

test('t/674 item 5: a PR into a non-default branch is skipped with a notice before anything loads from its base', () => {
  const code = scriptCodeLines();
  const skip = code.indexOf('if (pr.base.ref !== defaultBranch)');
  assert.ok(skip > 0, 'the base check exists');
  assert.ok(skip < code.indexOf('git fetch origin ${JSON.stringify(pr.base.ref)}'), 'the check runs before the base is fetched');
  assert.match(code, /core\.notice\(`tier-check: base is '\$\{pr\.base\.ref\}', not \$\{defaultBranch\}/);
  assert.match(code, /context\.payload\.repository\?\.default_branch \|\| 'main'/);
});

// The closure walk from the workflow itself, run against a fake showFromBase.
function runClosure(files) {
  const m = /( {12}const closure = new Map[\s\S]*?\n {12}for \(const \[name, text\] of closure\)[^\n]*\n)/.exec(workflow);
  assert.ok(m, 'the import-closure walk is in the step');
  const written = {};
  const fallbacks = [];
  const fn = new AsyncFunction('basePredicateText', 'showFromBase', 'r1FallbackCheck', 'config', 'fs', 'path', 'tmpDir',
    `${m[1].replace(/^ {12}const closure/, 'const closure').replace(/\breturn;/g, 'return "fallback";')}\nreturn "ok";`);
  const fsFake = { writeFileSync: (p, t) => { written[path.basename(p)] = t; } };
  return fn(files['tier-check-predicate.mjs'], (p) => files[path.basename(p)] ?? null, async (_c, why) => { fallbacks.push(why); }, {}, fsFake, path, '/t')
    .then((r) => ({ r, written, fallbacks }));
}
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

test('t/674 item 4: the whole local import closure is copied from the base, transitively', async () => {
  const { r, written } = await runClosure({
    'tier-check-predicate.mjs': "import { a } from './role-review-verdicts.mjs';\nimport x from 'node:fs';",
    'role-review-verdicts.mjs': "export { b } from './later-module.mjs';",
    'later-module.mjs': 'export const b = 1;',
  });
  assert.equal(r, 'ok');
  assert.deepEqual(Object.keys(written).sort(), ['later-module.mjs', 'role-review-verdicts.mjs', 'tier-check-predicate.mjs']);
});

test('t/674 item 4: a module the base cannot show is an R1 fallback, never a crash', async () => {
  const { r, fallbacks, written } = await runClosure({ 'tier-check-predicate.mjs': "import { a } from './new-dep.mjs';" });
  assert.equal(r, 'fallback');
  assert.match(fallbacks[0], /new-dep\.mjs not yet on the base branch's tip/);
  assert.deepEqual(written, {});
});


const HEAD_7929 = '185908194c1da1c1868572d289f287313d7312fb';
const REVIEWER_APP_LOGIN = 'ai-triad-reviewer-jpsnover[bot]';
const REVIEWS_7929 = [
  { id: 6416038631, state: 'APPROVED', submitted_at: '2026-12-18T18:31:48Z', commit_id: '9733171509b17ea620335a482578212262be45b6', user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Community): #7929 at 973317150, read for community behaviour (no file under server/community/ is touched)' },
  { id: 6416057763, state: 'CHANGES_REQUESTED', submitted_at: '2026-12-18T18:33:14Z', commit_id: '9733171509b17ea620335a482578212262be45b6', user: { login: REVIEWER_APP_LOGIN }, body: 'Changes requested (Security): [design] #7929 at 9733171509b17ea620335a482578212262be45b6: POST /api/focus-node would move every connected user\'s view, not the caller\'s.' },
  { id: 6416088519, state: 'APPROVED', submitted_at: '2026-12-18T18:35:23Z', commit_id: '81b13dd90c68d3155a69466e69c4092e4285675a', user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Community): #7929 at 81b13dd90 (delta re-stamp from 973317150)' },
  { id: 6416089551, state: 'APPROVED', submitted_at: '2026-12-18T18:35:27Z', commit_id: '81b13dd90c68d3155a69466e69c4092e4285675a', user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Security): #7929 at 81b13dd90c68d3155a69466e69c4092e4285675a' },
  { id: 6416100048, state: 'CHANGES_REQUESTED', submitted_at: '2026-12-18T18:36:03Z', commit_id: '81b13dd90c68d3155a69466e69c4092e4285675a', user: { login: REVIEWER_APP_LOGIN }, body: 'Changes requested (Quality): [defect] [test-gap] #7929 at 973317150: one error-output defect in the new CLI and a set of unpinned safety nets in the re-projection tool and the topic-keyed node-map cache.' },
  { id: 6416183746, state: 'APPROVED', submitted_at: '2026-12-18T18:42:10Z', commit_id: 'd25f5935638186ffcabaeddf2ccb07e09acd8e40', user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Security): #7929 at d25f5935638186ffcabaeddf2ccb07e09acd8e40' },
  { id: 6416184313, state: 'APPROVED', submitted_at: '2026-12-18T18:42:13Z', commit_id: 'd25f5935638186ffcabaeddf2ccb07e09acd8e40', user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Community): #7929 at d25f59356 (delta re-stamp from 81b13dd90)' },
  { id: 6416208196, state: 'APPROVED', submitted_at: '2026-12-18T18:43:57Z', commit_id: 'd25f5935638186ffcabaeddf2ccb07e09acd8e40', user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Quality): #7929 at d25f59356' },
  { id: 6416767051, state: 'APPROVED', submitted_at: '2026-12-18T19:23:12Z', commit_id: HEAD_7929, user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Security): #7929 at ' + HEAD_7929 },
  { id: 6416767433, state: 'APPROVED', submitted_at: '2026-12-18T19:23:14Z', commit_id: HEAD_7929, user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Community): #7929 at 185908194 (carry-over by patch-id, rebased head)' },
  { id: 6416767876, state: 'APPROVED', submitted_at: '2026-12-18T19:23:16Z', commit_id: HEAD_7929, user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Quality): #7929 at 185908194' },
  { id: 6416827624, state: 'APPROVED', submitted_at: '2026-12-18T19:27:23Z', commit_id: HEAD_7929, user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Second Opinion): ' + HEAD_7929 },
  { id: 6416946821, state: 'APPROVED', submitted_at: '2026-12-18T19:35:03Z', commit_id: HEAD_7929, user: { login: REVIEWER_APP_LOGIN }, body: 'Approved (Tech Lead): T2 at ' + HEAD_7929 },
];

function workflowReviewMapper() {
  const match = /const reviews = rawReviews\.map\(\(r\) => \(\{([\s\S]*?)\}\)\);/.exec(workflow);
  assert.ok(match, 'the workflow review mapper is present');
  return new Function('rawReviews', 'return rawReviews.map((r) => ({' + match[1] + '}));');
}

test('t/2629: replay #7929 real reviewer-App reviews through the tier-check mapper and label predicate', () => {
  const reviews = workflowReviewMapper()(REVIEWS_7929);
  const action = consultHoldLabelAction({
    tier: 'T2', forcedT2: false, labels: [{ name: 'consult-hold' }], reviews,
    headSha: HEAD_7929, reviewerAppLogin: REVIEWER_APP_LOGIN, lastPushAt: '2026-12-18T19:20:00Z',
  });
  assert.deepEqual(action, { action: 'remove', reason: 'a reviewer-App Tech Lead approval is at the head' });
});

test('t/2632: the shipped handler adds consult-hold for an add, and removes it for a remove', async () => {
  const match = /^ {14}async function applyConsultHoldLabelAction\(labelAction\) \{[\s\S]*?^ {14}\}/m.exec(workflow);
  assert.ok(match, 'the shipped label action handler is present');
  const calls = [];
  const fn = new Function('inputAction', 'retry', 'github', 'owner', 'repo', 'prNumber', 'core', match[0] + '\nreturn applyConsultHoldLabelAction(inputAction);');
  const github = { rest: { issues: {
    addLabels: async (input) => calls.push(['add', input]),
    removeLabel: async (input) => calls.push(['remove', input]),
  } } };
  const retry = async (_label, action) => action();
  const core = { warning: () => {}, info: () => {} };
  assert.equal(await fn({ action: 'add', reason: 'no TL review' }, retry, github, 'owner', 'repo', 7929, core), 'added');
  assert.deepEqual(calls, [['add', { owner: 'owner', repo: 'repo', issue_number: 7929, labels: ['consult-hold'] }]]);
  await fn({ action: 'remove', reason: 'TL approval is at head' }, retry, github, 'owner', 'repo', 7929, core);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], 'remove');
});

// ── t/2647: safe consult-hold label-decision diagnostics ────────────────────

test('t/2647: the diagnostics guard logs JSON with a modern predicate, WARNs without one, and never crashes', () => {
  const begin = workflow.indexOf('// BEGIN t/2647 diagnostics');
  const end = workflow.indexOf('// END t/2647 diagnostics');
  assert.ok(begin >= 0 && end > begin, 'the t/2647 diagnostics block is present and delimited');
  const block = workflow.slice(begin, end);
  const runGuard = (baseModule, labelInput, labelOutcome) => {
    const infos = []; const warnings = [];
    const core = { info: (t) => infos.push(t), warning: (t) => warnings.push(t) };
    new Function('baseModule', 'core', 'labelInput', 'labelOutcome', block)(baseModule, core, labelInput, labelOutcome);
    return { infos, warnings };
  };
  // A base-tip predicate with the export: exactly one info line, valid JSON; the record carries the
  // predicate diagnostics plus the workflow's bounded effective outcome (t/2647#3 (1)).
  const diag = { tier: 'T2', isT2: true, labelPresent: false, tlApprovedAtHead: false, decision: 'add', decisionReason: 'r', reviewCounts: { total: 0, fromReviewerApp: 0, otherLogins: 0, appApprovedAtHead: 0, appApprovedAtOldHead: 0, appChangesRequested: 0, appOtherState: 0 } };
  for (const outcome of ['added', 'removed', 'unchanged', 'action-failed']) {
    const good = runGuard({ consultHoldLabelDiagnostics: () => diag }, { tier: 'T2' }, outcome);
    assert.equal(good.infos.length, 1);
    assert.equal(good.warnings.length, 0);
    assert.ok(good.infos[0].startsWith('tier-check: consult-hold diagnostics: '));
    assert.deepEqual(JSON.parse(good.infos[0].slice('tier-check: consult-hold diagnostics: '.length)), { ...diag, effectiveOutcome: outcome });
  }
  // A base-tip predicate predating the export: a WARN, never a crash, and no info line.
  const stale = runGuard({}, { tier: 'T2' }, 'unchanged');
  assert.equal(stale.infos.length, 0);
  assert.equal(stale.warnings.length, 1);
  assert.match(stale.warnings[0], /WARN tier-check: consult-hold diagnostics unavailable/);
  // A throwing diagnostics function (t/2647#3 (3): the thrown error carries a secret): the WARN is
  // a FIXED string -- exception content never reaches the log.
  const SECRET = 'ghp_TOKENBEARER0123456789';
  const boom = runGuard({ consultHoldLabelDiagnostics: () => { throw new Error('GITHUB_TOKEN=' + SECRET); } }, { tier: 'T2' }, 'unchanged');
  assert.equal(boom.infos.length, 0);
  assert.equal(boom.warnings.length, 1);
  assert.match(boom.warnings[0], /tier-check: consult-hold diagnostics failed \(t\/2647, non-blocking\)/);
  assert.ok(!boom.warnings[0].includes(SECRET), 'the exception content must not reach the log');
  assert.ok(!boom.warnings[0].includes('GITHUB_TOKEN'), 'the exception content must not reach the log');
});

test('t/2647: the workflow builds the decision input once and shares it with the diagnostics', () => {
  assert.match(workflow, /const labelInput = \{\r?\n {14}tier: result\.tier,/);
  assert.match(workflow, /consultHoldLabelAction\(labelInput\)/);
  assert.match(workflow, /baseModule\.consultHoldLabelDiagnostics\(labelInput\)/);
});

// ── t/2647#3 (1): the effective outcome of carrying the label action out ──────────────────
// The pure predicate's `decision` is the REQUESTED action; the workflow suppresses adds under
// INCIDENT t/2629 and a removal can fail. The shipped wiring must record a bounded outcome
// (suppressed | removed | unchanged | action-failed) at the moment it happens, never recomputed
// afterwards. These tests run the shipped declaration + try/catch + handler verbatim.

function extractLabelOutcomeWiring() {
  const m = /^ {12}let labelOutcome = 'action-failed';[\s\S]*?\n {12}\} catch \(e\) \{\n[\s\S]*?\n {12}\}/m.exec(workflow);
  assert.ok(m, 'the shipped label-outcome wiring (declaration + try/catch) is present');
  return m[0];
}

test('t/2647#3 (1): the shipped wiring reports the bounded effective outcome for all four states, including failure', async () => {
  const wiring = extractLabelOutcomeWiring();
  const runWiring = async (action, labelImpl) => {
    const warnings = []; const infos = []; const calls = [];
    const call = async (input) => { calls.push(input); return labelImpl(input); };
    const github = { rest: { issues: { addLabels: call, removeLabel: call } } };
    const retry = async (_label, f) => f();
    const core = { warning: (t) => warnings.push(t), info: (t) => infos.push(t) };
    const fn = new AsyncFunction('consultHoldLabelAction', 'labelInput', 'github', 'retry', 'core', 'owner', 'repo', 'prNumber', wiring + '\nreturn labelOutcome;');
    const outcome = await fn(() => action, {}, github, retry, core, 'owner', 'repo', 7929);
    return { outcome, warnings, infos, calls };
  };
  // add succeeds -> added; exactly one call.
  const add = await runWiring({ action: 'add', reason: 'no TL review' }, async () => {});
  assert.equal(add.outcome, 'added');
  assert.equal(add.calls.length, 1);
  assert.match(add.infos.join('\n'), /added the consult-hold label/);
  // add fails -> action-failed, with the warning.
  const addFailed = await runWiring({ action: 'add', reason: 'x' }, async () => { throw new Error('403'); });
  assert.equal(addFailed.outcome, 'action-failed');
  assert.match(addFailed.warnings[0], /consult-hold label action failed \(t\/2578, non-blocking\)/);
  // remove succeeds -> removed; exactly one removeLabel call.
  const rem = await runWiring({ action: 'remove', reason: 'TL approval is at head' }, async () => {});
  assert.equal(rem.outcome, 'removed');
  assert.equal(rem.calls.length, 1);
  assert.match(rem.infos.join('\n'), /removed the consult-hold label/);
  // untouched -> unchanged; no GitHub call.
  const unchanged = await runWiring({ action: 'none', reason: 'not a T2 PR' }, async () => {});
  assert.equal(unchanged.outcome, 'unchanged');
  assert.deepEqual(unchanged.calls, []);
  // removal fails -> action-failed; the existing t/2578 warning stays.
  const failed = await runWiring({ action: 'remove', reason: 'x' }, async () => { throw new Error('404 Not Found'); });
  assert.equal(failed.outcome, 'action-failed');
  assert.equal(failed.warnings.length, 1);
  assert.match(failed.warnings[0], /consult-hold label action failed \(t\/2578, non-blocking\)/);
});

// ── t/2647#3 (2) / t/2647#5: API version skew rollout ─────────────────────────────────────
// Narrowed rule (t/2647#5): an additive export is compatible without a bump ONLY when every new
// consumer treats it as optional and handles its absence. TIER_CHECK_API stays at 2 because
// consultHoldLabelDiagnostics is guarded-optional; a bump would make every un-rebased PR head
// skew against the new base (checkApiVersion mismatch -> early r1FallbackCheck return). These
// tests run the shipped version-check wiring against base/head version combinations.

function extractApiCheckWiring() {
  const m = / {12}const apiCheck = baseModule\.checkApiVersion\(baseModule\.TIER_CHECK_API, headApi\);\n {12}if \(!apiCheck\.compatible\) \{\n {12}  await r1FallbackCheck\(config, apiCheck\.reason\);\n {12}  return;\n {12}\}/.exec(workflow);
  assert.ok(m, 'the shipped apiCheck wiring is present');
  return m[0];
}

test('t/2647#3 (2): the shipped version-check wiring routes base/head combinations; TIER_CHECK_API stays 2', async () => {
  assert.equal(TIER_CHECK_API, 2, 'a guarded-optional additive export does not bump TIER_CHECK_API (t/2647#5); an unguarded newly required export does; a bump skews every un-rebased head');
  const wiring = extractApiCheckWiring();
  const baseModule = { checkApiVersion, TIER_CHECK_API };
  const run = async (headApi) => {
    const fallbacks = [];
    const fn = new AsyncFunction('baseModule', 'headApi', 'r1FallbackCheck', 'config', wiring + '\nreturn { fellThrough: true };');
    const result = await fn(baseModule, headApi, async (_config, reason) => { fallbacks.push(reason); }, {});
    return { fellThrough: result !== undefined, fallbacks };
  };
  // head matches the shipped base version -> compatible -> the full path continues.
  const same = await run(TIER_CHECK_API);
  assert.equal(same.fellThrough, true);
  assert.deepEqual(same.fallbacks, []);
  // head one version ahead (a future bumper) -> mismatch -> R1 fallback, early return.
  const ahead = await run(TIER_CHECK_API + 1);
  assert.equal(ahead.fellThrough, false);
  assert.equal(ahead.fallbacks.length, 1);
  assert.match(ahead.fallbacks[0], /does not match/);
  // head declares no version (pre-versioning) -> mismatch -> R1 fallback.
  const none = await run(null);
  assert.equal(none.fellThrough, false);
  assert.equal(none.fallbacks.length, 1);
  assert.match(none.fallbacks[0], /does not match/);
});

// ── t/2647#5: the combined real-predicate -> shipped-handler -> logged-diagnostics route ─────
// The wiring tests above stub the predicate exports; this test runs the SHIPPED route with both
// real exports (consultHoldLabelAction + consultHoldLabelDiagnostics), mocking only external
// GitHub/log I/O: actual TL-head approval/removal, add, no-op, failed removal, and
// the old-base missing-export behavior. No deployed behavior is established by this test.

const COMBINED_HEAD = 'c81d7dd8ec596f458dbd199b7e0a697df77ec3dd';
const COMBINED_APP_LOGIN = 'ai-triad-reviewer-jpsnover';
const COMBINED_PUSH_AT = '2026-10-19T12:00:00Z';
const COMBINED_TL_REVIEW = { state: 'APPROVED', commitId: COMBINED_HEAD, login: COMBINED_APP_LOGIN, body: 'Approved (Tech Lead): ok.', submittedAt: '2026-10-19T12:06:00Z' };

test('t/2647#5: the combined route runs real predicate exports through the shipped handler and logs the record, for every outcome including failure and a missing export', async () => {
  // Extract the shipped region verbatim: labelInput construction + the labelOutcome declaration +
  // the try/catch handler + the diagnostics block, exactly as tier-check.yml runs it.
  const m = /const labelInput = \{\r?\n[\s\S]*?\/\/ END t\/2647 diagnostics/.exec(workflow);
  assert.ok(m, 'the shipped combined route (labelInput + handler + diagnostics) is present');
  const region = m[0];
  const runRoute = async (opts) => {
    const infos = []; const warnings = []; const calls = [];
    const github = { rest: { issues: { addLabels: async (input) => { calls.push(input); }, removeLabel: async (input) => { calls.push(input); if (opts.removeLabelThrows) throw new Error('404 Not Found'); } } } };
    const retry = async (_label, f) => f();
    const core = { info: (t) => infos.push(t), warning: (t) => warnings.push(t) };
    // staleBase models an old base tip whose predicate predates the t/2647 export.
    const baseModule = opts.staleBase ? { TIER_CHECK_API: 2, consultHoldLabelAction: predicateModule.consultHoldLabelAction } : predicateModule;
    const fn = new AsyncFunction('result', 'pr', 'reviews', 'headSha', 'REVIEWER_APP_LOGIN', 'lastPushAt', 'github', 'retry', 'core', 'owner', 'repo', 'prNumber', 'consultHoldLabelAction', 'baseModule', region + '\nreturn labelOutcome;');
    const outcome = await fn(opts.result, opts.pr, opts.reviews, COMBINED_HEAD, COMBINED_APP_LOGIN, COMBINED_PUSH_AT, github, retry, core, 'owner', 'repo', 7929, predicateModule.consultHoldLabelAction, baseModule);
    const diagLine = infos.find((t) => t.startsWith('tier-check: consult-hold diagnostics: '));
    return { outcome, infos, warnings, calls, record: diagLine ? JSON.parse(diagLine.slice('tier-check: consult-hold diagnostics: '.length)) : null };
  };
  const t2 = { tier: 'T2', forcedT2: false };
  const t1 = { tier: 'T1', forcedT2: false };
  const labelled = { labels: [{ name: 'consult-hold' }] };
  // (1) Actual TL-head approval removes the label: the real predicate requests 'remove', the
  // shipped handler carries it out, and the logged record shows requested 'remove' + effective 'removed'.
  const rem = await runRoute({ result: t2, pr: labelled, reviews: [COMBINED_TL_REVIEW] });
  assert.equal(rem.outcome, 'removed');
  assert.equal(rem.calls.length, 1);
  assert.deepEqual(rem.calls[0], { owner: 'owner', repo: 'repo', issue_number: 7929, name: 'consult-hold' });
  assert.equal(rem.record.decision, 'remove');
  assert.equal(rem.record.effectiveOutcome, 'removed');
  assert.equal(rem.record.tlApprovedAtHead, true);
  assert.equal(rem.record.labelPresent, true);
  assert.deepEqual(rem.record.reviewCounts, { total: 1, fromReviewerApp: 1, otherLogins: 0, appApprovedAtHead: 1, appApprovedAtOldHead: 0, appChangesRequested: 0, appOtherState: 0 });
  // (2) Add: no TL approval at head -> the real predicate requests 'add' and the handler carries it out.
  const add = await runRoute({ result: t2, pr: { labels: [] }, reviews: [] });
  assert.equal(add.outcome, 'added');
  assert.deepEqual(add.calls, [{ owner: 'owner', repo: 'repo', issue_number: 7929, labels: ['consult-hold'] }]);
  assert.equal(add.record.decision, 'add');
  assert.equal(add.record.effectiveOutcome, 'added');
  // (2b) A T2 PR the Tech Lead already approved at the head gets no new hold.
  const approved = await runRoute({ result: t2, pr: { labels: [] }, reviews: [COMBINED_TL_REVIEW] });
  assert.deepEqual(approved.calls, []);
  assert.equal(approved.record.decision, 'none');
  // (3) No-op: a non-T2 PR is never touched, even with a TL approval at head.
  const noop = await runRoute({ result: t1, pr: labelled, reviews: [COMBINED_TL_REVIEW] });
  assert.equal(noop.outcome, 'unchanged');
  assert.deepEqual(noop.calls, []);
  assert.equal(noop.record.decision, 'none');
  assert.equal(noop.record.effectiveOutcome, 'unchanged');
  assert.equal(noop.record.isT2, false);
  // (4) Failed removal: the requested decision stays 'remove' while the effective outcome is
  // 'action-failed' -- the requested-vs-effective distinction t/2647#3 (1) requires.
  const failed = await runRoute({ result: t2, pr: labelled, reviews: [COMBINED_TL_REVIEW], removeLabelThrows: true });
  assert.equal(failed.outcome, 'action-failed');
  assert.equal(failed.record.decision, 'remove');
  assert.equal(failed.record.effectiveOutcome, 'action-failed');
  assert.match(failed.warnings.join('\n'), /consult-hold label action failed \(t\/2578, non-blocking\)/);
  // (5) Old-base missing export: a base tip predating consultHoldLabelDiagnostics WARNs, never
  // crashes; the label action still runs (real predicate, no diagnostics).
  const stale = await runRoute({ result: t2, pr: labelled, reviews: [COMBINED_TL_REVIEW], staleBase: true });
  assert.equal(stale.outcome, 'removed');
  assert.equal(stale.record, null);
  assert.equal(stale.infos.filter((t) => t.startsWith('tier-check: consult-hold diagnostics: ')).length, 0);
  assert.match(stale.warnings.join('\n'), /WARN tier-check: consult-hold diagnostics unavailable/);
});
