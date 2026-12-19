import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTier,
  extractTierAnywhere,
  extractSchemaChange,
  isDependabot,
  checkR1,
  checkR2a,
  checkR2b,
  checkR2c,
  checkR3,
  checkR4,
  checkR5,
  checkR6,
  evaluateTierCheck,
  factsFromListFiles,
  checkApiVersion,
  TIER_CHECK_API,
  evaluateR1Only,
  consultHoldLabelAction,
  consultHoldLabelDiagnostics,
} from './tier-check-predicate.mjs';

const CONFIG = {
  r1Paths: ['.github/ci/required-contexts.json', '.github/workflows/tier-check.yml', 'operations/devops/tier-check-predicate.mjs'],
  r1Globs: ['operations/devops/Move-PiCredential*.ps1'],
  r2cGlobs: ['**/eslint.config.mjs', '**/PSScriptAnalyzerSettings.psd1'],
  schemaDirPrefixes: ['lib/schema/', 'taxonomy/schemas/'],
};

// ── tier line / schema line / dependabot ────────────────────────────────────
test('extractTier: matches with and without trailing text, rejects wrong position', () => {
  assert.equal(extractTier('Tier: T2\n\nbody'), 'T2');
  assert.equal(extractTier('Tier: T0 (auth/secrets)\n\nbody'), 'T0');
  assert.equal(extractTier('some other first line\nTier: T1'), null);
  assert.equal(extractTier(''), null);
  assert.equal(extractTier(null), null);
});

// Found via PR #4395 (a real T1 PR that declared the line at the bottom of the body): confirms
// the diagnostic helper finds it anywhere, strictly for the advisory message, while extractTier
// above stays strict to the first line for R1-R4's actual pass/fail.
test('extractTierAnywhere: finds a misplaced Tier: line anywhere in the body', () => {
  assert.equal(extractTierAnywhere('some other first line\nTier: T1'), 'T1');
  assert.equal(extractTierAnywhere('Tier: T2\n\nbody'), 'T2');
  assert.equal(extractTierAnywhere('no tier line anywhere'), null);
  assert.equal(extractTierAnywhere(''), null);
  assert.equal(extractTierAnywhere(null), null);
});

test('extractSchemaChange: additive and breaking, missing is null', () => {
  assert.equal(extractSchemaChange('Tier: T1\n\nSchema-change: additive\n'), 'additive');
  assert.equal(extractSchemaChange('Tier: T2\n\nSchema-change: breaking\n'), 'breaking');
  assert.equal(extractSchemaChange('Tier: T1\n\nno such line'), null);
});

test('isDependabot', () => {
  assert.equal(isDependabot('dependabot/npm_and_yarn/foo-1.2.3'), true);
  assert.equal(isDependabot('feat/t4103-tier-check'), false);
});

// ── factsFromListFiles (real recorded REST payload, PR #3155 crash) ──────
// Lead finding (t/4103, PR #3155 run 37804716313): the REST `pulls.listFiles` payload names
// this field `filename`, not `path` -- `files.map((f) => f.path)` silently produced `undefined`
// for every entry. This fixture is a trimmed REAL response from
// `gh api repos/AI-Rosetta-Stone/ai-triad-research/pulls/3155/files`.
const REAL_LISTFILES_PAYLOAD = [
  {
    filename: '.github/ci/tier-paths.json',
    status: 'added',
    additions: 33,
    deletions: 0,
    changes: 33,
    patch: '@@ -0,0 +1,33 @@\n+{\n+  "_comment": "t/4103 — tier-declaration check path floor (R1) and lint-severity globs (R2c).",\n+  "r1Paths": [\n+    ".github/ci/required-contexts.json"\n+  ]\n+}',
  },
  {
    filename: '.github/workflows/tier-check.yml',
    status: 'added',
    additions: 132,
    deletions: 0,
    changes: 132,
    patch: '@@ -0,0 +1,132 @@\n+name: tier-check\n+\n+on:\n+  pull_request:\n+    types: [opened, edited, synchronize, ready_for_review]',
  },
];

test('factsFromListFiles: real REST payload maps via filename, not path (f.path is undefined on this shape)', () => {
  const { paths, patchesByPath } = factsFromListFiles(REAL_LISTFILES_PAYLOAD);
  assert.deepEqual(paths, ['.github/ci/tier-paths.json', '.github/workflows/tier-check.yml']);
  assert.match(patchesByPath.get('.github/ci/tier-paths.json'), /_comment/);

  // The bug this replaces: GraphQL's `files.nodes[].path` does not exist on this REST shape.
  const brokenPaths = REAL_LISTFILES_PAYLOAD.map((f) => f.path);
  assert.deepEqual(brokenPaths, [undefined, undefined]);
});

test('factsFromListFiles: entries missing filename are skipped, not crashed on', () => {
  const { paths } = factsFromListFiles([{ filename: 'a.ts' }, {}, { filename: 'b.ts' }]);
  assert.deepEqual(paths, ['a.ts', 'b.ts']);
});

