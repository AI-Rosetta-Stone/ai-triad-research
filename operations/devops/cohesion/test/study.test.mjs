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
  const pred = path.join(dir, 'study', 'prediction.json'); fs.mkdirSync(path.dirname(pred), { recursive: true }); fs.writeFileSync(pred, '{"families":[]}\n');
  const prereg = path.join(dir, 'study-preregistration.json');
  const planSha = (f) => gitBlobSha(fs.readFileSync(f));
  const write = (over = {}) => fs.writeFileSync(prereg, JSON.stringify({ predictionSha256: sha256Bytes(fs.readFileSync(pred)), planBlobSha: planSha(plan), ...over }));
  return { dir, plan, pred, prereg, planSha, write };
}
const verify = (s) => verifyPreregistration({ preregFile: s.prereg, predictionFile: s.pred, planFile: s.plan, planBlobSha: s.planSha });
const refusal = (re) => (e) => e.name === 'ActionableError' && re.test(e.message);

test('the git blob sha of known bytes matches git hash-object', () => {
  assert.equal(gitBlobSha('hello\n'), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('outcomes gate: refuses when the preregistration file is missing', () => {
  const s = scratch();
  assert.throws(() => verify(s), refusal(/preregistration file .* does not exist/));
});

test('outcomes gate: refuses when prediction.json is missing, when its hash mismatches, and when the plan blob sha mismatches', () => {
  const s = scratch(); s.write();
  assert.doesNotThrow(() => verify(s));
  fs.writeFileSync(s.pred, '{"families":[1]}\n');
  assert.throws(() => verify(s), refusal(/SHA-256 .* recorded/));
  s.write(); fs.writeFileSync(s.plan, 'the plan, edited\n');
  assert.throws(() => verify(s), refusal(/plan file blob sha/));
  fs.rmSync(s.pred);
  assert.throws(() => verify(s), refusal(/prediction\.json is missing/));
  fs.writeFileSync(s.prereg, '{not json');
  assert.throws(() => verify(s), refusal(/not valid JSON/));
  fs.writeFileSync(s.prereg, '{}');
  assert.throws(() => verify(s), refusal(/lacks predictionSha256/));
});

test('study.mjs outcomes exits 1 with the refusal before touching git when the preregistration is missing or mismatched', () => {
  const s = scratch();
  const run = () => spawnSync(process.execPath, [STUDY, 'outcomes', '--study-dir', path.join(s.dir, 'study'), '--prereg-file', s.prereg], { encoding: 'utf8' });
  let r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /preregistration file .* does not exist/);
  s.write({ predictionSha256: 'deadbeef' });
  r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /SHA-256/);
  assert.equal(fs.existsSync(path.join(s.dir, 'study', 'outcomes.json')), false, 'no outcome file was written');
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
    cutoff: 'c', options: { seed: 1, minTickets: 8 }, treatedDropped: [], treatedRemaining: 1, correlationNote: 'n', tables: { P: { winsorisedMean: t }, S1: { winsorisedMean: t }, S2: { share: t }, cost: { winsorisedMean: t }, Pevents: { winsorisedMean: t } },
    sourceDependence: { evaluated: true, wording: 'the result depends on the history source' }, mde: { computable: false, reason: 'r' }, pretrend: [], placeboSlopeDiffSd: null, placeboSlopeDiffCount: 0,
    placebo: { familyCount: 0, dPSd: null, dates: {} }, predictionCheck: [], predictionAgreeCount: 0, partitionComparison: [], partitionBeat95: '0 of 8', controlUse: [], treated: [], history: {}, caps: {}, stages: ['s'],
  };
  const text = renderReport(r, { planSha: 'PLANSHA', planCommit: 'PC', predictionSha: 'PREDSHA' });
  for (const needle of ['PLANSHA', 'PREDSHA', 'CIRCULAR', 'depends on the history source', 'P (primary)']) assert.ok(text.includes(needle), needle);
});
