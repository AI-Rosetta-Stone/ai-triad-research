// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/868 (t/739 decision 6): walk every gate rule in docs/review-routing.md and assert the shared
// approval predicate enforces it, so the doc and the gate cannot drift apart silently.
//
// The doc has no table: its gate rules are the bold-labelled bullets of "Design Gate" and the
// "PR Body Tier Line" paragraph. The walk:
//   1. pins the doc's section list: every `## ` section is classified as a gate section (walked) or a
//      process section (routing, queue mechanics: no predicate decides them). A new section fails.
//   2. maps every bullet label in the gate sections to a RULE. An unmapped label fails. Each RULE
//      quotes the doc words it checks; if the doc no longer says them, it fails (re-map the rule).
//   3. runs each RULE's PR fixtures (tier, user-facing paths, reviewer-App approvals by role at the
//      head) through merge-approval's evaluatePullRequest (rules B and D: evaluateT1ApprovalGuard
//      and design-gate.mjs's designGateVerdict) and asserts the documented verdict.
//   4. resolves every path the doc names in the user-facing lists to a sample path and asserts
//      isUserFacingPath (design-review-scope.mjs) agrees, gated or exempt.
// KNOWN_DRIFT lists doc-vs-gate disagreements observed on main; the test asserts the observed set
// equals it exactly, so a new drift fails and a fixed one must be removed. The doc is AI Rosetta
// Stone's (read, never edited here); a gate fix is a gate change.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluatePullRequest } from './merge-approval-verdict.mjs';
import { isUserFacingPath } from './design-review-scope.mjs';
import { T1_REVIEWER_ROLES } from './t1-approval-guard-predicate.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DOC_PATH = path.join(here, '..', '..', 'docs', 'review-routing.md');
const DOC = readFileSync(DOC_PATH, 'utf8');

// Doc/gate disagreements observed on main (format: `<rule>: <scenario>`). Empty means none.
export const KNOWN_DRIFT = Object.freeze([]);

const APP = REVIEWER_APP_REST_LOGIN;
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const FULL = 'AI-Rosetta-Stone/ai-triad-research';
const PUSH_MS = Date.parse('2026-11-26T10:00:00Z');
const BEFORE = '2026-11-26T09:00:00Z';
const AFTER = '2026-11-26T11:00:00Z';
const TIER_CONFIG = { r1Paths: [], r1Globs: [], schemaDirPrefixes: [] };
const UI = 'taxonomy-editor/src/renderer/components/Foo.tsx';
const NON_UI = 'docs/readme.md';

let reviewId = 0;
const review = (body, { commit = HEAD, at = AFTER } = {}) => ({
  id: ++reviewId, user: { login: APP }, state: 'APPROVED', body, commit_id: commit, submitted_at: at, author_association: 'NONE',
});
const appComment = (body, at) => ({ user: { login: APP }, body, created_at: at, updated_at: at });
const approve = (role, o) => review(`Approved (${role}): ok`, o);
const botCommit = (over = {}) => ({
  sha: 'c'.repeat(40), author: { login: 'dependabot[bot]' }, committer: { login: 'web-flow' },
  commit: { verification: { verified: true, reason: 'valid' } }, ...over,
});
const healCommit = () => ({
  sha: 'd'.repeat(40), author: null, committer: null,
  commit: { author: { name: 'dependabot-heal[bot]' }, verification: { verified: false, reason: 'unsigned' } },
});
const BUMP_PATCH = '@@ -5,3 +5,3 @@\n   "dependencies": {\n-    "left-pad": "^1.0.0",\n+    "left-pad": "^1.0.1",\n   }';
const BUMP_FILES = [{ filename: 'taxonomy-editor/package.json', status: 'modified', patch: BUMP_PATCH }];
const depFacts = (commits) => ({ authorLogin: 'dependabot[bot]', headRepo: FULL, baseRepo: FULL, commits, commitsTotal: commits.length, files: BUMP_FILES, filesTotal: BUMP_FILES.length });

