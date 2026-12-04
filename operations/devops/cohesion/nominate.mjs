// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133 (Cohesion P0-3): nominate. Applies the four nomination rules to signals.json and writes one Candidate per finding to
// <out-dir>/candidates/<id>.json plus <out-dir>/nominations.json (ranking, watchlist, dispositions of every eligible file).
//
//   node nominate.mjs [--max 25] [--signals <file>] [--out-dir <dir>] [--config <file>] [--louvain-module <file>] [--changed-since]
//
// Rules (thresholds in config/aitriad.json, read from the 120-day side only: this stage never touches `signals.heldOut`):
//   split      file of 800+ lines; two change clusters with ticket overlap under 0.2; call-graph communities agree (the two clusters sit in
//              different communities and the graph has a seam: modularity at or above the threshold)
//   merge      two files that change together in 60%+ of each other's tickets over 8+ tickets AND reference each other
//   bad_split  a directory of siblings with 40%+ sibling co-change over 20+ commits AND sibling references among them
//   ceiling    within 3% of the ceiling for 30+ days, or an exempt file grown 25%+ (a size-state finding of its own kind; it never makes a split)
// Size alone never nominates a split, merge or bad split. Each candidate carries a Louvain baseline partition.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { changeClusters, lowOverlapPairs } from './clusters.mjs';
import { assertValid, findingId } from './contracts.mjs';
import { loadGraphologyLouvain, runLouvain, toPartition } from './louvain.mjs';
import {
  DEFAULT_CONFIG_PATH, DEFAULT_OUT_DIR, actionableError, cmp, loadConfig, makeWarn, readJson, round, toJson,
} from './util.mjs';

const qualify = (paths, file, sym) => (paths.length > 1 ? `${file}#${sym}` : sym);

/**
 * The symbol graph of a candidate's files: nodes (qualified when more than one file), intra-file call edges with shared helpers removed,
 * cross-file reference edges, and co-change counts from the train side.
 */
function candidateGraph(signals, config, paths) {
  const t = config.thresholds.split;
  const nodes = []; const calls = []; const helpers = new Set(); const edgesOf = new Map();
  const add = (a, b, kind) => { if (a === b) return; const k = cmp(a, b) < 0 ? `${a}\0${b}` : `${b}\0${a}`; const e = edgesOf.get(k) ?? { calls: 0, shared: 0 }; e[kind]++; edgesOf.set(k, e); };
  for (const p of paths) {
    const info = signals.files[p];
    const names = (info.symbols ?? []).map((s) => s.name);
    for (const n of names) nodes.push(qualify(paths, p, n));
    const fanIn = new Map();
    for (const [a, b] of info.calls ?? []) fanIn.set(b, new Set([...(fanIn.get(b) ?? []), a]));
    const cutoff = Math.max(t.helperMinFanIn, Math.ceil(t.helperShare * (names.length - 1)));
    for (const [n, callers] of fanIn) if (callers.size >= cutoff) helpers.add(qualify(paths, p, n));
    for (const [a, b] of info.calls ?? []) calls.push([qualify(paths, p, a), qualify(paths, p, b)]);
  }
  const nodeSet = new Set(nodes);
  const callPairs = new Set();
  for (const [a, b] of calls) if (!helpers.has(a) && !helpers.has(b) && nodeSet.has(a) && nodeSet.has(b)) callPairs.add(cmp(a, b) < 0 ? `${a}\0${b}` : `${b}\0${a}`);
  if (paths.length > 1) {
    const inSet = new Set(paths);
    for (const [ff, fs_, tf, ts_] of signals.refs.symbols) {
      if (!inSet.has(ff) || !inSet.has(tf) || ff === tf) continue;
      const a = qualify(paths, ff, fs_); const b = qualify(paths, tf, ts_);
      if (nodeSet.has(a) && nodeSet.has(b)) callPairs.add(cmp(a, b) < 0 ? `${a}\0${b}` : `${b}\0${a}`);
    }
  }
  // co-change: tickets that edited both symbols (train side only)
  const byTicket = new Map();
  for (const p of paths) {
    for (const [sym, tickets] of Object.entries(signals.train.symbolTickets?.[p] ?? {})) {
      if (sym === '<top-level>') continue;
      const q = qualify(paths, p, sym);
      if (!nodeSet.has(q)) continue;
      for (const tk of tickets) { if (!byTicket.has(tk)) byTicket.set(tk, new Set()); byTicket.get(tk).add(q); }
    }
  }
  const sharedCount = new Map();
  for (const syms of byTicket.values()) {
    const list = [...syms].sort();
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const k = `${list[i]}\0${list[j]}`; sharedCount.set(k, (sharedCount.get(k) ?? 0) + 1); }
  }
  return { nodes: [...nodes].sort(), helpers, callPairs, sharedCount };
}