// ── checkApiVersion (t/4103#14, PR #3155 postmortem round 2: version skew) ────────────────
// A PR opened before #3171 landed has a `base.sha` that predates `factsFromListFiles` -- the
// fix is to load from base's live tip AND gate on this version check, so a mismatch reads as
// a neutral skip, never a crash.
test('checkApiVersion: matching version is compatible', () => {
  assert.deepEqual(checkApiVersion(TIER_CHECK_API, TIER_CHECK_API), { compatible: true, reason: null });
});

test('checkApiVersion: missing TIER_CHECK_API (pre-versioning base, or bootstrap) is incompatible', () => {
  const result = checkApiVersion(undefined, TIER_CHECK_API);
  assert.equal(result.compatible, false);
  assert.match(result.reason, /no TIER_CHECK_API/);
});

test('checkApiVersion: a real but mismatched version number is incompatible', () => {
  const result = checkApiVersion(TIER_CHECK_API - 1, TIER_CHECK_API);
  assert.equal(result.compatible, false);
  assert.match(result.reason, /does not match/);
});

test('t/2647#5: TIER_CHECK_API stays 2 -- a guarded-optional additive export does not bump the contract version', () => {
  // Narrowed rule (t/2647#5, Lead re-review): an additive export is compatible without a bump ONLY
  // when every new consumer treats it as optional and handles its absence. consultHoldLabelDiagnostics
  // is guarded-optional (the workflow's typeof check), so no bump: a bump would make every
  // un-rebased PR head skew against the new base (checkApiVersion mismatch -> early r1FallbackCheck
  // return before the label action and diagnostics run). An unguarded, newly required export changes
  // the workflow's contract and must bump.
  assert.equal(TIER_CHECK_API, 2);
});

// ── evaluateR1Only (t/4103, PR #3172 review: close the self-exemption-by-skew path) ───────
// EXPECTED_API comes from the PR's own HEAD copy, so a PR that bumps TIER_CHECK_API in its own
// head would otherwise get "verdict skipped (skew)" and never be judged at all. Fixed by
// putting the predicate file itself on R1, and applying R1 alone (plain path match, no code
// trust needed) as the fallback whenever the base predicate is skewed or missing.
test('evaluateR1Only: a skewed PR touching an R1 path without declaring T2 fails R1', () => {
  const result = evaluateR1Only(['.github/workflows/tier-check.yml'], CONFIG, 'T1');
  assert.equal(result.pass, false);
  assert.match(result.comments[0], /R1: touches .*tier-check\.yml.*must declare Tier: T2/);
});

test('evaluateR1Only: a skewed PR with no R1 path stays a neutral pass (caller reports it as a skip)', () => {
  const result = evaluateR1Only(['lib/debate/aiAdapter.ts'], CONFIG, 'T1');
  assert.deepEqual(result, { pass: true, comments: [] });
});

test('evaluateR1Only: a head that bumps TIER_CHECK_API while touching the predicate is flagged by R1', () => {
  // Simulates the exact scenario the review closed: a PR edits tier-check-predicate.mjs
  // (which is now on R1) without declaring T2 -- caught even though it would otherwise skew.
  const result = evaluateR1Only(['operations/devops/tier-check-predicate.mjs'], CONFIG, 'T0');
  assert.equal(result.pass, false);
  assert.match(result.comments[0], /touches operations\/devops\/tier-check-predicate\.mjs/);
});

test('evaluateR1Only: the same R1 hit declaring T2 passes', () => {
  const result = evaluateR1Only(['operations/devops/tier-check-predicate.mjs'], CONFIG, 'T2');
  assert.deepEqual(result, { pass: true, comments: [] });
});

// ── R1 ───────────────────────────────────────────────────────────────────
test('R1: exact-path and glob hits found; non-R1 paths return null', () => {
  assert.equal(checkR1(['.github/ci/required-contexts.json'], CONFIG), '.github/ci/required-contexts.json');
  assert.equal(checkR1(['operations/devops/Move-PiCredential-ToVault.ps1'], CONFIG), 'operations/devops/Move-PiCredential-ToVault.ps1');
  assert.equal(checkR1(['lib/debate/aiAdapter.ts'], CONFIG), null);
});

// ── R2a ──────────────────────────────────────────────────────────────────
test('R2a: removing continue-on-error: true fires; adding it does not', () => {
  const removed = [{ path: '.github/workflows/tier-check.yml', removedLines: ['      continue-on-error: true'] }];
  assert.equal(checkR2a(removed), '.github/workflows/tier-check.yml');
  const added = [{ path: '.github/workflows/tier-check.yml', removedLines: [] }];
  assert.equal(checkR2a(added), null);
});

// ── R2b ──────────────────────────────────────────────────────────────────
test('R2b: an added ci-gate needs entry fires; a removed entry does not', () => {
  assert.deepEqual(checkR2b(['a', 'b'], ['a', 'b', 'c']), ['c']);
  assert.equal(checkR2b(['a', 'b', 'c'], ['a', 'b']), null);
  assert.equal(checkR2b(['a', 'b'], ['a', 'b']), null);
});