/** A merge-approval PR fixture: tier line, changed paths, reviewer-App reviews/comments. */
function pr({ tier = 'T1', body, paths = [NON_UI], reviews = [], comments = [], branch = 'renderer/t868-x', dependabot } = {}) {
  return {
    number: 868, headSha: HEAD, body: body ?? (tier ? `Tier: ${tier}\n\nchange` : 'change'), headRefName: branch,
    files: paths.map((filename) => ({ filename })), filesTruncated: false, scriptsGatePaths: [], reviews, comments, labels: [],
    headPushedAtMs: PUSH_MS, ...(dependabot ? { dependabot } : {}),
  };
}

// A scenario: [name, fixture, expected]. expected is { ok } for the whole verdict, or { B, D } for
// rule B (t1-approval) / rule D (design-gate) pass(true)/fail(false).
const S = (name, fixture, expected) => ({ name, fixture, expected });

// ── The section list (step 1) ────────────────────────────────────────────────────────────────
const GATE_SECTIONS = ['Design Gate — User-Facing Changes (PI directive 2026-11-02, t/4781)', 'PR Body Tier Line (t/751)'];
const PROCESS_SECTIONS = [
  'Review Routing — Quality (TL) vs Main (TL)', // who to ask; no predicate decides it
  'Meta-Doc Accuracy Skim — LessonsLearned / AGENTS.md PRs (t/3362, audit G4)',
  'Delta re-stamp (t/397, PI-approved 2026-11-11)',
  'Carry-over and Requires lines in an approval (t/2058, t/2079)',
  "Reading a PR's review state (no assumptions)",
  'Async Review (implement-then-review)',
  'Review Queue Mechanics (required for all design reviews)',
  // t/439 / t/962: how Second Opinion records a clearance (consult-hold-guard reads it, not the shared approval predicate
  // this walk exercises; it is never the T1/T2 approval), so no rule in this walk decides it.
  'Second Opinion clearance is a reviewer-App review (t/439, TL t/439#4)',
  // t/2270: the review pilot's reviewer-routing rules for two weeks (one reviewer, the blocking-finding first line, Quality's Mutants: line).
  // The gate reads the Requires: and CHANGES_REQUESTED parts through other sections' rules; the rest is how people review, so no predicate here decides it.
  'Review pilot, 2026-12-16 to 2026-12-30 (D-177, D-179; t/2271, t/2272, t/2273, t/2274)',
];