const pairEdges = (set, weight) => [...set].map((k) => { const [a, b] = k.split('\0'); return { a, b, weight }; });

/** Structural signal: Louvain on the call graph alone (helpers removed). */
function callStructure(graph, louvain, seed) {
  const nodes = graph.nodes.filter((n) => !graph.helpers.has(n));
  const edges = pairEdges(graph.callPairs, 1).sort((x, y) => cmp(x.a, y.a) || cmp(x.b, y.b));
  if (edges.length === 0) return { communities: {}, modularity: 0, count: 0 };
  const r = runLouvain(louvain, { nodes, edges, seed }, 'call graph');
  const connected = new Set(edges.flatMap((e) => [e.a, e.b]));
  const comms = {}; for (const n of connected) comms[n] = r.communities[n];
  return { communities: comms, modularity: r.modularity, count: new Set(Object.values(comms)).size };
}

/** Baseline partition: Louvain on one graph combining call edges and ticket co-change weights. */
function baselineOf(graph, louvain, cfg) {
  const edgeMap = new Map();
  const bump = (k, w) => edgeMap.set(k, (edgeMap.get(k) ?? 0) + w);
  for (const k of graph.callPairs) bump(k, cfg.callWeight);
  const maxShared = Math.max(1, ...graph.sharedCount.values());
  for (const [k, n] of graph.sharedCount) {
    const [a, b] = k.split('\0');
    if (graph.helpers.has(a) || graph.helpers.has(b)) continue;
    bump(k, (cfg.cochangeWeight * n) / maxShared);
  }
  const edges = [...edgeMap].map(([k, weight]) => { const [a, b] = k.split('\0'); return { a, b, weight: round(weight, 6) }; }).sort((x, y) => cmp(x.a, y.a) || cmp(x.b, y.b));
  const degree = new Map();
  for (const e of edges) { degree.set(e.a, (degree.get(e.a) ?? 0) + 1); degree.set(e.b, (degree.get(e.b) ?? 0) + 1); }
  if (edges.length === 0) return { partition: [{ symbols: [...graph.nodes] }], modularity: 0 };
  const r = runLouvain(louvain, { nodes: graph.nodes, edges, seed: cfg.seed, resolution: cfg.resolution }, 'baseline partition');
  return { partition: toPartition(graph.nodes, r.communities, degree), modularity: r.modularity };
}

const trainTickets = (signals, file) => signals.train.cochange.files.find((x) => x.file === file)?.tickets ?? 0;
const weightOf = (signals, paths) => paths.reduce((a, p) => a + trainTickets(signals, p) * signals.files[p].lines, 0);

function dominant(cluster, comms) {
  const votes = new Map();
  for (const s of cluster.symbols) if (comms[s] !== undefined) votes.set(comms[s], (votes.get(comms[s]) ?? 0) + 1);
  let best = null;
  for (const [c, n] of [...votes].sort((a, b) => a[0] - b[0])) if (best === null || n > best[1]) best = [c, n];
  return best ? best[0] : null;
}