// ── R2c (includes the real #2903 fixture) ─────────────────────────────────
test('R2c: #2903 real fixture — complexity-budget raised to error via a module-level const — fires', () => {
  const addedLines = [
    "+const COMPLEXITY_BUDGET = ['error', { baseline: 'eslint-rules/lib-complexity-baseline.json', threshold: 15 }];",
    "+      'local/complexity-budget': COMPLEXITY_BUDGET,",
  ].map((l) => l.slice(1));
  const removedLines = [
    "-      'complexity': ['warn', { max: 15 }],",
  ].map((l) => l.slice(1));
  const hits = checkR2c([{ path: 'lib/eslint.config.mjs', addedLines, removedLines }], CONFIG);
  assert.ok(hits);
  assert.equal(hits.length, 1);
  assert.match(hits[0].line, /COMPLEXITY_BUDGET/);
});

test('R2c: moving/reformatting an existing error rule for the SAME key does not fire', () => {
  const addedLines = ["      'local/require-windows-hide': 'error',"];
  const removedLines = ["   'local/require-windows-hide': 'error',"];
  assert.equal(checkR2c([{ path: 'lib/eslint.config.mjs', addedLines, removedLines }], CONFIG), null);
});

test('R2c: PSScriptAnalyzerSettings Severity including Error fires', () => {
  const addedLines = ["    Severity = @('Error')"];
  const hits = checkR2c([{ path: 'scripts/PSScriptAnalyzerSettings.psd1', addedLines, removedLines: [] }], CONFIG);
  assert.ok(hits);
});

test('R2c: a new rule added at warn stays T0 (no fire)', () => {
  const addedLines = ["      'local/new-rule': 'warn',"];
  assert.equal(checkR2c([{ path: 'lib/eslint.config.mjs', addedLines, removedLines: [] }], CONFIG), null);
});

test('R2c: #2790 real fixture — a comment line mentioning "error" is NOT flagged', () => {
  const addedLines = [
    '      // Flashing-console prevention (t/3914, t/3922): child_process calls need windowsHide: true.',
    "      // Warn-first; promotion to 'error' is a new blocking gate and needs a Second Opinion.",
    "      'local/require-windows-hide': 'warn',",
  ];
  assert.equal(checkR2c([{ path: 'lib/eslint.config.mjs', addedLines, removedLines: [] }], CONFIG), null);
});

test('R2c: the #2903 const fixture still fires after the comment-skip change', () => {
  const addedLines = [
    "const COMPLEXITY_BUDGET = ['error', { baseline: 'eslint-rules/lib-complexity-baseline.json', threshold: 15 }];",
    "      'local/complexity-budget': COMPLEXITY_BUDGET,",
  ];
  const removedLines = ["      'complexity': ['warn', { max: 15 }],"];
  const hits = checkR2c([{ path: 'lib/eslint.config.mjs', addedLines, removedLines }], CONFIG);
  assert.ok(hits);
  assert.equal(hits.length, 1);
});

// ── R3 ───────────────────────────────────────────────────────────────────
test('R3: additive with no tier requirement; missing line; breaking without T2 fails; breaking with T2 passes', () => {
  assert.equal(checkR3(['lib/schema/foo.json'], 'additive', 'T1', CONFIG), null);
  assert.deepEqual(checkR3(['lib/schema/foo.json'], null, 'T1', CONFIG), { kind: 'missing_line', path: 'lib/schema/foo.json' });
  assert.deepEqual(checkR3(['lib/schema/foo.json'], 'breaking', 'T1', CONFIG), { kind: 'breaking_no_t2', path: 'lib/schema/foo.json' });
  assert.equal(checkR3(['lib/schema/foo.json'], 'breaking', 'T2', CONFIG), null);
  assert.equal(checkR3(['lib/debate/foo.ts'], null, null, CONFIG), null);
});

test('R3: a test file in a schema dir is NOT flagged (real #3075/#3018/#2946/#2933 pattern); a real schema file still is', () => {
  assert.equal(checkR3(['lib/schema/povTagProposals.test.ts'], null, 'T1', CONFIG), null);
  assert.equal(checkR3(['lib/schema/pov-tags-cli.closure.test.ts'], null, 'T1', CONFIG), null);
  assert.equal(checkR3(['lib/schema/__tests__/foo.ts'], null, 'T1', CONFIG), null);
  assert.deepEqual(checkR3(['lib/schema/povTagProposals.ts'], null, 'T1', CONFIG), { kind: 'missing_line', path: 'lib/schema/povTagProposals.ts' });
});

// ── R4 ───────────────────────────────────────────────────────────────────
test('R4: missing tier line fails only after the grace cutoff; dependabot is exempt', () => {
  const cutoff = new Date('2026-10-08T00:00:00Z');
  assert.equal(checkR4(null, false, new Date('2026-10-07T00:00:00Z'), cutoff), false);
  assert.equal(checkR4(null, false, new Date('2026-10-09T00:00:00Z'), cutoff), true);
  assert.equal(checkR4(null, true, new Date('2026-10-09T00:00:00Z'), cutoff), false);
  assert.equal(checkR4('T0', false, new Date('2026-10-09T00:00:00Z'), cutoff), false);
});