// ── The rules (step 2/3). `quotes`: doc words the rule checks; `process`: no predicate decides it. ──
export const RULES = {
  'User-facing': {
    quotes: ['non-test `.tsx` or `.css`', '`lib/electron-shared/introCopy.ts`', 'Test-, fixture- and type-only changes are not'],
    scenarios: [
      S('a renderer .tsx change with no Design verdict fails D', pr({ tier: 'T0', paths: [UI] }), { D: false }),
      S('a renderer .test.tsx change is not user-facing', pr({ tier: 'T0', paths: ['taxonomy-editor/src/renderer/components/Foo.test.tsx'] }), { D: true }),
      S('a docs-only change is not user-facing', pr({ tier: 'T0', paths: [NON_UI] }), { D: true }),
    ],
  },
  Author: { quotes: ['before/after screenshots'], process: 'the author attaches evidence and pings Design; no predicate reads it' },
  'Passes the gate': {
    quotes: ['`Approved (Design): …`', '`Design-exempt (Design): <reason>`', '**Only Design grants an exemption.**', 'A new push needs Design again.'],
    scenarios: [
      S('Approved (Design) on the head passes D', pr({ tier: 'T0', paths: [UI], reviews: [approve('Design')] }), { D: true }),
      S('Design-exempt (Design) on the head passes D', pr({ tier: 'T0', paths: [UI], reviews: [review('Design-exempt (Design): no visible change')] }), { D: true }),
      S('Design-exempt from Quality does not pass D', pr({ tier: 'T0', paths: [UI], reviews: [review('Design-exempt (Quality): trivial')] }), { D: false }),
      S('Approved (Design) on an older commit does not pass D', pr({ tier: 'T0', paths: [UI], reviews: [approve('Design', { commit: OLD, at: BEFORE })] }), { D: false }),
    ],
  },
  Arming: {
    quotes: ['**even at T0**', 'A user-facing T1 needs both Quality\'s and Design\'s approvals.'],
    scenarios: [
      S('user-facing T0 with no Design verdict does not pass', pr({ tier: 'T0', paths: [UI] }), { ok: false, B: true, D: false }),
      S('user-facing T0 with Design passes', pr({ tier: 'T0', paths: [UI], reviews: [approve('Design')] }), { ok: true }),
      S('user-facing T1 with Quality only does not pass', pr({ paths: [UI], reviews: [approve('Quality')] }), { ok: false, B: true, D: false }),
      S('user-facing T1 with Design only does not pass', pr({ paths: [UI], reviews: [approve('Design')] }), { ok: false, B: false, D: true }),
      S('user-facing T1 with Quality and Design passes', pr({ paths: [UI], reviews: [approve('Quality'), approve('Design')] }), { ok: true }),
    ],
  },
  'Who counts as the tier\'s review (t/739)': {
    quotes: ['A T1 or T2 approval counts only from a T1 reviewer role: Quality, Tech Lead or Security', '`Approved (Design):` is the Design gate and never counts as the T1 review', 'The branch owner\'s own role never counts.'],
    roles: ['Quality', 'Tech Lead', 'Security'],
    scenarios: [
      ...['Quality', 'Tech Lead', 'Security'].map((role) => S(`T1 approved by ${role} passes B`, pr({ reviews: [approve(role)] }), { B: true })),
      S('T2 approved by Quality alone fails B (t/2578)', pr({ tier: 'T2', reviews: [approve('Quality')] }), { B: false }),
      S('T2 approved by Second Opinion and Tech Lead passes B (t/2578)', pr({ tier: 'T2', reviews: [approve('Second Opinion'), approve('Tech Lead')] }), { B: true }),
      S('T2 with no approval fails B', pr({ tier: 'T2' }), { B: false }),
      S('T1 approved by Design alone fails B (#5553)', pr({ reviews: [approve('Design')] }), { B: false }),
      S('T1 approved by another role (Sage) fails B', pr({ reviews: [approve('Sage')] }), { B: false }),
      S('T1 on a quality/ branch approved by Quality fails B (owner role)', pr({ branch: 'quality/t868-x', reviews: [approve('Quality')] }), { B: false }),
      S('T1 on a security/ branch approved by Security fails B (owner role)', pr({ branch: 'security/t868-x', reviews: [approve('Security')] }), { B: false }),
    ],
  },
  'Hold label (until `design-review-guard` is required)': { quotes: ['`no-auto-enqueue`'], process: 'a label the author and Design apply; the sweeps read it, the approval predicate does not' },
  'Checklist and evidence standard': { quotes: ['`docs/design-review.md`'], process: 'review checklist; no predicate' },
  Enforcement: { quotes: ['`design-review-guard`'], process: 'names the check that will become required; branch protection, not the predicate' },
  'Rule D (t/751, t/752)': {
    quotes: ['at every tier', 'A comment counts only if it was posted after the head\'s push.', '`operations/devops/design-gate.mjs`', 'The exemption is never a line in the PR body.'],
    scenarios: [
      ...['T0', 'T1', 'T2'].map((tier) => S(`user-facing ${tier} with no Design verdict fails D`, pr({ tier, paths: [UI], reviews: [approve('Quality')] }), { D: false })),
      S('a Design approval comment after the push passes D', pr({ tier: 'T0', paths: [UI], comments: [appComment('Approved (Design): ok', AFTER)] }), { D: true }),
      S('a Design approval comment before the push does not pass D', pr({ tier: 'T0', paths: [UI], comments: [appComment('Approved (Design): ok', BEFORE)] }), { D: false }),
      S('a Design-exempt line in the PR body does not pass D', pr({ tier: 'T0', body: 'Tier: T0\nDesign-exempt (Design): none', paths: [UI] }), { D: false }),
      S('Quality\'s approval is not Design\'s', pr({ tier: 'T0', paths: [UI], reviews: [approve('Quality')] }), { D: false }),
    ],
  },
  'Design-gated paths outside the renderer (t/752#2)': {
    quotes: ['Exempt: tests, `*.generated.ts`, `exp-*` files and context builders', '`design-review-scope.mjs`'],
    scenarios: [
      S('a lib/debate/synthesisPipeline.ts change with no Design verdict fails D', pr({ tier: 'T1', paths: ['lib/debate/synthesisPipeline.ts'], reviews: [approve('Quality')] }), { ok: false, B: true, D: false }),
      S('a lib/debate/context.ts change is exempt', pr({ tier: 'T0', paths: ['lib/debate/context.ts'] }), { D: true }),
    ],
  },
  'PR Body Tier Line (t/751)': {
    paragraph: true,
    quotes: ['is treated as **T1** by the guard and merge-approval', 'Only a Dependabot PR is exempt, and only when every commit is verified, authored by `dependabot[bot]` and committed by `web-flow`', 'A lockfile-healed Dependabot PR is not exempt and needs a T1 review.'],
    scenarios: [
      S('no Tier line and no approval fails B', pr({ tier: null }), { B: false }),
      S('no Tier line with Quality approval passes B', pr({ tier: null, reviews: [approve('Quality')] }), { B: true }),
      S('no Tier line with Design approval only fails B', pr({ tier: null, reviews: [approve('Design')] }), { B: false }),
      S('clean Dependabot PR with no Tier line is exempt from B', pr({ tier: null, body: 'Bumps left-pad.', branch: 'dependabot/npm_and_yarn/left-pad', dependabot: depFacts([botCommit()]) }), { B: true }),
      S('Dependabot commit not by web-flow is not exempt', pr({ tier: null, body: 'Bumps left-pad.', branch: 'dependabot/npm_and_yarn/left-pad', dependabot: depFacts([botCommit({ committer: { login: 'jpsnover' } })]) }), { B: false }),
      S('lockfile-healed Dependabot PR is not exempt', pr({ tier: null, body: 'Bumps left-pad.', branch: 'dependabot/npm_and_yarn/left-pad', dependabot: depFacts([botCommit(), healCommit()]) }), { B: false }),
      S('lockfile-healed Dependabot PR with Quality approval passes B', pr({ tier: null, body: 'Bumps left-pad.', branch: 'dependabot/npm_and_yarn/left-pad', dependabot: depFacts([botCommit(), healCommit()]), reviews: [approve('Quality')] }), { B: true }),
    ],
  },
};

