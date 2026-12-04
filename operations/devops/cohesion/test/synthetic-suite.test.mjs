// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133 (P0-4): the synthetic suite. THE RELEASE GATE for the tool: a generated fixture repo with the spec's five known-answer cases.
// Every case must be answered correctly, and two runs on one commit must produce byte-identical output.
// Needs taxonomy-editor/node_modules (the TypeScript parser measure.mjs loads); resolveToolsRoot finds the main checkout from a worktree.
// Run: node --test operations/devops/cohesion/test/synthetic-suite.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collect, writeSignals } from '../collect.mjs';
import { nominate, writeNominations } from '../nominate.mjs';
import { git } from '../lib/git-cochange/index.mjs';
import { loadConfig, makeWarn, resolveToolsRoot } from '../util.mjs';
import { readCandidate } from '../contracts.mjs';
import { buildBaseline } from '../baseline.mjs';
import { buildSyntheticRepo, NAMES } from './helpers/fixture.mjs';
import tinyLouvain from './helpers/tiny-louvain.mjs';

let root; let repo; let toolsRoot; let signals; let result; let config; let configSha;
const runDirs = [];

async function runPipeline(outDir, mutate) {
  const warn = makeWarn([], true);
  const s = await collect({ repo, config, configSha, toolsRoot, warn });
  writeSignals(s, outDir);
  const res = nominate({ signals: mutate ? mutate(structuredClone(s)) : s, config, louvain: tinyLouvain, warn });
  writeNominations(res, outDir);
  return { signals: s, ...res };
}
const readAll = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } };
  walk(dir);
  return out;
};

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cohesion-synth-'));
  repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  ({ config, configSha } = loadConfig());
  toolsRoot = resolveToolsRoot(process.cwd(), git);
  buildSyntheticRepo(repo);
  const out = path.join(root, 'run1'); runDirs.push(out);
  const r = await runPipeline(out);
  signals = r.signals; result = r;
});
after(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

const candidate = (kind, file) => result.candidates.find((c) => c.kind === kind && c.files.includes(file));
const touches = (dir) => result.candidates.filter((c) => c.files.some((f) => f.startsWith(`src/${dir}/`)));

test('case 1: two unrelated modules concatenated are nominated as a split, and the baseline partition cuts at the join', () => {
  const c = candidate('split', 'src/concat/module.ts');
  assert.ok(c, 'split candidate for src/concat/module.ts');
  assert.deepEqual(c.baselinePartition.map((p) => p.symbols), [[...NAMES.concat.slice(0, 4)].sort(), [...NAMES.concat.slice(4)].sort()]);
  assert.equal(c.signals.clusterOverlap, 0);
  assert.equal(c.signals.changeClusters.length, 2);
  assert.ok(c.signals.modularity >= 0.3);
  assert.equal(c.signals.lines >= 800, true);
  assert.equal(readCandidate(path.join(runDirs[0], 'candidates', `${c.id}.json`)).id, c.id);
});

test('case 2: one cohesive module spread over always-changing siblings is flagged as a bad split (its pair merges are subsumed)', () => {
  const c = candidate('bad_split', 'src/family/a.ts');
  assert.ok(c, 'bad_split candidate for src/family');
  assert.deepEqual(c.files, ['src/family/a.ts', 'src/family/b.ts', 'src/family/c.ts', 'src/family/d.ts']);
  assert.ok(c.signals.family.siblingCochange >= 0.4 && c.signals.family.commits >= 20);
  assert.equal(c.signals.family.siblingRefShare, 1);
  assert.equal(result.candidates.filter((x) => x.kind === 'merge').length, 0);
  assert.ok(result.index.subsumed.length > 0 && result.index.subsumed.every((s) => s.by === c.id));
  // multi-file candidates qualify symbols by path, and the partition places every symbol exactly once
  const placed = c.baselinePartition.flatMap((p) => p.symbols);
  assert.equal(new Set(placed).size, placed.length);
  assert.equal(placed.length, 8);
  assert.ok(placed.every((s) => s.startsWith('src/family/')));
});

test('case 3: strong structure, no separation in change history: not nominated', () => {
  assert.equal(touches('clusters').length, 0);
  const d = result.index.dispositions.find((x) => x.file === 'src/clusters/module.ts');
  assert.equal(d.outcome, 'no_action');
  assert.match(d.reason, /no history signal/);
  assert.equal(result.index.watchlist.some((w) => w.file === 'src/clusters/module.ts'), false);
});

test('case 4: separated change history, no structural seam: not nominated', () => {
  assert.equal(touches('history').length, 0);
  const d = result.index.dispositions.find((x) => x.file === 'src/history/module.ts');
  assert.equal(d.outcome, 'no_action');
  assert.match(d.reason, /no structural signal/);
});

test('case 5: one cohesive file: no_action', () => {
  assert.equal(touches('cohesive').length, 0);
  const d = result.index.dispositions.find((x) => x.file === 'src/cohesive/module.ts');
  assert.equal(d.outcome, 'no_action');
});

test('the suite nominates exactly the two known findings, ranked by tickets x lines', () => {
  assert.deepEqual(result.candidates.map((c) => c.kind).sort(), ['bad_split', 'split']);
  assert.equal(result.index.candidates.length, 2);
  const w = result.candidates.map((c) => c.signals.editSetWeight);
  assert.deepEqual(w, [...w].sort((a, b) => b - a));
  assert.equal(result.index.candidates[0].rank, 1);
});

test('collect: window, exclusions and the edit set are what the scripted history says', () => {
  assert.equal(signals.until, '2026-12-02T08:00:00.000Z');
  assert.equal(signals.until, signals.windows.end);
  assert.equal(signals.windows.split, '2026-10-03T08:00:00.000Z');
  assert.equal(signals.windows.trainDays, 120);
  assert.equal(signals.train.tickets.some((t) => /^t\/1(?:0|1)\d$/.test(t.ticket)), true);
  assert.equal(signals.heldOut.tickets.every((t) => !signals.train.tickets.some((u) => u.ticket === t.ticket)), true);
  const t100 = signals.train.tickets.find((t) => t.ticket === 't/100');
  assert.deepEqual(t100.files, ['src/concat/module.ts']);
  assert.equal(t100.editLines, signals.files['src/concat/module.ts'].lines);
  assert.deepEqual(signals.files['src/concat/module.ts'].tests, ['src/concat/module.test.ts']);
  assert.equal(t100.testFiles.length, 0);
});

test('collect: a file that does not parse is WARNed and skipped, never silent', () => {
  assert.equal(signals.files['src/broken/bad.ts'].skipped, 'unparsable');
  assert.ok(signals.warnings.some((w) => /^skipped src\/broken\/bad\.ts: unparsable/.test(w)), signals.warnings.join('\n'));
});

test('collect: imports resolve through the barrel to the defining file', () => {
  const edge = (a, b) => signals.refs.files.find(([f, g]) => f === a && g === b);
  assert.ok(edge('src/family/a.ts', 'src/family/b.ts'), 'a imports bOne from ./index, which re-exports ./b');
  assert.equal(signals.refs.files.some(([, g]) => g === 'src/family/index.ts'), false, 'no edge lands on the barrel itself');
  assert.ok(signals.refs.symbols.some((e) => e.join() === 'src/family/a.ts,aOne,src/family/b.ts,bOne'));
  assert.equal(signals.files['src/family/b.ts'].fanIn, 1);
});

test('nominate never reads the held-out side: removing it changes nothing', async () => {
  const stripped = nominate({ signals: (() => { const s = structuredClone(signals); delete s.heldOut; return s; })(), config, louvain: tinyLouvain, warn: makeWarn([], true) });
  assert.equal(JSON.stringify(stripped.index), JSON.stringify(result.index));
  assert.equal(JSON.stringify(stripped.candidates), JSON.stringify(result.candidates));
});

test('reproducibility: a second run on the same commit is byte-identical (signals, index, every candidate)', async () => {
  const second = path.join(root, 'run2'); runDirs.push(second);
  await runPipeline(second);
  const a = readAll(runDirs[0]); const b = readAll(second);
  assert.deepEqual(Object.keys(a), Object.keys(b));
  assert.ok(Object.keys(a).includes('signals.json') && Object.keys(a).length >= 4);
  for (const k of Object.keys(a)) assert.equal(a[k], b[k], `${k} differs between runs`);
});

test('the finding id is independent of line numbers: padding a file above its functions keeps it', async () => {
  const c = candidate('split', 'src/concat/module.ts');
  const shifted = structuredClone(signals);
  for (const s of shifted.files['src/concat/module.ts'].symbols) { s.startLine += 7; s.endLine += 7; }
  const again = nominate({ signals: shifted, config, louvain: tinyLouvain, warn: makeWarn([], true) });
  assert.ok(again.candidates.some((x) => x.id === c.id));
});

test('baseline.json content: family co-change and modelled read cost, deterministic', () => {
  const b = buildBaseline({ signals, nominations: result.index, config, louvainImpl: 'test' });
  const again = buildBaseline({ signals, nominations: result.index, config, louvainImpl: 'test' });
  assert.equal(JSON.stringify(b), JSON.stringify(again));
  const fam = b.families.find((f) => f.dir === 'src/family');
  assert.equal(fam.files, 5);
  assert.equal(fam.train.commits, 24);
  assert.equal(fam.train.siblingCochange, 1);
  assert.ok(fam.train.medianTicketCost > 0 && fam.heldOut.medianTicketCost > 0);
  assert.equal(b.eligibility.nonTestOver800, 4);
  assert.equal(b.nominations.byKind.split, 1);
  assert.equal(b.commit, signals.commit);
});
