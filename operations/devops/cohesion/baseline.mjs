// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133: baseline.json generator. The ONE committed output of the tool: per-family modelled read cost and co-change, the eligible file
// count and the nomination counts for one commit, so the trend lives in git history. Deterministic (no clock, sorted).
//
//   node baseline.mjs [--out-dir <dir>] [--signals <file>] [--nominations <file>] [--config <file>] [--out operations/devops/cohesion/baseline.json]
//
// Family = a directory with 2+ source files. Read cost per ticket is the partition-replay cost model with each FILE as one part (the
// layout that exists today): the files the ticket edited, the files they import directly in the family (one hop), the family barrel, the
// edited files' paired tests, and the open charge per file. `medianTicketCost` is the median of that over the window's tickets.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ticketCost } from './lib/partition-replay/partition-replay.mjs';
import { DEFAULT_CONFIG_PATH, DEFAULT_OUT_DIR, TOOL_DIR, loadConfig, median, readJson, round, toJson } from './util.mjs';

const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

function familyRow(signals, config, dir, sideName) {
  const side = signals[sideName]; const s = side.families[dir];
  const d = signals.dirs[dir];
  const members = new Set(d.files);
  const lines = new Map(d.files.map((f) => [f, signals.files[f].lines]));
  const layout = { partOf: new Map(d.files.map((f, i) => [f, i])), partLines: d.files.map((f) => lines.get(f)) };
  const refs = new Map();
  for (const [a, b] of signals.refs.files) if (members.has(a) && members.has(b)) refs.set(a, [...(refs.get(a) ?? []), b]);
  const costs = [];
  for (const t of side.tickets) {
    const edited = t.files.filter((f) => members.has(f));
    if (!edited.length) continue;
    const tests = [...new Set(edited.flatMap((f) => signals.files[f].tests ?? []))];
    const model = { barrelLines: d.barrelLines, barrelFiles: d.barrel ? 1 : 0, testLines: tests.reduce((a, p) => a + signals.tests[p], 0), testFiles: tests.length };
    costs.push(ticketCost({ symbols: edited }, layout, refs, model, config.costModel.openChargeLines).cost);
  }
  return { commits: s.commits, tickets: s.tickets, siblingCochange: round(s.sibling / s.commits, 4), contained: round(s.contained / s.commits, 4), medianTicketCost: costs.length ? round(median(costs), 1) : null, costedTickets: costs.length };
}

export function buildBaseline({ signals, nominations, config, louvainImpl }) {
  const min = config.baselineJson.minFamilyCommits;
  const families = [];
  for (const dir of Object.keys(signals.dirs).sort()) {
    const tr = signals.train.families[dir]; const ho = signals.heldOut.families[dir];
    if ((tr?.commits ?? 0) + (ho?.commits ?? 0) < min) continue;
    const row = { dir, files: signals.dirs[dir].files.length, lines: signals.dirs[dir].lines, barrel: signals.dirs[dir].barrel };
    if (tr) row.train = familyRow(signals, config, dir, 'train');
    if (ho) row.heldOut = familyRow(signals, config, dir, 'heldOut');
    families.push(row);
  }
  const src = Object.values(signals.files);
  const over = (n) => src.filter((f) => f.lines >= n).length;
  return {
    schema: 'cohesion-baseline/1', commit: signals.commit, until: signals.until, configSha: signals.configSha, windows: signals.windows,
    louvain: louvainImpl,
    eligibility: { sourceFiles: src.length, nonTestOver800: over(800), nonTestOver1000: over(1000), nonTestOver1450: over(1450), skippedUnparsable: signals.counts.skipped },
    history: { train: { commits: signals.train.commits, kept: signals.train.kept, excluded: signals.train.excluded }, heldOut: { commits: signals.heldOut.commits, kept: signals.heldOut.kept, excluded: signals.heldOut.excluded } },
    nominations: {
      byKind: nominations.counts.byKind, watchlist: nominations.watchlist.length, noAction: nominations.dispositions.filter((x) => x.outcome === 'no_action').length,
      top: nominations.candidates.map((c) => ({ rank: c.rank, id: c.id, kind: c.kind, files: c.files, editSetWeight: c.editSetWeight })),
    },
    families,
  };
}

export async function main(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) o[argv[i].slice(2)] = argv[i + 1];
  const outDir = path.resolve(o['out-dir'] ?? DEFAULT_OUT_DIR);
  const { config } = loadConfig(o.config ?? DEFAULT_CONFIG_PATH);
  const signals = readJson(path.resolve(o.signals ?? path.join(outDir, 'signals.json')), 'Read signals.json');
  const nominations = readJson(path.resolve(o.nominations ?? path.join(outDir, 'nominations.json')), 'Read nominations.json');
  const b = buildBaseline({ signals, nominations, config, louvainImpl: o.louvain ?? 'graphology-communities-louvain' });
  const file = path.resolve(o.out ?? path.join(TOOL_DIR, 'baseline.json'));
  fs.writeFileSync(file, toJson(b, true));
  process.stdout.write(`baseline: ${file} (${b.families.length} families, ${b.eligibility.nonTestOver800} files at 800+ lines)\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((err) => { process.stderr.write(`${err.message}\n`); process.exit(1); });
}