// ── Parsing ──────────────────────────────────────────────────────────────────────────────────
/** PURE. { title: body } for every `## ` section. */
export function sections(doc) {
  const out = new Map();
  let cur = null;
  for (const line of doc.split(/\r?\n/)) {
    const m = /^## (.+?)\s*$/.exec(line);
    if (m) { cur = m[1]; out.set(cur, []); continue; }
    if (cur) out.get(cur).push(line);
  }
  return new Map([...out].map(([k, v]) => [k, v.join('\n')]));
}

/** PURE. Top-level `- **Label:** text` bullets: [{ label, text }]. A top-level bullet with no bold label gets label null. */
export function bullets(body) {
  const out = [];
  for (const line of body.split('\n')) {
    if (!line.startsWith('- ')) continue;
    const m = /^- \*\*(.+?):?\*\*:?\s*(.*)$/.exec(line);
    out.push(m ? { label: m[1].replace(/:$/, ''), text: line } : { label: null, text: line });
  }
  return out;
}

// Doc path token -> [samplePath, userFacing] (step 4). Returns null when the token can't be mapped.
const RENDERER_DIRS = ['taxonomy-editor/src/renderer/**', 'summary-viewer/src/**'];
const SHARED = 'taxonomy-editor/src/renderer/hooks/useDebateStore/shared/';
const NOT_A_PATH = new Set(['.tsx', '.css', 'design-review-scope.mjs', 'useDebateStore']);
export function pathSamples(token, { exempt, renderer }) {
  if (NOT_A_PATH.has(token)) return [];
  if (RENDERER_DIRS.includes(token)) {
    const d = token.slice(0, -2);
    return [[`${d}x/Foo.tsx`, true], [`${d}x/foo.css`, true], [`${d}x/Foo.test.tsx`, false], [`${d}x/__fixtures__/Foo.tsx`, false], [`${d}x/foo.ts`, false]];
  }
  if (token === 'lib/electron-shared/introCopy.ts') return [[token, true]];
  if (token === 'index.html') return [['index.html', true], ['summary-viewer/public/share/index.html', true]];
  if (token === '*.generated.ts') return [['lib/debate/prompts.generated.ts', false]];
  if (token === 'exp-*') return [['lib/debate/exp-1.ts', false]];
  if (/^[\w/]+\.ts$/.test(token)) return [[renderer ? `${SHARED}${token.replace(/^shared\//, '')}` : `lib/debate/${token}`, !exempt]];
  return null;
}