// ── R5 ───────────────────────────────────────────────────────────────────
test('R5: declared T2 without consult-hold is advisory-flagged; T2 with the label is not; non-T2 is never flagged', () => {
  assert.equal(checkR5('T2', []), true);
  assert.equal(checkR5('T2', ['consult-hold']), false);
  assert.equal(checkR5('T1', []), false);
});

// ── R6 (P2, t/4266) ────────────────────────────────────────────────────────
// Test arms per the TL's exact spec (t/4266#4), corrected for #3402's freshness case (#5/#6).
const HEAD = 'c81d7dd8ec596f458dbd199b7e0a697df77ec3dd';
const APP_LOGIN = 'ai-triad-reviewer-jpsnover';
const PUSH_AT = '2026-10-19T12:00:00Z';

test('R6: T2/R1 PR, no label, no approval -> FAIL (fires)', () => {
  const fired = checkR6(true, [], [], [], HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, true);
});

test('R6: T2/R1 PR, no label, TL reviewer-App review at the head + SO clearing marker with the head SHA -> PASS', () => {
  const reviews = [{ state: 'APPROVED', commitId: HEAD, login: APP_LOGIN, body: 'Approved (Tech Lead): T2 approval at this head.', submittedAt: '2026-10-19T12:06:00Z' }];
  const comments = [{ body: `**SO clearing comment (T2, t/4266), head \`${HEAD}\`.**`, createdAt: '2026-10-19T12:05:00Z' }];
  const fired = checkR6(true, [], comments, reviews, HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, false);
});

test('R6 (t/4266#13 fix 1): an App review at an OLDER commitId fails -- approval must be at the current head', () => {
  const OLD_HEAD = '0000000000000000000000000000000000000000';
  const reviews = [{ state: 'APPROVED', commitId: OLD_HEAD, login: APP_LOGIN, body: 'Approved (Tech Lead): approved at the old head.' }];
  const comments = [{ body: `**SO clearing comment, head \`${HEAD}\`.**`, createdAt: '2026-10-19T12:05:00Z' }];
  const fired = checkR6(true, [], comments, reviews, HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, true);
});

test('R6 (t/4266#13 fix 2): "not yet cleared by the SO" does NOT satisfy the SO-clearing match (too loose a pattern would)', () => {
  const reviews = [{ state: 'APPROVED', commitId: HEAD, login: APP_LOGIN, body: 'Approved (Tech Lead): go ahead.' }];
  const comments = [{ body: `This PR has not yet been cleared by the SO (still reviewing, head ${HEAD}).`, createdAt: '2026-10-19T12:05:00Z' }];
  const fired = checkR6(true, [], comments, reviews, HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, true, '"not yet cleared" must not satisfy SO-clearing -- the real marker is "SO clearing comment", not a loose "clear" substring');
});

test('R6: SO clearing marker with the WRONG head SHA does not count (bound to head, not just present)', () => {
  const OTHER_HEAD = '1111111111111111111111111111111111111111';
  const reviews = [{ state: 'APPROVED', commitId: HEAD, login: APP_LOGIN, body: 'Approved (Tech Lead): go ahead.' }];
  const comments = [{ body: `**SO clearing comment, head \`${OTHER_HEAD}\`.**`, createdAt: '2026-10-19T12:05:00Z' }];
  const fired = checkR6(true, [], comments, reviews, HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, true);
});

test('R6: T2/R1 PR, label present, no approval yet -> PASS (the hold itself is the signal)', () => {
  const fired = checkR6(true, ['consult-hold'], [], [], HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, false);
});

test('R6: T0/T1 PR (not T2, no R1 hit) -> PASS (rule does not apply)', () => {
  const fired = checkR6(false, [], [], [], HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, false);
});

// ── t/4266#15 (TL regression catch): dropping all timestamps broke the two comment-only paths
// (Approved (PI): / "SO did not review") that have no SHA-binding of their own -- restored
// lastPushAt freshness for exactly those two. The App review and the SO marker stay head-bound.
test('R6 (t/4266#15): a PI-comment approval that PREDATES the latest push is stale -- does not count', () => {
  const comments = [
    { body: 'Approved (PI): go ahead.', createdAt: '2020-01-01T00:00:00Z' }, // long before PUSH_AT
    { body: `**SO clearing comment, head \`${HEAD}\`.**`, createdAt: '2026-10-19T12:05:00Z' },
  ];
  const fired = checkR6(true, [], comments, [], HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, true, 'a PI comment from long before the latest push must not clear this head');
});

test('R6 (t/116(b)): a shared-login PI comment, even fresh, does NOT clear the approval (only the reviewer App counts)', () => {
  const comments = [
    { body: 'Approved (PI): go ahead.', createdAt: '2026-10-19T12:06:00Z' }, // no login: the shared path
    { body: `**SO clearing comment, head \`${HEAD}\`.**`, createdAt: '2026-10-19T12:05:00Z' },
  ];
  assert.equal(checkR6(true, [], comments, [], HEAD, APP_LOGIN, PUSH_AT), true);
});

