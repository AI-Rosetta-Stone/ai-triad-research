// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1132 (Cohesion P0-2): score a symbol partition on held-out tickets against the unpartitioned baseline and against size-matched
// random partitions. General tool: no imports from AITriad code, only node built-ins (none are needed). See README.md for the cost model.
//
//   import { replayPartition } from './partition-replay.mjs';
//   const record = replayPartition({ candidateId, partitionSource, symbols, refs, partition, tickets, model, config });
//
// Pure and deterministic: the only randomness is a seeded PRNG, so two runs on the same input are byte-identical.

/**
 * The config keys, all REQUIRED: this tool carries no defaults for them (they are repo policy, supplied by the caller's config).
 * openChargeLines: fixed charge per file opened. minTickets: fewer held-out tickets than this means watchlist. minMedianCut: fraction a pass
 * needs in median modelled read cost. randomPartitions: size-matched random alternatives. randomPercentile: a pass must beat this percentile of
 * their cuts. bootstrapResamples: resamples over tickets for the interval. intervalLevel: its level. seed: PRNG seed.
 */
export const CONFIG_KEYS = Object.freeze(['openChargeLines', 'minTickets', 'minMedianCut', 'randomPartitions', 'randomPercentile', 'bootstrapResamples', 'intervalLevel', 'seed']);

export const VERDICTS = Object.freeze({ pass: 'pass', fail: 'fail', watchlist: 'watchlist' });

const LOCATION = 'operations/devops/cohesion/lib/partition-replay/partition-replay.mjs';

function actionableError({ goal, problem, location = LOCATION, nextSteps }) {
  const err = new Error(
    `  Goal:       ${goal}\n  Problem:    ${problem}\n  Location:   ${location}\n` +
      `  Next Steps: ${nextSteps.map((s, i) => `${i + 1}. ${s}`).join(' ')}`,
  );
  Object.assign(err, { name: 'ActionableError', goal, problem, location, nextSteps });
  return err;
}

const GOAL = 'Scoring a symbol partition on held-out tickets';