/** PURE. Every backticked token in the two path bullets, with its samples; unmapped tokens listed. */
export function walkPaths(doc) {
  const design = bullets(sections(doc).get(GATE_SECTIONS[0]) ?? '');
  const samples = [];
  const unmapped = [];
  for (const label of ['User-facing', 'Design-gated paths outside the renderer (t/752#2)']) {
    const b = design.find((x) => x.label === label);
    if (!b) { unmapped.push(`bullet missing: ${label}`); continue; }
    const exemptAt = b.text.indexOf('Exempt:');
    const rendererAt = b.text.indexOf("the renderer's");
    for (const m of b.text.matchAll(/`([^`]+)`/g)) {
      const at = m.index;
      const ctx = { exempt: exemptAt >= 0 && at > exemptAt, renderer: rendererAt >= 0 && at > rendererAt && (exemptAt < 0 || at < exemptAt) };
      const s = pathSamples(m[1], ctx);
      if (s === null) unmapped.push(`${label}: \`${m[1]}\``);
      else samples.push(...s.map(([p, uf]) => ({ token: m[1], path: p, userFacing: uf })));
    }
  }
  return { samples, unmapped };
}

/**
 * PURE (given evaluate/isUF). Walks the doc. Returns { unmapped, missingQuotes, drift } where drift
 * lists `<rule>: <scenario>` for every documented verdict the gate does not give.
 */