test('R6 (t/4266#15): an "SO did not review" note that PREDATES the latest push is stale -- does not count', () => {
  const comments = [
    { body: 'SO did not review within the time-box.', createdAt: '2020-01-01T00:00:00Z' },
    { body: 'Approved (PI): proceeding without SO review.', createdAt: '2026-10-19T12:06:00Z' },
  ];
  const fired = checkR6(true, [], comments, [], HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, true, 'a stale "SO did not review" note must not clear this head');
});

test('R6 (t/4266#15): a fresh "SO did not review" note + an App review at the head -> PASS (no PI comment needed)', () => {
  const reviews = [{ state: 'APPROVED', commitId: HEAD, login: APP_LOGIN, body: 'Approved (Tech Lead): proceeding without SO review.', submittedAt: '2026-10-19T12:06:00Z' }];
  const comments = [{ body: 'SO did not review within the time-box.', createdAt: '2026-10-19T12:05:00Z' }];
  const fired = checkR6(true, [], comments, reviews, HEAD, APP_LOGIN, PUSH_AT);
  assert.equal(fired, false);
});

test('evaluateTierCheck: R6 is advisory only -- never flips pass to false, same as R5', () => {
  const result = evaluateTierCheck({
    body: 'Tier: T2\n\nsome body',
    headRefName: 'feat/x',
    paths: ['README.md'],
    prCreatedAt: new Date('2026-10-19T12:00:00Z'),
    graceCutoff: new Date('2026-10-08T00:00:00Z'),
    labels: [],
    config: CONFIG,
    workflowDiffs: [],
    lintDiffs: [],
    baseCiGateNeeds: null,
    headCiGateNeeds: null,
    approvalComments: [],
    reviews: [],
    headSha: 'anyhead',
    reviewerAppLogin: 'ai-triad-reviewer-jpsnover',
    lastPushAt: '2026-10-19T12:00:00Z',
  });
  assert.equal(result.pass, true, 'T2 declared, consult-hold missing is R5\'s concern, not R1-R4 -- R6 must not fail it either');
  assert.equal(result.r6Advisory, true);
  assert.ok(result.comments.some((c) => c.startsWith('R6')));
});

// ── evaluateTierCheck: full integration, R5 never affects pass/fail ───────
test('evaluateTierCheck: R1 hit without T2 fails; R5 alone never flips pass to false', () => {
  const base = {
    body: 'Tier: T1\n\nsome body',
    headRefName: 'feat/x',
    paths: ['.github/ci/required-contexts.json'],
    prCreatedAt: new Date('2026-10-09T00:00:00Z'),
    graceCutoff: new Date('2026-10-08T00:00:00Z'),
    labels: [],
    config: CONFIG,
    workflowDiffs: [],
    lintDiffs: [],
    baseCiGateNeeds: null,
    headCiGateNeeds: null,
  };
  const result = evaluateTierCheck(base);
  assert.equal(result.pass, false);
  assert.ok(result.failures.some((f) => f.rule === 'R1'));

  const t2WithoutHold = evaluateTierCheck({ ...base, body: 'Tier: T2\n\nsome body' });
  assert.equal(t2WithoutHold.pass, true);
  assert.equal(t2WithoutHold.r5Advisory, true);
});

// Found via PR #4395: R4's failure message now distinguishes "declared, wrong position" from
// "not declared at all" instead of collapsing both into the same opaque "(none)".
test('evaluateTierCheck: R4 names a misplaced Tier: line distinctly from a genuinely missing one', () => {
  const base = {
    headRefName: 'feat/x',
    paths: ['README.md'],
    prCreatedAt: new Date('2026-10-09T00:00:00Z'),
    graceCutoff: new Date('2026-10-08T00:00:00Z'),
    labels: [],
    config: CONFIG,
    workflowDiffs: [],
    lintDiffs: [],
    baseCiGateNeeds: null,
    headCiGateNeeds: null,
  };
  const misplaced = evaluateTierCheck({ ...base, body: '# Summary\n\nsome body\n\nTier: T1' });
  const r4Misplaced = misplaced.failures.find((f) => f.rule === 'R4');
  assert.match(r4Misplaced.detail, /Tier: T1 is declared .* not on the first line/);

  const missing = evaluateTierCheck({ ...base, body: '# Summary\n\nno tier anywhere' });
  const r4Missing = missing.failures.find((f) => f.rule === 'R4');
  assert.equal(r4Missing.detail, 'no Tier: T0|T1|T2 line in the PR body');
});

test('evaluateTierCheck: a clean T0 PR with no rule hits passes with no comments', () => {
  const result = evaluateTierCheck({
    body: 'Tier: T0\n\nfix a typo',
    headRefName: 'fix/typo',
    paths: ['README.md'],
    prCreatedAt: new Date('2026-10-09T00:00:00Z'),
    graceCutoff: new Date('2026-10-08T00:00:00Z'),
    labels: [],
    config: CONFIG,
    workflowDiffs: [],
    lintDiffs: [],
    baseCiGateNeeds: null,
    headCiGateNeeds: null,
  });
  assert.equal(result.pass, true);
  assert.deepEqual(result.comments, []);
});

