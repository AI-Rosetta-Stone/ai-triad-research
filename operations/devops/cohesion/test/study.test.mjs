// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1135: tests of study.mjs: the pre-registration gate (outcomes REFUSES without a matching preregistration), the recovered-commit cleaning of
// Amendment 1 item 5, the partition scoring against lib/partition-replay, argument parsing.
// Run: node --test operations/devops/cohesion/test/study.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanRecovered, filterOptsOf, parseArgs, scorePartition, renderReport } from '../study.mjs';
import { gitBlobSha, sha256Bytes, verifyPreregistration } from '../lib/study-stats/prereg.mjs';
import { replayPartition } from '../lib/partition-replay/partition-replay.mjs';
import { loadConfig } from '../util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUDY = path.join(HERE, '..', 'study.mjs');
const { config } = loadConfig();

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-'));
  const plan = path.join(dir, 'plan.md'); fs.writeFileSync(plan, 'the plan\n');
  const studyDir = path.join(dir, 'study'); fs.mkdirSync(studyDir, { recursive: true });
  const pred = path.join(studyDir, 'prediction.json'); fs.writeFileSync(pred, '{"families":[]}\n');
  const mde = path.join(studyDir, 'mde.json'); fs.writeFileSync(mde, '{"mde":{}}\n');
  const prereg = path.join(dir, 'study-preregistration.json');
  const planSha = (f) => gitBlobSha(fs.readFileSync(f));
  const write = (over = {}) => fs.writeFileSync(prereg, JSON.stringify({ predictionSha256: sha256Bytes(fs.readFileSync(pred)), mdeSha256: sha256Bytes(fs.readFileSync(mde)), planBlobSha: planSha(plan), ...over }));
  return { dir, studyDir, plan, pred, mde, prereg, planSha, write };
}
const verify = (s) => verifyPreregistration({ preregFile: s.prereg, predictionFile: s.pred, mdeFile: s.mde, planFile: s.plan, planBlobSha: s.planSha });
const refusal = (re) => (e) => e.name === 'ActionableError' && re.test(e.message);
/** The exact ActionableError text the CLI prints (Goal / Problem / Location / Next Steps). */
const expected = (problem, nextSteps) => `Goal: Compute the study outcomes only after the pre-registration (plan section 5)\nProblem: ${problem}\nLocation: operations/devops/cohesion/study.mjs outcomes\nNext Steps:\n${nextSteps.map((n) => `  - ${n}`).join('\n')}\n`;
const cli = (s) => spawnSync(process.execPath, [STUDY, 'outcomes', '--study-dir', s.studyDir, '--prereg-file', s.prereg, '--plan-file', s.plan], { encoding: 'utf8' });