/** The split rule for one file. Returns { outcome: 'nominate' | 'watchlist' | 'no_action', reason, ...evidence }. */
export function evaluateSplit(signals, config, file, louvain) {
  const t = config.thresholds.split; const info = signals.files[file];
  if (info.skipped) return { outcome: 'no_action', reason: `skipped: ${info.skipped}` };
  if (!info.symbols?.length) return { outcome: 'no_action', reason: 'no symbol table' };
  if (info.lang === 'ps' && (info.unresolvedCallShare ?? 0) > config.thresholds.powershell.maxUnresolvedCallShare) return { outcome: 'no_action', reason: `unresolved call share ${round(info.unresolvedCallShare, 2)} is above ${config.thresholds.powershell.maxUnresolvedCallShare}` };
  const graph = candidateGraph(signals, config, [file]);
  const struct = callStructure(graph, louvain, config.baselinePartition.seed);
  const seam = struct.modularity >= t.minModularity && struct.count >= 2;
  const symTickets = new Map(Object.entries(signals.train.symbolTickets?.[file] ?? {}).filter(([s]) => s !== '<top-level>').map(([s, tk]) => [s, new Set(tk)]));
  const clusters = changeClusters(symTickets, t);
  const pairs = lowOverlapPairs(clusters, t.maxClusterOverlap);
  const tk = trainTickets(signals, file);
  const evidence = { clusters, struct, graph, trainTickets: tk };
  if (seam && pairs.length === 0 && tk < config.thresholds.watchlist.minTrainTickets) return { outcome: 'watchlist', reason: `structural seam (modularity ${round(struct.modularity, 2)}) but only ${tk} train tickets (floor ${config.thresholds.watchlist.minTrainTickets})`, ...evidence };
  if (pairs.length === 0) return { outcome: 'no_action', reason: 'no history signal: no two change clusters with ticket overlap under the threshold', ...evidence };
  if (!seam) return { outcome: 'no_action', reason: `no structural signal: call-graph modularity ${round(struct.modularity, 2)} with ${struct.count} communities`, ...evidence };
  const agree = pairs.find((p) => { const a = dominant(clusters[p.i], struct.communities); const b = dominant(clusters[p.j], struct.communities); return a !== null && b !== null && a !== b; });
  if (!agree) return { outcome: 'no_action', reason: 'history and structure disagree: the low-overlap change clusters sit in the same call-graph community', ...evidence };
  return { outcome: 'nominate', reason: 'history and structure agree', pair: agree, ...evidence };
}

function candidateRecord(signals, config, { kind, paths, symbolsForId, body, louvain }) {
  const graph = body.graph ?? candidateGraph(signals, config, paths);
  const base = baselineOf(graph, louvain, config.baselinePartition);
  const files = [...paths].sort();
  const lines = files.reduce((a, p) => a + signals.files[p].lines, 0);
  const sig = {
    lines, editSetWeight: weightOf(signals, files), fanIn: files.reduce((a, p) => a + (signals.files[p].fanIn ?? 0), 0), trainTickets: files.reduce((a, p) => a + trainTickets(signals, p), 0),
    ...body.signals,
  };
  const c = {
    id: findingId({ kind, paths: files, symbols: symbolsForId }), kind, files, commit: signals.commit, signals: sig,
    baselinePartition: base.partition.map((p) => ({ symbols: p.symbols })),
  };
  return assertValid('candidate', JSON.parse(toJson(c)), `candidate ${kind} ${files.join(',')}`);
}

const clusterEvidence = (clusters) => clusters.slice(0, 6).map((c) => ({ symbols: c.symbols, tickets: c.tickets.length }));

/**
 * Applies the rules. Pure over (signals, config, louvain). Returns { candidates (all, ranked), watchlist, dispositions, subsumed }.
 */