// ── t/116(b): sticky changes-requests and head-bound approvals (TL p/12#58, t/116#8) ──
const SO_MARK = { body: `**SO clearing comment, head \`${HEAD}\`.**`, createdAt: '2026-10-19T12:05:00Z' };
const TL_AT_HEAD = { state: 'APPROVED', commitId: HEAD, login: APP_LOGIN, body: 'Approved (Tech Lead): ok.', submittedAt: '2026-10-19T12:06:00Z' };

test('t/116(b) arm 1: an approved TL at the head, then a later changes-request from another role via the App -> BLOCKED', () => {
  const comments = [
    SO_MARK,
    { login: APP_LOGIN, body: 'Changes requested (Quality): fix the test.', createdAt: '2026-10-19T12:10:00Z' },
  ];
  assert.equal(checkR6(true, [], comments, [TL_AT_HEAD], HEAD, APP_LOGIN, PUSH_AT), true);
});

test('t/116(b) arm 1b: an approved TL, then a later changes-request from a HUMAN reviewer -> BLOCKED', () => {
  const reviews = [TL_AT_HEAD, { state: 'CHANGES_REQUESTED', commitId: HEAD, login: 'some-human', body: '', submittedAt: '2026-10-19T12:10:00Z' }];
  assert.equal(checkR6(true, [], [SO_MARK], reviews, HEAD, APP_LOGIN, PUSH_AT), true);
});

test('t/116(b) PI ruling (t/116#31): an App COMMENT "Approved (PI):" or "Approved (Tech Lead):" does NOT satisfy R6 -- reviews only', () => {
  for (const body of ['Approved (PI): go.', 'Approved (Tech Lead): go.']) {
    const comments = [SO_MARK, { login: APP_LOGIN, body, createdAt: '2026-10-19T12:06:00Z' }];
    assert.equal(checkR6(true, [], comments, [], HEAD, APP_LOGIN, PUSH_AT), true, `App comment "${body}" must not approve`);
  }
});

test('t/116(b) PI ruling control: the same approval as an App REVIEW at the head satisfies R6', () => {
  const reviews = [{ state: 'APPROVED', commitId: HEAD, login: APP_LOGIN, body: 'Approved (PI): go.', submittedAt: '2026-10-19T12:06:00Z' }];
  assert.equal(checkR6(true, [], [SO_MARK], reviews, HEAD, APP_LOGIN, PUSH_AT), false);
});

test('t/116(b) PI ruling: an App comment still BLOCKS (comments stay in the blocks call)', () => {
  const comments = [SO_MARK, { login: APP_LOGIN, body: 'Changes requested (Quality): no.', createdAt: '2026-10-19T12:10:00Z' }];
  assert.equal(checkR6(true, [], comments, [TL_AT_HEAD], HEAD, APP_LOGIN, PUSH_AT), true);
});

test('t/116(b) SO p/44#90: an approval-shaped COMMENT (shared login or App) does NOT clear a sticky changes-request', () => {
  // Every spelling the verdict parser accepts as a Quality approval or exemption, from both logins.
  for (const login of [undefined, APP_LOGIN]) {
    for (const body of ['Approved (Quality): fine', 'Approved(Quality): fine', 'Approved\n(Quality): fine', '**Approved (Quality):** fine', 'Design-exempt (Quality): n/a']) {
      const comments = [
        SO_MARK,
        { login: APP_LOGIN, body: 'Changes requested (Quality): fix the test.', createdAt: '2026-10-19T12:07:00Z' },
        { login, body, createdAt: '2026-10-19T12:09:00Z' },
      ];
      assert.equal(checkR6(true, [], comments, [TL_AT_HEAD], HEAD, APP_LOGIN, PUSH_AT), true, `${JSON.stringify(body)} by ${login ?? 'shared login'} must not clear Quality's block`);
    }
  }
});

test('t/116(b) arm 2: changes-requested by Quality, then Quality re-approves at the head -> UNBLOCKED (with TL approval and SO marker)', () => {
  const comments = [
    SO_MARK,
    { login: APP_LOGIN, body: 'Changes requested (Quality): fix the test.', createdAt: '2026-10-19T12:07:00Z' },
  ];
  const reviews = [
    TL_AT_HEAD,
    { state: 'APPROVED', commitId: HEAD, login: APP_LOGIN, body: 'Approved (Quality): fixed.', submittedAt: '2026-10-19T12:09:00Z' },
  ];
  assert.equal(checkR6(true, [], comments, reviews, HEAD, APP_LOGIN, PUSH_AT), false);
});

test('t/116(b) arm 3: a human CHANGES_REQUESTED, then the same human DISMISSES it -> UNBLOCKED', () => {
  const reviews = [
    TL_AT_HEAD,
    { state: 'CHANGES_REQUESTED', commitId: HEAD, login: 'some-human', body: '', submittedAt: '2026-10-19T12:08:00Z' },
    { state: 'DISMISSED', commitId: HEAD, login: 'some-human', body: '', submittedAt: '2026-10-19T12:09:00Z' },
  ];
  assert.equal(checkR6(true, [], [SO_MARK], reviews, HEAD, APP_LOGIN, PUSH_AT), false);
});