/** mulberry32: small seeded PRNG, returns a function giving floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Median of a number array (mean of the middle two for an even count). */
export function median(values) {
  if (values.length === 0) return NaN;
  const s = [...values].sort((x, y) => x - y);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Nearest-rank percentile (p in 0..100) of a number array. */
export function percentileNearestRank(values, p) {
  const s = [...values].sort((x, y) => x - y);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

const round4 = (x) => Math.round(x * 10000) / 10000;

function resolveConfig(config) {
  const cfg = { ...(config ?? {}) };
  const missing = CONFIG_KEYS.filter((k) => cfg[k] === undefined);
  if (missing.length) {
    throw actionableError({ goal: GOAL, problem: `config is missing ${missing.join(', ')}: partition-replay has no defaults`, nextSteps: ['Pass input.config with every key in CONFIG_KEYS'] });
  }
  const bad = (k, why) => {
    throw actionableError({
      goal: GOAL,
      problem: `config.${k} is ${JSON.stringify(cfg[k])}: ${why}`,
      nextSteps: [`Set config.${k} in the caller config to ${why}`],
    });
  };
  for (const k of ['openChargeLines']) if (!Number.isFinite(cfg[k]) || cfg[k] < 0) bad(k, 'a number >= 0');
  for (const k of ['minTickets', 'randomPartitions', 'bootstrapResamples'])
    if (!Number.isInteger(cfg[k]) || cfg[k] < 1) bad(k, 'an integer >= 1');
  if (!Number.isFinite(cfg.minMedianCut) || cfg.minMedianCut < 0 || cfg.minMedianCut >= 1) bad('minMedianCut', 'a fraction in [0, 1)');
  if (!Number.isFinite(cfg.randomPercentile) || cfg.randomPercentile <= 0 || cfg.randomPercentile >= 100) bad('randomPercentile', 'a number in (0, 100)');
  if (!Number.isFinite(cfg.intervalLevel) || cfg.intervalLevel <= 0 || cfg.intervalLevel >= 1) bad('intervalLevel', 'a fraction in (0, 1)');
  if (!Number.isInteger(cfg.seed)) bad('seed', 'an integer');
  return cfg;
}

/** Validate the symbol table; returns Map name -> lines. */
function indexSymbols(symbols) {
  if (!Array.isArray(symbols) || symbols.length === 0) {
    throw actionableError({ goal: GOAL, problem: 'symbols is empty or not an array', nextSteps: ['Pass the file\'s top-level symbols as [{ name, lines }]'] });
  }
  const lines = new Map();
  for (const s of symbols) {
    if (!s || typeof s.name !== 'string' || !Number.isFinite(s.lines) || s.lines < 0) {
      throw actionableError({ goal: GOAL, problem: `bad symbol entry ${JSON.stringify(s)}`, nextSteps: ['Each symbol needs a string name and a numeric lines >= 0'] });
    }
    if (lines.has(s.name)) {
      throw actionableError({ goal: GOAL, problem: `symbol "${s.name}" is listed twice`, nextSteps: ['List each top-level symbol once'] });
    }
    lines.set(s.name, s.lines);
  }
  return lines;
}

/** A partition places each symbol exactly once. Returns { partOf: Map name -> part index, partLines: number[] }. */
function indexPartition(label, parts, symbolLines) {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw actionableError({ goal: GOAL, problem: `${label} is empty or not an array`, nextSteps: ['Pass the partition as [{ symbols: [name, ...] }, ...]'] });
  }
  const partOf = new Map();
  const partLines = [];
  parts.forEach((part, i) => {
    let total = 0;
    for (const name of part?.symbols ?? []) {
      if (!symbolLines.has(name)) {
        throw actionableError({ goal: GOAL, problem: `${label} part ${i} names unknown symbol "${name}"`, nextSteps: ['Every cited symbol must exist in the symbol table (an invented symbol drops the proposal)'] });
      }
      if (partOf.has(name)) {
        throw actionableError({ goal: GOAL, problem: `${label} places "${name}" twice (parts ${partOf.get(name)} and ${i})`, nextSteps: ['A partition must place each top-level symbol exactly once'] });
      }
      partOf.set(name, i);
      total += symbolLines.get(name);
    }
    partLines.push(total);
  });
  const missing = [...symbolLines.keys()].filter((n) => !partOf.has(n));
  if (missing.length) {
    throw actionableError({ goal: GOAL, problem: `${label} leaves ${missing.length} symbol(s) unplaced: ${missing.slice(0, 5).join(', ')}`, nextSteps: ['A partition must place each top-level symbol exactly once'] });
  }
  return { partOf, partLines };
}

/**
 * Prepare held-out tickets: drop unknown symbols and empty tickets with a WARN each. Returns [{ id, symbols }].
 */
function prepareTickets(tickets, symbolLines, warn) {
  const out = [];
  for (const t of tickets ?? []) {
    const known = (t?.symbols ?? []).filter((n) => symbolLines.has(n));
    const unknown = (t?.symbols ?? []).filter((n) => !symbolLines.has(n));
    if (unknown.length) warn(`WARN partition-replay: ticket ${t?.id}: ignoring ${unknown.length} symbol(s) not in the symbol table: ${unknown.slice(0, 5).join(', ')}`);
    if (known.length === 0) {
      warn(`WARN partition-replay: ticket ${t?.id} skipped: it edits no symbol in the symbol table`);
      continue;
    }
    out.push({ id: t.id, symbols: [...new Set(known)] });
  }
  return out;
}

function prepareRefs(refs, symbolLines, warn) {
  const out = new Map();
  for (const [from, tos] of Object.entries(refs ?? {})) {
    if (!symbolLines.has(from)) {
      warn(`WARN partition-replay: refs entry "${from}" skipped: not in the symbol table`);
      continue;
    }
    const known = [];
    for (const to of tos) {
      if (symbolLines.has(to)) known.push(to);
      else warn(`WARN partition-replay: ref ${from} -> ${to} skipped: "${to}" is not in the symbol table`);
    }
    out.set(from, known);
  }
  return out;
}

/**
 * PURE. Modelled read cost of one ticket under one partition.
 * parts opened = parts holding an edited symbol, plus parts holding a symbol an edited symbol references directly (one hop).
 * cost = lines of those parts + barrel lines + paired-test lines + openCharge * (parts opened + barrel file + test files).
 * @returns {{cost: number, linesRead: number, filesOpened: number}}
 */
export function ticketCost(ticket, layout, refs, model, openChargeLines) {
  const touched = new Set();
  for (const sym of ticket.symbols) {
    touched.add(layout.partOf.get(sym));
    for (const r of refs.get(sym) ?? []) touched.add(layout.partOf.get(r));
  }
  let partLines = 0;
  for (const p of touched) partLines += layout.partLines[p];
  const linesRead = partLines + model.barrelLines + model.testLines;
  const filesOpened = touched.size + (model.barrelFiles ? 1 : 0) + model.testFiles;
  return { cost: linesRead + openChargeLines * filesOpened, linesRead, filesOpened };
}

function readModel(model, label, barrelLines) {
  const tests = model?.pairedTests ?? [];
  return {
    barrelLines,
    barrelFiles: barrelLines > 0 ? 1 : 0,
    testLines: tests.reduce((a, t) => a + (t.lines ?? 0), 0),
    testFiles: tests.length,
    label,
  };
}

function scoreAll(tickets, layout, refs, model, open) {
  return tickets.map((t) => ticketCost(t, layout, refs, model, open));
}

const LINE_TOLERANCE = 0.1;
const MAX_FILL_ATTEMPTS = 100; // reshuffles per random partition until every part is within tolerance; else the closest attempt

/**
 * Line-size-matched random partition: same number of parts as the proposal, and each part is filled from the shuffled (seeded
 * Fisher-Yates) symbols toward the proposal's line budget for that part: a symbol is added while the part stays within
 * budget * (1 + tolerance), and the part stops once it reaches the budget. The last part takes the remainder. Every part gets at
 * least one symbol. A shuffle whose parts miss the band is redrawn (up to MAX_FILL_ATTEMPTS), keeping the closest. With symbols too coarse to fit, a part can miss the +-10% band (best effort, never fails).
 */
export function randomLayout(names, budgets, symbolLines, rand) {
  let best = null;
  for (let attempt = 0; attempt < MAX_FILL_ATTEMPTS; attempt++) {
    const layout = fillOnce(names, budgets, symbolLines, rand);
    const miss = Math.max(...layout.partLines.map((pl, p) => Math.abs(pl - budgets[p]) / Math.max(1, budgets[p])));
    if (!best || miss < best.miss) best = { layout, miss };
    if (miss <= LINE_TOLERANCE) break;
  }
  return best.layout;
}

function fillOnce(names, budgets, symbolLines, rand) {
  const rest = [...names];
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  const partOf = new Map();
  const partLines = [];
  budgets.forEach((budget, p) => {
    const partsLeft = budgets.length - 1 - p;
    let total = 0;
    if (partsLeft === 0) {
      for (const n of rest.splice(0)) { partOf.set(n, p); total += symbolLines.get(n); }
    } else {
      while (rest.length > partsLeft && total < budget) {
        const k = total === 0 ? 0 : rest.findIndex((n) => total + symbolLines.get(n) <= budget * (1 + LINE_TOLERANCE));
        if (k < 0) break;
        const [n] = rest.splice(k, 1);
        partOf.set(n, p);
        total += symbolLines.get(n);
      }
    }
    partLines.push(total);
  });
  return { partOf, partLines };
}

function changeOf(afterCosts, beforeCosts, field = 'cost') {
  const before = median(beforeCosts.map((c) => c[field]));
  const after = median(afterCosts.map((c) => c[field]));
  return { before, after, change: before === 0 ? NaN : after / before - 1 };
}

function bootstrapInterval(afterCosts, beforeCosts, cfg) {
  const rand = mulberry32((cfg.seed ^ 0x9e3779b9) >>> 0);
  const n = afterCosts.length;
  const changes = [];
  for (let b = 0; b < cfg.bootstrapResamples; b++) {
    const a = [];
    const bf = [];
    for (let i = 0; i < n; i++) {
      const j = Math.floor(rand() * n);
      a.push(afterCosts[j].cost);
      bf.push(beforeCosts[j].cost);
    }
    const mb = median(bf);
    changes.push(mb === 0 ? 0 : median(a) / mb - 1);
  }
  const tail = (1 - cfg.intervalLevel) / 2;
  const sorted = changes.sort((x, y) => x - y);
  const lo = sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(tail * sorted.length) - 1))];
  const hi = sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((1 - tail) * sorted.length) - 1))];
  return [round4(lo), round4(hi)];
}