export function applyRules(signals, config, louvain, warn) {
  const out = []; const watchlist = []; const dispositions = []; const subsumed = [];
  const t = config.thresholds;
  const isFile = (p) => signals.files[p] !== undefined;
  // The ticket floor applies to EVERY kind (t/1133 review B2): a candidate whose train-side history is thinner than the floor goes to the watchlist.
  // This is the 120-day (train) floor only; the held-out floor of 8 tickets is enforced by replay (lib/partition-replay `minTickets`), which
  // alone may read the held-out side.
  const floor = t.watchlist.minTrainTickets;
  const underFloor = (kind, files, tickets, lines) => {
    if (tickets >= floor) return false;
    watchlist.push({ file: files[0], files, kind, lines, trainTickets: tickets, reason: `${kind} candidate has only ${tickets} train tickets (floor ${floor}): no basis to judge it` });
    return true;
  };

  // split (every eligible file) and ceiling
  for (const file of Object.keys(signals.files).sort()) {
    const info = signals.files[file];
    if (info.lines < t.split.minLines && !signals.sizeState[file]) continue;
    if (info.lines >= t.split.minLines) {
      const r = evaluateSplit(signals, config, file, louvain);
      dispositions.push({ file, outcome: r.outcome, reason: r.reason });
      if (info.skipped) warn(`${file}: not evaluated (${r.reason})`);
      if (r.outcome === 'watchlist') watchlist.push({ file, lines: info.lines, modularity: round(r.struct.modularity, 4), trainTickets: r.trainTickets, reason: r.reason });
      if (r.outcome === 'nominate' && underFloor('split', [file], r.trainTickets, info.lines)) { dispositions[dispositions.length - 1] = { file, outcome: 'watchlist', reason: `split seam found but only ${r.trainTickets} train tickets` }; } else if (r.outcome === 'nominate') {
        const pair = r.pair;
        // The id hashes the file's own symbol names, which do not depend on the window; the change clusters are evidence, not identity.
        out.push(candidateRecord(signals, config, {
          kind: 'split', paths: [file], symbolsForId: info.symbols.map((s) => s.name), louvain,
          body: { graph: r.graph, signals: { changeClusters: clusterEvidence(r.clusters), clusterOverlap: round(pair.overlap, 4), modularity: round(r.struct.modularity, 4) } },
        }));
      }
    }
    const ss = signals.sizeState[file];
    if (ss && info.symbols?.length && (ss.nearDays >= config.ceilings.nearDays || (ss.exempt && ss.growth >= config.ceilings.exemptGrowth)) && !underFloor('ceiling', [file], trainTickets(signals, file), info.lines)) {
      out.push(candidateRecord(signals, config, { kind: 'ceiling', paths: [file], symbolsForId: [], louvain, body: { signals: { sizeState: ss } } }));
    }
  }

  // bad split: families
  const familyCandidates = [];
  for (const [dir, s] of Object.entries(signals.train.families).sort(([a], [b]) => cmp(a, b))) {
    const touched = Object.keys(s.fileTickets).filter((f) => isFile(f) && signals.files[f].lang !== 'ps');
    if (touched.length < 2 || s.commits < t.badSplit.minCommits || s.sibling / s.commits < t.badSplit.minSiblingCochange) continue;
    const members = new Set(touched);
    const linked = new Set();
    for (const [a, b] of signals.refs.files) if (members.has(a) && members.has(b)) { linked.add(a); linked.add(b); }
    const share = linked.size / touched.length;
    if (share < t.badSplit.minSiblingRefShare) continue;
    if (underFloor('bad_split', touched.slice().sort(), s.tickets, touched.reduce((a, p) => a + signals.files[p].lines, 0))) continue;
    const c = candidateRecord(signals, config, {
      kind: 'bad_split', paths: touched, symbolsForId: [], louvain,
      body: { signals: { family: { dir, commits: s.commits, siblingCochange: round(s.sibling / s.commits, 4), contained: round(s.contained / s.commits, 4), siblingRefShare: round(share, 4) } } },
    });
    familyCandidates.push(c); out.push(c);
  }

  // merge: pairs
  for (const x of signals.train.cochange.pairs) {
    if (x.shared < t.merge.minTickets || x.ratioA < t.merge.minRatio || x.ratioB < t.merge.minRatio) continue;
    if (!isFile(x.a) || !isFile(x.b)) continue;
    const [A, B] = [signals.files[x.a], signals.files[x.b]];
    if (A.lang === 'ps' || B.lang === 'ps' || A.skipped || B.skipped) continue;
    if (!signals.refs.files.some(([f, g]) => (f === x.a && g === x.b) || (f === x.b && g === x.a))) continue;
    const inFamily = familyCandidates.find((c) => c.files.includes(x.a) && c.files.includes(x.b));
    if (inFamily) { subsumed.push({ files: [x.a, x.b], by: inFamily.id }); continue; }
    if (underFloor('merge', [x.a, x.b], x.shared, A.lines + B.lines)) continue;
    out.push(candidateRecord(signals, config, {
      kind: 'merge', paths: [x.a, x.b], symbolsForId: [], louvain,
      body: { signals: { coChange: { shared: x.shared, ratioA: round(x.ratioA, 4), ratioB: round(x.ratioB, 4), aTickets: x.aTickets, bTickets: x.bTickets } } },
    }));
  }

  // One file, one slot (B4): a ceiling is evidence attached to the same file's split candidate, not a second candidate for it.
  const splitOf = new Map(out.filter((c) => c.kind === 'split').map((c) => [c.files[0], c]));
  const merged = out.filter((c) => {
    if (c.kind !== 'ceiling') return true;
    const sp = splitOf.get(c.files[0]);
    if (!sp) return true;
    sp.signals = { ...sp.signals, sizeState: c.signals.sizeState };
    return false;
  });
  // dedupe (a file can be named by one finding twice only if ids collide), rank by tickets x lines
  const byId = new Map(merged.map((c) => [c.id, c]));
  const ranked = [...byId.values()].sort((a, b) => b.signals.editSetWeight - a.signals.editSetWeight || cmp(a.id, b.id));
  return { candidates: ranked, watchlist: watchlist.sort((a, b) => cmp(a.file, b.file)), dispositions, subsumed: subsumed.sort((a, b) => cmp(a.files.join(), b.files.join())) };
}