test('t/116(b) arm 4: changes-requested stays sticky across a push -- an approval from the OLD head does not clear it', () => {
  const OLD = '0000000000000000000000000000000000000000';
  const reviews = [
    { state: 'APPROVED', commitId: OLD, login: APP_LOGIN, body: 'Approved (Tech Lead): old head.', submittedAt: '2026-10-19T11:00:00Z' },
    TL_AT_HEAD,
    { state: 'CHANGES_REQUESTED', commitId: OLD, login: 'some-human', body: '', submittedAt: '2026-10-19T11:30:00Z' },
  ];
  assert.equal(checkR6(true, [], [SO_MARK], reviews, HEAD, APP_LOGIN, PUSH_AT), true);
});

// ── t/2578: the consult-hold label lifecycle ─────────────────────────────────────────────

const OLD_HEAD = '0000000000000000000000000000000000000000';
const LABEL_INPUT = { forcedT2: false, labels: [], headSha: HEAD, reviewerAppLogin: APP_LOGIN, lastPushAt: PUSH_AT };

test('consultHoldLabelAction: a declared T2 with no TL approval at head gets the label', () => {
  const a = consultHoldLabelAction({ ...LABEL_INPUT, tier: 'T2', reviews: [] });
  assert.equal(a.action, 'add');
  assert.match(a.reason, /no Tech Lead approval at the head/);
});

test('consultHoldLabelAction: a forced-T2 PR (R1 floor hit, tier not T2) gets the label too', () => {
  const a = consultHoldLabelAction({ ...LABEL_INPUT, tier: null, forcedT2: true, reviews: [] });
  assert.equal(a.action, 'add');
});

test('consultHoldLabelAction: a reviewer-App Tech Lead approval AT THE HEAD removes the label', () => {
  const a = consultHoldLabelAction({ ...LABEL_INPUT, tier: 'T2', labels: [{ name: 'consult-hold' }], reviews: [TL_AT_HEAD] });
  assert.equal(a.action, 'remove');
  // ...and with no label to remove, it is a no-op rather than an error.
  const b = consultHoldLabelAction({ ...LABEL_INPUT, tier: 'T2', reviews: [TL_AT_HEAD] });
  assert.equal(b.action, 'none');
});

test('consultHoldLabelAction: an old-head TL approval, another login, a changes-request, or an SO approval never removes the label', () => {
  const base = { ...LABEL_INPUT, tier: 'T2', labels: [{ name: 'consult-hold' }] };
  assert.equal(consultHoldLabelAction({ ...base, reviews: [{ ...TL_AT_HEAD, commitId: OLD_HEAD }] }).action, 'none');
  assert.equal(consultHoldLabelAction({ ...base, reviews: [{ ...TL_AT_HEAD, login: 'some-human' }] }).action, 'none');
  assert.equal(consultHoldLabelAction({ ...base, reviews: [{ ...TL_AT_HEAD, state: 'CHANGES_REQUESTED', body: 'Changes requested (Tech Lead): no' }] }).action, 'none');
  // Only the TL clears the label -- a Second Opinion approval does not.
  assert.equal(consultHoldLabelAction({ ...base, reviews: [{ ...TL_AT_HEAD, body: 'Approved (Second Opinion): SO ok' }] }).action, 'none');
});

test('consultHoldLabelAction: a non-T2 PR is never touched, label or no label', () => {
  assert.equal(consultHoldLabelAction({ ...LABEL_INPUT, tier: 'T1', reviews: [] }).action, 'none');
  assert.equal(consultHoldLabelAction({ ...LABEL_INPUT, tier: null, reviews: [] }).action, 'none');
  // A label some other flow put on a T1 PR is left alone, even with a TL approval at head.
  assert.equal(consultHoldLabelAction({ ...LABEL_INPUT, tier: 'T1', labels: [{ name: 'consult-hold' }], reviews: [TL_AT_HEAD] }).action, 'none');
});

// ── t/2647: safe consult-hold label-decision diagnostics ────────────────────

test('consultHoldLabelDiagnostics: a declared T2 with no reviews reports the add decision, zero counts, and a frozen tree', () => {
  const d = consultHoldLabelDiagnostics({ ...LABEL_INPUT, tier: 'T2', reviews: [] });
  assert.deepEqual(d, {
    tier: 'T2',
    forcedT2: false,
    isT2: true,
    labelPresent: false,
    tlApprovedAtHead: false,
    decision: 'add',
    decisionReason: 'T2 (declared or forced) with no Tech Lead approval at the head',
    reviewCounts: { total: 0, fromReviewerApp: 0, otherLogins: 0, appApprovedAtHead: 0, appApprovedAtOldHead: 0, appChangesRequested: 0, appOtherState: 0 },
  });
  // Frozen: neither the top level nor the counts can be mutated by a caller.
  assert.throws(() => { d.decision = 'remove'; }, TypeError);
  assert.throws(() => { d.reviewCounts.total = 1; }, TypeError);
});