export function walk(doc, { evaluate = (p) => evaluatePullRequest(p, { tierConfig: TIER_CONFIG }), isUF = isUserFacingPath, t1Roles = T1_REVIEWER_ROLES } = {}) {
  const secs = sections(doc);
  const unmapped = [];
  const missingQuotes = [];
  const drift = [];
  for (const title of secs.keys()) if (!GATE_SECTIONS.includes(title) && !PROCESS_SECTIONS.includes(title)) unmapped.push(`section: ${title}`);
  for (const title of [...GATE_SECTIONS, ...PROCESS_SECTIONS]) if (!secs.has(title)) unmapped.push(`section missing from the doc: ${title}`);

  const texts = new Map();
  const design = bullets(secs.get(GATE_SECTIONS[0]) ?? '');
  for (const b of design) {
    if (b.label === null || !RULES[b.label]) unmapped.push(`bullet: ${b.label ?? b.text.slice(0, 60)}`);
    else texts.set(b.label, b.text);
  }
  texts.set('PR Body Tier Line (t/751)', secs.get(GATE_SECTIONS[1]) ?? '');
  for (const [label, rule] of Object.entries(RULES)) {
    const text = texts.get(label);
    if (text === undefined) { unmapped.push(`rule with no bullet in the doc: ${label}`); continue; }
    for (const q of rule.quotes) if (!text.includes(q)) missingQuotes.push(`${label}: "${q}"`);
    if (rule.roles && [...t1Roles].join('|') !== rule.roles.join('|')) drift.push(`${label}: T1_REVIEWER_ROLES is ${[...t1Roles].join(', ')}`);
    for (const s of rule.scenarios ?? []) {
      const v = evaluate(structuredClone(s.fixture));
      const got = { ok: v.ok, B: !(v.failed ?? []).includes('B'), D: !(v.failed ?? []).includes('D') };
      const bad = Object.entries(s.expected).filter(([k, want]) => got[k] !== want).map(([k, want]) => `${k} expected ${want ? 'pass' : 'fail'}`);
      if (bad.length) drift.push(`${label}: ${s.name} (${bad.join(', ')})`);
    }
  }
  const p = walkPaths(doc);
  unmapped.push(...p.unmapped);
  for (const s of p.samples) if (isUF(s.path) !== s.userFacing) drift.push(`paths: \`${s.token}\` -> ${s.path} should be ${s.userFacing ? 'user-facing' : 'exempt'}`);
  return { unmapped, missingQuotes, drift, samples: p.samples.length, scenarios: Object.values(RULES).reduce((n, r) => n + (r.scenarios?.length ?? 0), 0) };
}

// ── The tests ────────────────────────────────────────────────────────────────────────────────
test('t/868: every section and every Design Gate bullet of docs/review-routing.md maps to a rule; no rule lost its words', () => {
  const r = walk(DOC);
  assert.deepEqual(r.unmapped, [], 'a doc section/bullet/path the walk cannot map: classify it in GATE_SECTIONS/PROCESS_SECTIONS or add a RULE');
  assert.deepEqual(r.missingQuotes, [], 'the doc no longer says what a RULE checks: re-map the rule to the new wording');
});

test('t/868: the shared predicate gives every documented verdict (drift set equals KNOWN_DRIFT exactly)', () => {
  const r = walk(DOC);
  assert.ok(r.scenarios >= 30, `walked ${r.scenarios} PR fixtures`);
  assert.ok(r.samples >= 25, `walked ${r.samples} path samples`);
  assert.deepEqual(r.drift, [...KNOWN_DRIFT]);
});