test('the git blob sha of known bytes matches git hash-object', () => {
  assert.equal(gitBlobSha('hello\n'), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('outcomes gate (library): refuses on a missing file, a missing mde registration, and every hash mismatch; accepts a full match', () => {
  const s = scratch(); assert.throws(() => verify(s), refusal(/preregistration file .* does not exist/));
  s.write(); assert.doesNotThrow(() => verify(s));
  fs.writeFileSync(s.pred, '{"families":[1]}\n');
  assert.throws(() => verify(s), refusal(/SHA-256 .*prediction\.json.* recorded/));
  s.write(); fs.writeFileSync(s.mde, '{"mde":{"x":1}}\n');
  assert.throws(() => verify(s), refusal(/SHA-256 .*mde\.json.* recorded/));
  s.write(); fs.writeFileSync(s.plan, 'the plan, edited\n');
  assert.throws(() => verify(s), refusal(/plan file blob sha/));
  s.write(); fs.rmSync(s.mde);
  assert.throws(() => verify(s), refusal(/mde\.json is missing/));
  fs.rmSync(s.pred);
  assert.throws(() => verify(s), refusal(/prediction\.json is missing/));
  fs.writeFileSync(s.pred, "{}"); fs.writeFileSync(s.mde, "{}");
  s.write({ mdeSha256: undefined });
  assert.throws(() => verify(s), refusal(/records no mdeSha256/));
  fs.writeFileSync(s.prereg, '{not json');
  assert.throws(() => verify(s), refusal(/not valid JSON/));
  fs.writeFileSync(s.prereg, '{}');
  assert.throws(() => verify(s), refusal(/lacks predictionSha256/));
});

test('REFUSAL 1: study.mjs outcomes with no preregistration file exits 1 with exactly this stderr', () => {
  const s = scratch();
  const r = cli(s);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, expected(`the preregistration file ${s.prereg} does not exist`, ['Run `node study.mjs predict` (replay prediction only), commit study-preregistration.json, then run outcomes']));
  assert.equal(fs.existsSync(path.join(s.studyDir, 'outcomes.json')), false);
});

test('REFUSAL 2: study.mjs outcomes with a prediction.json whose hash does not match exits 1 with exactly this stderr', () => {
  const s = scratch(); s.write(); fs.writeFileSync(s.pred, '{"families":["tampered"]}\n');
  const r = cli(s);
  const actual = sha256Bytes(fs.readFileSync(s.pred));
  assert.equal(r.status, 1);
  assert.equal(r.stderr, expected(`the SHA-256 of ${s.pred} is ${actual}, the preregistration recorded ${JSON.parse(fs.readFileSync(s.prereg, 'utf8')).predictionSha256}`, [
    'The prediction changed after it was registered: restore prediction.json, or if the change is deliberate record it as a dated amendment and register again before outcomes',
  ]));
  assert.equal(fs.existsSync(path.join(s.studyDir, 'outcomes.json')), false);
});

test('REFUSAL 3: study.mjs outcomes with an mde.json whose hash does not match exits 1 with exactly this stderr', () => {
  const s = scratch(); s.write(); fs.writeFileSync(s.mde, '{"mde":{"tampered":true}}\n');
  const r = cli(s);
  const actual = sha256Bytes(fs.readFileSync(s.mde));
  assert.equal(r.status, 1);
  assert.equal(r.stderr, expected(`the SHA-256 of ${s.mde} is ${actual}, the preregistration recorded ${JSON.parse(fs.readFileSync(s.prereg, 'utf8')).mdeSha256}`, [
    'The MDE changed after it was registered: restore mde.json, or record a dated amendment and register again before outcomes',
  ]));
  assert.equal(fs.existsSync(path.join(s.studyDir, 'outcomes.json')), false);
});

test('REFUSAL 4: study.mjs outcomes with a plan file whose blob sha does not match exits 1 with exactly this stderr', () => {
  const s = scratch(); s.write(); const before = s.planSha(s.plan); fs.writeFileSync(s.plan, 'the plan, edited after registration\n');
  const r = cli(s);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, expected(`the plan file blob sha is ${s.planSha(s.plan)}, the preregistration recorded ${before}`, ['The plan was edited after registration: changes are dated amendments at the foot and need a new registration']));
});

test('REFUSAL 5: an mde registration is required: a preregistration with only a prediction hash refuses', () => {
  const s = scratch(); s.write({ mdeSha256: undefined });
  const r = cli(s);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, expected(`the preregistration file ${s.prereg} records no mdeSha256: the MDE was not registered`, ['Run `node study.mjs mde` (placebo and treated PRE data only), commit study-preregistration.json, then run outcomes']));
});