test('consultHoldLabelDiagnostics: a reviewer-App Tech Lead approval at the head clears the label, and the counts say so', () => {
  const d = consultHoldLabelDiagnostics({ ...LABEL_INPUT, tier: 'T2', labels: [{ name: 'consult-hold' }], reviews: [TL_AT_HEAD] });
  assert.equal(d.tlApprovedAtHead, true);
  assert.equal(d.labelPresent, true);
  assert.equal(d.decision, 'remove');
  assert.equal(d.decisionReason, 'a reviewer-App Tech Lead approval is at the head');
  assert.deepEqual(d.reviewCounts, { total: 1, fromReviewerApp: 1, otherLogins: 0, appApprovedAtHead: 1, appApprovedAtOldHead: 0, appChangesRequested: 0, appOtherState: 0 });
});

test('consultHoldLabelDiagnostics: rejection categories are counts -- old-head approval, changes-request, other state, another login', () => {
  const OLD = '0000000000000000000000000000000000000000';
  const reviews = [
    { ...TL_AT_HEAD, commitId: OLD }, // an App approval, but not at the head
    { ...TL_AT_HEAD, state: 'CHANGES_REQUESTED', body: 'Changes requested (Tech Lead): no' },
    { state: 'DISMISSED', commitId: HEAD, login: APP_LOGIN, body: '', submittedAt: '2026-10-19T12:07:00Z' },
    { state: 'APPROVED', commitId: HEAD, login: 'some-human', body: 'Approved (Tech Lead): nope', submittedAt: '2026-10-19T12:08:00Z' },
  ];
  const d = consultHoldLabelDiagnostics({ ...LABEL_INPUT, tier: 'T2', reviews });
  assert.equal(d.tlApprovedAtHead, false);
  assert.equal(d.decision, 'add');
  assert.deepEqual(d.reviewCounts, { total: 4, fromReviewerApp: 3, otherLogins: 1, appApprovedAtHead: 0, appApprovedAtOldHead: 1, appChangesRequested: 1, appOtherState: 1 });
});

test('consultHoldLabelDiagnostics: a non-T2 PR reports isT2 false; a forced-T2 PR is T2 for label purposes', () => {
  const d = consultHoldLabelDiagnostics({ ...LABEL_INPUT, tier: 'T1', reviews: [] });
  assert.equal(d.isT2, false);
  assert.equal(d.decision, 'none');
  assert.equal(d.decisionReason, 'not a T2 PR (declared or forced); consult-hold is left untouched');
  const f = consultHoldLabelDiagnostics({ ...LABEL_INPUT, tier: null, forcedT2: true, reviews: [] });
  assert.equal(f.isT2, true);
  assert.equal(f.decision, 'add');
  assert.equal(f.tier, null);
});

test('consultHoldLabelDiagnostics: labelPresent mirrors the decision for object and string labels', () => {
  const obj = consultHoldLabelDiagnostics({ ...LABEL_INPUT, tier: 'T2', labels: [{ name: 'consult-hold' }], reviews: [] });
  const str = consultHoldLabelDiagnostics({ ...LABEL_INPUT, tier: 'T2', labels: ['consult-hold'], reviews: [] });
  assert.equal(obj.labelPresent, true);
  assert.equal(str.labelPresent, true);
  // Both mirror consultHoldLabelAction's action exactly on the same input.
  const objAction = consultHoldLabelAction({ ...LABEL_INPUT, tier: 'T2', labels: [{ name: 'consult-hold' }], reviews: [] });
  const strAction = consultHoldLabelAction({ ...LABEL_INPUT, tier: 'T2', labels: ['consult-hold'], reviews: [] });
  assert.equal(obj.decision, objAction.action);
  assert.equal(str.decision, strAction.action);
});

test('t/2647 privacy: the diagnostics never carry review bodies, tokens or third-party logins', () => {
  const SECRET_BODY = 'Approved (Tech Lead): ghp_SECRETtokenVALUE1234567890';
  const reviews = [
    { state: 'APPROVED', commitId: HEAD, login: APP_LOGIN, body: SECRET_BODY, submittedAt: '2026-10-19T12:06:00Z' },
    { state: 'APPROVED', commitId: HEAD, login: 'some-human', body: 'a private note only humans read', submittedAt: '2026-10-19T12:09:00Z' },
  ];
  const d = consultHoldLabelDiagnostics({ ...LABEL_INPUT, tier: 'T2', reviews });
  const serialized = JSON.stringify(d);
  assert.doesNotMatch(serialized, /ghp_SECRETtokenVALUE/);
  assert.doesNotMatch(serialized, /private note only humans read/);
  assert.doesNotMatch(serialized, /some-human/);
  assert.doesNotMatch(serialized, /ai-triad-reviewer-jpsnover/);
  // No key named body/token/secret/authorization anywhere in the diagnostics tree.
  const keys = [];
  const walk = (o) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { keys.push(k); walk(v); } };
  walk(d);
  assert.deepEqual(keys.filter((k) => /^(body|token|secret|authorization)/i.test(k)), []);
  // And the decision still agrees with consultHoldLabelAction on the same input.
  assert.equal(d.decision, consultHoldLabelAction({ ...LABEL_INPUT, tier: 'T2', reviews }).action);
});
