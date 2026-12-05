// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1138 (Cohesion P0-10): replay every nominated candidate's Louvain BASELINE partition on the held-out tickets and write one raw
// result file. Read-only, no model, no network, $0: a function of signals.json, the candidates and config/aitriad.json.
//
//   node replay-baselines.mjs --run-dir <dir with signals.json, nominations.json, candidates/> --out <file> [--config <file>]
//
// Per candidate: kind, files, train and held-out ticket counts, replay-eligible (a baseline partition AND at least minTickets held-out
// tickets, TL t/1138#2), and for an eligible one the replay record (verdict, median cut, interval, random-partition percentile).
// The summary counts eligible, pass, fail, watchlist. Candidates without a baseline partition (ceiling) are listed, never replayed.

import fs from 'node:fs';
import path from 'node:path';
import { candidateFacts } from './checks.mjs';
import { makeReplayer } from './tiers.mjs';
import { DEFAULT_CONFIG_PATH, loadConfig, makeWarn, readJson, toJson } from './util.mjs';

function arg(name) { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; }

const runDir = path.resolve(arg('run-dir') ?? '');
const outFile = arg('out');
if (!arg('run-dir') || !outFile) { process.stderr.write('usage: node replay-baselines.mjs --run-dir <dir> --out <file> [--config <file>]\n'); process.exit(2); }
const { config, configSha } = loadConfig(arg('config') ?? DEFAULT_CONFIG_PATH);
const signals = readJson(path.join(runDir, 'signals.json'));
const nominations = readJson(path.join(runDir, 'nominations.json'));
const warn = makeWarn();
const replayer = makeReplayer({ signals, config, factsOf: (candidate) => candidateFacts({ signals, candidate }), warn });

const rows = [];
for (const nom of nominations.candidates) {
  const candidate = readJson(path.join(runDir, 'candidates', `${nom.id}.json`));
  const hasPartition = Array.isArray(candidate.baselinePartition) && candidate.baselinePartition.length > 0;
  const row = { id: nom.id, rank: nom.rank, kind: nom.kind, files: candidate.files, hasBaselinePartition: hasPartition, trainTickets: candidate.signals?.trainTickets ?? null };
  if (!hasPartition) { row.replayEligible = false; row.reason = 'no baseline partition (size-state finding)'; rows.push(row); continue; }
  const { detail, ...record } = replayer.replayBaseline(candidate);
  row.replay = record;
  rows.push(row);
}

const minTickets = config.costModel.minTickets;
for (const r of rows) {
  if (!r.replay) continue;
  const held = r.replay.tickets ?? r.replay.heldOutTickets ?? r.replay.ticketCount ?? null;
  r.heldOutTickets = held;
  r.replayEligible = r.replay.verdict !== 'watchlist' && (held === null || held >= minTickets);
  if (r.replay.verdict === 'watchlist') r.reason = `fewer than ${minTickets} held-out tickets`;
}
const eligible = rows.filter((r) => r.replayEligible);
const summary = {
  commit: nominations.commit, configSha, nominated: rows.length, byKind: nominations.counts.byKind,
  watchlistFiles: (nominations.watchlist ?? []).length, replayEligible: eligible.length,
  pass: eligible.filter((r) => r.replay.verdict === 'pass').length, fail: eligible.filter((r) => r.replay.verdict === 'fail').length,
  minTickets,
};
fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
fs.writeFileSync(outFile, toJson({ summary, candidates: rows, warnings: [...(warn.sink ?? [])].sort() }, true));
process.stdout.write(`${JSON.stringify(summary)}\nwritten: ${outFile}\n`);