test('unknown sub-command and argument errors are ActionableErrors', () => {
  const r = spawnSync(process.execPath, [STUDY, 'frobnicate'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown sub-command/);
  assert.deepEqual(parseArgs(['predict', '--dry-run', '--repo', '.']), { _: 'predict', 'dry-run': true, repo: '.' });
  assert.throws(() => parseArgs(['predict', 'oops']), refusal(/unexpected argument/));
});

test('Amendment 1 item 5: recovered bot, empty and ticketless commits are dropped (with their reason); direct commits are never dropped here', () => {
  const o = filterOptsOf(config);
  const c = (over) => ({ sha: over.sha, ms: 1, author: 'Dev', email: 'd@x', subject: 'feat: x (t/1)', body: '', files: ['a.ts'], ...over });
  const { kept, dropped } = cleanRecovered([
    c({ sha: 'direct-no-ticket', subject: 'chore: x' }),
    c({ sha: 'rec-ok', viaPr: 1 }),
    c({ sha: 'rec-bot', viaPr: 1, author: 'dependabot[bot]' }),
    c({ sha: 'rec-empty', viaPr: 1, files: [] }),
    c({ sha: 'rec-ticketless', viaPr: 1, subject: 'wip' }),
  ], o);
  assert.deepEqual(kept.map((x) => x.sha), ['direct-no-ticket', 'rec-ok']);
  assert.deepEqual(dropped.map((x) => [x.sha, x.reason]), [['rec-bot', 'bot'], ['rec-empty', 'empty'], ['rec-ticketless', 'no_ticket']]);
});

test('scorePartition reproduces partition-replay (cut, and the exact rank is consistent with its rounded percentile)', () => {
  const symbols = Array.from({ length: 12 }, (_, i) => ({ name: `s${i}`, lines: 20 + 7 * i }));
  const refs = { s0: ['s1'], s2: ['s3'] };
  const partition = [{ symbols: ['s0', 's1', 's2', 's3', 's4', 's5'] }, { symbols: ['s6', 's7', 's8', 's9', 's10', 's11'] }];
  const tickets = Array.from({ length: 16 }, (_, i) => ({ id: `t/${i}`, symbols: [`s${(i * 5) % 6}`, ...(i % 4 === 0 ? ['s2'] : [])] }));
  const model = { barrelLines: 5, pairedTests: [{ path: 'x.test.ts', lines: 30 }] };
  const cfg = config.costModel;
  const rec = replayPartition({ candidateId: 'x', partitionSource: 'landed', symbols, refs, partition, tickets, model, mode: 'split', config: cfg, warn: () => {} });
  const sc = scorePartition({ symbols, refs, partition, tickets, model, config: cfg });
  assert.ok(Math.abs(sc.reduction - -rec.readCostChange) < 1e-3);
  assert.equal(sc.randomCount, 200);
  assert.ok(Math.abs(Math.round((100 * sc.randomsBelow) / 200) - rec.randomPercentile) <= 1);
});

test('the report renders and carries the plan sha, the prediction hash and the P vs P_events wording', () => {
  const rows = [{ family: 'f', pre: 0.5, post: 0.4, shift: -0.1, controlShift: 0, d: -0.1, nPre: 8, nPost: 8 }];
  const t = { rows, inference: { withheld: 'fewer than 6 treated families remain: table only, no interval' }, placebo: { n: 0, dSd: null, dMedian: null, rawShiftMedian: null }, treatedShiftMedian: -0.1, regressionToTheMean: 'x' };
  const r = {
    cutoff: 'c', options: { seed: 1, minTickets: 8 }, treatedDropped: [], treatedRemaining: 1, preCause: [{ family: 'f', preTickets: 2, postTickets: 9, preCommits: 20, ticketlessPreCommits: 18, ticketlessPreShare: 0.9 }], correlationNote: 'n', tables: { P: { winsorisedMean: t }, S1: { winsorisedMean: t }, S2: { share: t }, cost: { winsorisedMean: t }, Pevents: { winsorisedMean: t } },
    sourceDependence: { evaluated: true, wording: 'the result depends on the history source' }, mde: { computable: false, reason: 'r' }, pretrend: [], placeboSlopeDiffSd: null, placeboSlopeDiffCount: 0,
    placebo: { familyCount: 0, pairs: 0, distinctFamilies: 0, dPSd: null, dates: {}, note: 'draws are correlated' }, predictionCheck: [], predictionAgreeCount: 0, partitionComparison: [], partitionBeat95: '0 of 8', controlUse: [], treated: [], history: {}, caps: {}, stages: ['s'],
    straddlers: [], recoveryTotals: { pre: { empty: 0, bot: 0, no_ticket: 0, recoveredCounted: 0, replacedPrs: 0 }, post: { empty: 0, bot: 0, no_ticket: 0, recoveredCounted: 0, replacedPrs: 0 } },
    prediction2x2: { pass: { negative: [], zero: [], positive: [] }, fail: { negative: [], zero: [], positive: [] }, watchlist: [], noDf: [] },
  };
  const text = renderReport(r, { planSha: 'PLANSHA', planCommit: 'PC', predictionSha: 'PREDSHA', mdeSha: 'MDESHA' });
  for (const needle of ['PLANSHA', 'PREDSHA', 'MDESHA', 'CIRCULAR', 'depends on the history source', 'P (primary)', 'No inference is drawn', 'The stop rule is not triggered', '90.0%', 'ticketless', 'distinct families']) assert.ok(text.includes(needle), needle);
});

test('report obligations: MDE-not-computable sentence, straddlers per family and window, full 2x2 with watchlist apart, recovered drops per window', () => {
  const t = { rows: [], inference: { withheld: 'w' }, placebo: { n: 0, dSd: null, dMedian: null, rawShiftMedian: null }, treatedShiftMedian: null, regressionToTheMean: 'x' };
  const r = {
    cutoff: 'c', options: { seed: 1, minTickets: 8 }, treatedDropped: [], treatedRemaining: 4, preCause: [], correlationNote: 'n',
    tables: { P: { winsorisedMean: t }, S1: { winsorisedMean: t }, S2: { share: t }, cost: { winsorisedMean: t }, Pevents: { winsorisedMean: t } },
    sourceDependence: { evaluated: false }, mde: { computable: false, reason: 'r' }, pretrend: [], placeboSlopeDiffSd: null, placeboSlopeDiffCount: 0,
    placebo: { familyCount: 0, pairs: 0, distinctFamilies: 0, dPSd: null, dates: {}, note: 'draws are correlated' }, predictionCheck: [], predictionAgreeCount: 0,
    straddlers: [{ family: 'alpha', straddlers: 3, settleOnly: 1, straddlersByWindow: { pre: 2, settle: 1, post: 2 } }],
    recoveryTotals: { pre: { empty: 5, bot: 1, no_ticket: 2, recoveredCounted: 40, replacedPrs: 9, recoveredDropped: 8 }, post: { empty: 7, bot: 0, no_ticket: 4, recoveredCounted: 90, replacedPrs: 20, recoveredDropped: 11 } },
    prediction2x2: { pass: { negative: ['a', 'b'], zero: [], positive: ['c'] }, fail: { negative: [], zero: [], positive: ['d'] }, watchlist: [{ family: 'w1', d: -0.1 }], noDf: [{ family: 'n1', verdict: 'fail' }] },
    partitionComparison: [], partitionBeat95: '0 of 8', controlUse: [], treated: [], history: {}, caps: {}, stages: ['s'],
  };
  const text = renderReport(r, { planSha: 'P', planCommit: 'C', predictionSha: 'D', mdeSha: 'M' });
  const has = (needle) => assert.ok(text.includes(needle), needle);
  has('the placebo baseline is also unavailable. Regression to the mean rests on the matched controls only.');
  has('| alpha | 3 | 2 | 1 | 2 | 1 |');
  has('- pre: the empty-commit proxy dropped 5 recovered commits; bot drops 1; ticketless drops 2;');
  has('- post: the empty-commit proxy dropped 7 recovered commits; bot drops 0; ticketless drops 4;');
  has('| pass | 2: a, b | 0: - | 1: c |');
  has('| fail | 0: - | 0: - | 1: d |');
  has('Watchlist (replay could not score them), listed apart: w1 (d_f -0.1000).');
  has('No realised d_f (below the ticket floor): n1 (fail).');
});
