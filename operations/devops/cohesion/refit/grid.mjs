// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1138 refit grid, exactly as declared in 20261205-refit-note.md (objective amended by the TL, p/9#1401), BEFORE it is run.
//
//   node refit/grid.mjs --signals <signals.json> --out <grid.json>
//
// For each cell of minTrainTickets x minModularity, runs nominate() on the TRAIN-side signals (nominate never reads signals.heldOut) and counts
// the nominated partition candidates (split, bad_split, merge) whose signals.trainTickets is at least MIN_TRAIN_TICKETS_PROXY (16 = the replay's
// 8 held-out floor x 120/60). No replay is run and no held-out datum is read. The winner is the cell with the most such candidates; ties go to the
// higher minTrainTickets, then the higher minModularity (TL's "stricter thresholds").

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { nominate } from '../nominate.mjs';
import { loadGraphologyLouvain } from '../louvain.mjs';
import { DEFAULT_CONFIG_PATH, loadConfig, makeWarn, readJson, toJson } from '../util.mjs';

export const MIN_TRAIN_TICKETS_GRID = Object.freeze([3, 4, 5, 6, 7, 8]);
export const MIN_MODULARITY_GRID = Object.freeze([0.1, 0.15, 0.2, 0.25, 0.3]);
export const MIN_TRAIN_TICKETS_PROXY = 16;
export const PARTITION_KINDS = Object.freeze(['split', 'bad_split', 'merge']);

/** The objective for one nominate() result: partition candidates with at least `proxy` train tickets. Pure. */
export function objectiveCount(candidates, proxy = MIN_TRAIN_TICKETS_PROXY) {
  return candidates.filter((c) => PARTITION_KINDS.includes(c.kind) && (c.signals?.trainTickets ?? 0) >= proxy).length;
}

/** The winning cell: highest count, then higher minTrainTickets, then higher minModularity. Pure. */
export function pickWinner(cells) {
  return [...cells].sort((a, b) => b.objective - a.objective || b.minTrainTickets - a.minTrainTickets || b.minModularity - a.minModularity)[0];
}

export function withThresholds(config, minTrainTickets, minModularity) {
  const c = JSON.parse(JSON.stringify(config));
  c.thresholds.watchlist.minTrainTickets = minTrainTickets;
  c.thresholds.split.minModularity = minModularity;
  return c;
}

export async function runGrid({ signals, config, louvain }) {
  const cells = [];
  for (const minTrainTickets of MIN_TRAIN_TICKETS_GRID) {
    for (const minModularity of MIN_MODULARITY_GRID) {
      const { candidates } = nominate({ signals, config: withThresholds(config, minTrainTickets, minModularity), louvain, max: Number.MAX_SAFE_INTEGER, warn: makeWarn() });
      const byKind = Object.fromEntries(['split', 'bad_split', 'merge', 'ceiling'].map((k) => [k, candidates.filter((c) => c.kind === k).length]));
      cells.push({ minTrainTickets, minModularity, nominated: candidates.length, byKind, partitionCandidates: PARTITION_KINDS.reduce((a, k) => a + byKind[k], 0), objective: objectiveCount(candidates) });
    }
  }
  return { cells, winner: pickWinner(cells) };
}

function arg(name) { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; }

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const signalsFile = arg('signals'); const out = arg('out');
  if (!signalsFile || !out) { process.stderr.write('usage: node refit/grid.mjs --signals <signals.json> --out <grid.json>\n'); process.exit(2); }
  const { config, configSha } = loadConfig(arg('config') ?? DEFAULT_CONFIG_PATH);
  const signals = readJson(path.resolve(signalsFile));
  const louvain = await loadGraphologyLouvain();
  const res = await runGrid({ signals, config, louvain });
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, toJson({ baseConfigSha: configSha, signalsCommit: signals.commit, proxy: MIN_TRAIN_TICKETS_PROXY, ...res }, true));
  process.stdout.write(`${JSON.stringify(res.winner)}\nwritten: ${out}\n`);
}