/**
 * Score a partition. See README.md for the model and the pass rule.
 * @param {object} input
 * @param {string} input.candidateId
 * @param {string} input.partitionSource  "judge" | "leiden" | "landed" | ... (echoed into the record)
 * @param {{name: string, lines: number}[]} input.symbols  the file's top-level symbols
 * @param {Object<string, string[]>} [input.refs]  symbol -> symbols it references directly
 * @param {{symbols: string[]}[]} input.partition  the partition under test
 * @param {{symbols: string[]}[]} [input.before]  the reference layout; default: everything in one part (the unpartitioned file)
 * @param {{symbols: string[]}[]} [input.baselinePartition]  a second partition (Leiden) the partition under test must beat
 * @param {{id: string, symbols: string[]}[]} input.tickets  held-out tickets: the symbols each edits
 * @param {{barrelLines?: number, baselineBarrelLines?: number, pairedTests?: {path?: string, lines: number}[]}} [input.model]
 * @param {'split'|'merge'} [input.mode]  default "split"; "merge" passes when it removes a file open without adding lines read
 * @param {object} [input.config]  required: every key in CONFIG_KEYS
 * @param {(msg: string) => void} [input.warn]  default: stderr
 * @returns {object} the Replay result record (spec "Contracts"), plus a "detail" object
 */