// t/2881, t/2883: the doc says the debate PROMPT files are not Design-gated (a paragraph outside the walked bullets), so the doc and the predicate must agree on that too: every path the
// paragraph names is NOT user-facing under the real predicate, and the paragraph says so. The other direction (a gated path the doc lists must be user-facing) is the walk above.
test('t/2881: the doc paragraph naming the prompt files as NOT gated agrees with the predicate for every path it names', () => {
  const para = DOC.split('\n').find((l) => l.startsWith('**Prompt files are not Design-gated'));
  assert.ok(para, 'docs/review-routing.md has the prompt-files paragraph (t/2881)');
  assert.match(para, /so they are not in the list above/);
  const samples = new Map([
    ['lib/debate/prompts.ts', 'lib/debate/prompts.ts'],
    ['lib/debate/argumentNetwork/prompts.ts', 'lib/debate/argumentNetwork/prompts.ts'],
    ['lib/debate/prompts/**', 'lib/debate/prompts/opening.ts'],
    ['useDebateStore/shared/prompts.ts', 'taxonomy-editor/src/renderer/hooks/useDebateStore/shared/prompts.ts'],
  ]);
  const tokens = [...para.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((t) => samples.has(t));
  assert.deepEqual([...tokens].sort(), [...samples.keys()].sort(), 'the paragraph names all four prompt paths');
  for (const t of tokens) assert.equal(isUserFacingPath(samples.get(t)), false, `${t} is documented as not gated, so the predicate must say not user-facing`);
});

test('t/868: every gate rule is either walked with PR fixtures or named as process-only with a reason', () => {
  for (const [label, rule] of Object.entries(RULES)) {
    assert.ok((rule.scenarios?.length ?? 0) > 0 || (typeof rule.process === 'string' && rule.process.length > 10), label);
    assert.ok(rule.quotes.length > 0, `${label} quotes the doc`);
  }
});

// ── Red arms: the walk fails on drift ────────────────────────────────────────────────────────
test('t/868 RED: a new Design Gate bullet the walk has no rule for is reported unmapped', () => {
  const doc = DOC.replace('- **Enforcement:**', '- **Fast lane:** a T1 PR with a green CI needs no review.\n- **Enforcement:**');
  assert.notEqual(doc, DOC);
  assert.deepEqual(walk(doc).unmapped, ['bullet: Fast lane']);
});

test('t/868 RED: rewording a rule (Design added to the T1 roles) is caught as a missing quote', () => {
  const doc = DOC.replace('Quality, Tech Lead or Security', 'Quality, Tech Lead, Security or Design');
  assert.notEqual(doc, DOC);
  assert.deepEqual(walk(doc).missingQuotes, ["Who counts as the tier's review (t/739): \"A T1 or T2 approval counts only from a T1 reviewer role: Quality, Tech Lead or Security\""]);
});

test('t/868 RED: a new doc section is unmapped until classified', () => {
  assert.deepEqual(walk(`${DOC}\n## Emergency merges\n\nAnyone may merge.\n`).unmapped, ['section: Emergency merges']);
});

test('t/868 RED: a predicate that counts Design as the T1 review (the #5553 regression) is drift', () => {
  const lax = (p) => {
    const q = structuredClone(p);
    for (const r of q.reviews) r.body = r.body.replace(/^Approved \(Design\)/, 'Approved (Quality)');
    const v = evaluatePullRequest(q, { tierConfig: TIER_CONFIG });
    // Keep D as the real gate saw it, so only rule B is mutated.
    const realD = evaluatePullRequest(p, { tierConfig: TIER_CONFIG }).failed.includes('D');
    const failed = v.failed.filter((x) => x !== 'D').concat(realD ? ['D'] : []);
    return { ...v, failed, ok: failed.length === 0 };
  };
  const d = walk(DOC, { evaluate: lax }).drift;
  assert.ok(d.includes("Who counts as the tier's review (t/739): T1 approved by Design alone fails B (#5553) (B expected fail)"), d.join('\n'));
  assert.ok(d.some((x) => x.startsWith('Arming: user-facing T1 with Design only does not pass')), d.join('\n'));
});

test('t/868 RED: a gate that skips Design at T0, or a scope that drops a doc path, is drift', () => {
  const noT0 = (p) => {
    const v = evaluatePullRequest(p, { tierConfig: TIER_CONFIG });
    if (!/^Tier: T0/.test(p.body)) return v;
    const failed = v.failed.filter((x) => x !== 'D');
    return { ...v, failed, ok: failed.length === 0 };
  };
  assert.ok(walk(DOC, { evaluate: noT0 }).drift.some((x) => x.startsWith('Arming: user-facing T0 with no Design verdict')));
  const scope = (p) => p !== 'lib/debate/formatters.ts' && isUserFacingPath(p);
  assert.ok(walk(DOC, { isUF: scope }).drift.includes('paths: `formatters.ts` -> lib/debate/formatters.ts should be user-facing'));
  assert.ok(walk(DOC, { t1Roles: ['Quality', 'Tech Lead', 'Security', 'Design'] }).drift.some((x) => x.includes('T1_REVIEWER_ROLES')));
});

test('t/868 RED: an unknown path token in the user-facing list is unmapped', () => {
  const doc = DOC.replace('`lib/electron-shared/introCopy.ts`', '`lib/electron-shared/introCopy.ts`, `site/**`');
  assert.deepEqual(walkPaths(doc).unmapped, ['User-facing: `site/**`']);
});