/** Applies --changed-since and --max, validates, and returns the index written as nominations.json. */
export function nominate({ signals, config, louvain, max, warn = makeWarn() }) {
  if (signals.schema !== 'cohesion-signals/1') {
    throw actionableError({ goal: 'Read signals.json', problem: `unknown schema "${signals.schema}"`, location: 'signals.json', nextSteps: ['Run collect.mjs with this version of the tool'] });
  }
  const limit = max ?? config.ranking.max;
  const r = applyRules(signals, config, louvain, warn);
  let pool = r.candidates;
  if (signals.changedSince) { const ch = new Set(signals.changedSince.files); pool = pool.filter((c) => c.files.some((f) => ch.has(f))); }
  const top = pool.slice(0, limit);
  const overflow = pool.slice(limit).map((c) => ({ id: c.id, kind: c.kind, files: c.files, editSetWeight: c.signals.editSetWeight }));
  const index = {
    schema: 'cohesion-nominations/1', commit: signals.commit, configSha: signals.configSha, max: limit, changedSince: signals.changedSince?.ref ?? null,
    candidates: top.map((c, i) => ({ rank: i + 1, id: c.id, kind: c.kind, files: c.files, editSetWeight: c.signals.editSetWeight })),
    overflow, watchlist: r.watchlist, subsumed: r.subsumed, dispositions: r.dispositions,
    counts: { eligibleFiles: r.dispositions.length, byKind: Object.fromEntries(['split', 'merge', 'bad_split', 'ceiling'].map((k) => [k, pool.filter((c) => c.kind === k).length])) },
  };
  return { index, candidates: top };
}

export function writeNominations({ index, candidates }, outDir) {
  const dir = path.join(outDir, 'candidates');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (/^[0-9a-f]{12}\.json$/.test(f)) fs.rmSync(path.join(dir, f)); // prior output of this stage only
  for (const c of candidates) fs.writeFileSync(path.join(dir, `${c.id}.json`), toJson(c, true));
  fs.writeFileSync(path.join(outDir, 'nominations.json'), toJson(index, true));
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw actionableError({ goal: 'Parse arguments', problem: `unexpected argument ${a}`, location: 'nominate.mjs', nextSteps: ['Use --max, --signals, --out-dir, --config, --louvain-module'] });
    const val = argv[++i];
    if (val === undefined) throw actionableError({ goal: 'Parse arguments', problem: `${a} needs a value`, location: 'nominate.mjs', nextSteps: [`Pass a value after ${a}`] });
    o[a.slice(2)] = val;
  }
  return o;
}

export async function main(argv) {
  const args = parseArgs(argv);
  const outDir = path.resolve(args['out-dir'] ?? DEFAULT_OUT_DIR);
  const { config, configSha } = loadConfig(args.config ?? DEFAULT_CONFIG_PATH);
  const signals = readJson(path.resolve(args.signals ?? path.join(outDir, 'signals.json')), 'Read signals.json');
  const warn = makeWarn();
  if (signals.configSha !== configSha) warn(`signals.json was collected with config ${signals.configSha}, this run uses ${configSha}: run collect.mjs again to be sure the thresholds match`);
  const louvain = args['louvain-module'] ? (await import(pathToFileURL(path.resolve(args['louvain-module'])).href)).default : await loadGraphologyLouvain();
  const max = args.max === undefined ? undefined : Number(args.max);
  const res = nominate({ signals, config, louvain, max, warn });
  writeNominations(res, outDir);
  process.stdout.write(`nominated ${res.candidates.length} (${JSON.stringify(res.index.counts.byKind)}), watchlist ${res.index.watchlist.length}, in ${outDir}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((err) => { process.stderr.write(`${err.message}\n`); process.exit(1); });
}