export function replayPartition(input) {
  const warn = input.warn ?? ((m) => process.stderr.write(`${m}\n`));
  const cfg = resolveConfig(input.config);
  const mode = input.mode ?? 'split';
  if (mode !== 'split' && mode !== 'merge') {
    throw actionableError({ goal: GOAL, problem: `mode is ${JSON.stringify(mode)}`, nextSteps: ['Use "split" or "merge"'] });
  }
  const symbolLines = indexSymbols(input.symbols);
  const names = input.symbols.map((s) => s.name);
  const layout = indexPartition('partition', input.partition, symbolLines);
  const beforeLayout = input.before
    ? indexPartition('before', input.before, symbolLines)
    : { partOf: new Map(names.map((n) => [n, 0])), partLines: [[...symbolLines.values()].reduce((a, b) => a + b, 0)] };
  const baseLayout = input.baselinePartition ? indexPartition('baselinePartition', input.baselinePartition, symbolLines) : null;
  const refs = prepareRefs(input.refs, symbolLines, warn);
  const tickets = prepareTickets(input.tickets, symbolLines, warn);

  const barrel = input.model?.barrelLines ?? 0;
  const afterModel = readModel(input.model, 'after', barrel);
  // The unsplit file has no barrel of its own: with `before` omitted the reference layout carries no barrel charge (default 0).
  // With an explicit `before` (a merge: the files exist today) it defaults to the same barrel as the partition.
  const beforeModel = readModel(input.model, 'before', input.model?.baselineBarrelLines ?? (input.before ? barrel : 0));
  const open = cfg.openChargeLines;

  const record = {
    candidateId: input.candidateId,
    partitionSource: input.partitionSource,
    heldOutTickets: tickets.length,
    readCostChange: null,
    interval90: null,
    randomPercentile: null,
    beatsBaseline: null,
    verdict: VERDICTS.watchlist,
  };

  if (tickets.length < cfg.minTickets) {
    warn(`WARN partition-replay: ${input.candidateId}: ${tickets.length} held-out ticket(s), minimum ${cfg.minTickets}: watchlist, not scored`);
    record.detail = { reason: `fewer than ${cfg.minTickets} held-out tickets` };
    return record;
  }

  const afterCosts = scoreAll(tickets, layout, refs, afterModel, open);
  const beforeCosts = scoreAll(tickets, beforeLayout, refs, beforeModel, open);
  const ours = changeOf(afterCosts, beforeCosts);
  if (Number.isNaN(ours.change)) {
    throw actionableError({ goal: GOAL, problem: 'the median baseline cost is 0, so a relative cut is undefined', nextSteps: ['Give the symbols non-zero lines, or set a non-zero openChargeLines'] });
  }
  record.readCostChange = round4(ours.change);
  record.interval90 = bootstrapInterval(afterCosts, beforeCosts, cfg);
  const detail = { medianCostBefore: ours.before, medianCostAfter: ours.after, minMedianCut: cfg.minMedianCut, seed: cfg.seed };
  record.detail = detail;

  // Line-size-matched random partitions: same number of parts, each filled toward the proposal's line budget for that part.
  // A merge is scored by the same rule, so `symbols` must cover the whole family (a one-part layout has no random alternative).
  if (layout.partLines.length === 1) {
    warn(`WARN partition-replay: ${input.candidateId}: the partition has one part, so every random partition is identical to it and cannot be beaten; pass the whole family's symbols`);
  }
  const rand = mulberry32(cfg.seed);
  const randomReductions = [];
  for (let i = 0; i < cfg.randomPartitions; i++) {
    const rl = randomLayout(names, layout.partLines, symbolLines, rand);
    randomReductions.push(-changeOf(scoreAll(tickets, rl, refs, afterModel, open), beforeCosts).change);
  }
  const reduction = -ours.change;
  const threshold = percentileNearestRank(randomReductions, cfg.randomPercentile);
  record.randomPercentile = Math.round((100 * randomReductions.filter((r) => r < reduction).length) / randomReductions.length);
  detail.randomThresholdCut = round4(threshold);
  detail.randomMedianCut = round4(median(randomReductions));

  if (baseLayout) {
    const baseChange = changeOf(scoreAll(tickets, baseLayout, refs, afterModel, open), beforeCosts).change;
    record.beatsBaseline = ours.change < baseChange;
    detail.baselinePartitionReadCostChange = round4(baseChange);
  }

  let mergeOk = true;
  if (mode === 'merge') {
    // spec: a merge must also remove a file open without adding lines read (medians over tickets)
    const lines = changeOf(afterCosts, beforeCosts, 'linesRead');
    const files = changeOf(afterCosts, beforeCosts, 'filesOpened');
    Object.assign(detail, { medianLinesReadBefore: lines.before, medianLinesReadAfter: lines.after, medianFilesOpenedBefore: files.before, medianFilesOpenedAfter: files.after });
    mergeOk = files.after < files.before && lines.after <= lines.before;
  }
  const passes = mergeOk && reduction >= cfg.minMedianCut && reduction > threshold && record.beatsBaseline !== false;
  record.verdict = passes ? VERDICTS.pass : VERDICTS.fail;
  return record;
}
