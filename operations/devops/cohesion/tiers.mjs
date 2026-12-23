// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1142 (Cohesion P1-1): the tier runner. Runs every Phase 0 candidate at each usage in order local, small, mid, top, plus one variance
// re-run at mid; replays each Proposal against the candidate's Louvain baseline partition; picks the cheapest tier that beats Louvain.
//
// "Beats Louvain" is computed like this (spec, Model tiering and Validation; plan section 4 exit):
//   - a candidate is SCORABLE when the baseline partition itself is scorable on replay (at least minTickets held-out tickets);
//     the same candidates are scorable for every tier, so the denominators match;
//   - at a tier a scorable candidate is a WIN when its Proposal passed the checks and replay says beatsBaseline is true (the judge's
//     partition costs strictly less to read than Louvain's); a dropped proposal, a no_action or a failed replay is a non-win;
//   - the tier's win rate has a 90% Wilson score interval; a tier QUALIFIES when the interval's lower bound is above 0.5;
//   - the cheapest qualifying tier in the order local, small, mid, top is chosen.
// The selection functions are pure over results; the runner takes injected judge and replay functions (stubs in the tests).

import { replayPartition } from './lib/partition-replay/partition-replay.mjs';
import { isBudgetStop } from './budget.mjs';
import { CONTEXT_REFUSED_CODE } from './context.mjs';
import { makeWarn } from './util.mjs';

export const TIER_ORDER = Object.freeze(['local', 'small', 'mid', 'top']);
export const VARIANCE_TIER = 'mid';
export const DEFAULT_TIER_USAGES = Object.freeze(Object.fromEntries(TIER_ORDER.map((t) => [t, `cohesion-judge-${t}`])));
export const Z90 = 1.6448536269514722;

/** Wilson score interval for `wins` of `n`. Returns { rate, lower, upper } (nulls when n is 0). */
export function wilson(wins, n, z = Z90) {
  if (n <= 0) return { rate: null, lower: null, upper: null };
  const p = wins / n; const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { rate: p, lower: Math.max(0, centre - half), upper: Math.min(1, centre + half) };
}

/**
 * The run list the runner executes: [{ label, tier, usageName }], in order. The variance re-run repeats the mid usage as label `mid-rerun`.
 */
export function planRuns(usages = DEFAULT_TIER_USAGES) {
  const plan = TIER_ORDER.map((t) => ({ label: t, tier: t, usageName: usages[t] }));
  plan.push({ label: `${VARIANCE_TIER}-rerun`, tier: VARIANCE_TIER, usageName: usages[VARIANCE_TIER] });
  return plan;
}

/**
 * results: [{ label, candidateId, status, replay, costUsd }]; scorable: Set of candidate ids the baseline made scorable.
 * Returns { label, n, wins, passes, dropped, noAction, failedReplay, winRate, lower90, upper90, costUsd, qualifies }.
 */
export function tierStats(label, results, scorable) {
  const mine = results.filter((r) => r.label === label);
  const scored = mine.filter((r) => scorable.has(r.candidateId));
  const wins = scored.filter((r) => r.replay?.beatsBaseline === true).length;
  const { rate, lower, upper } = wilson(wins, scored.length);
  return {
    label, n: scored.length, wins, passes: scored.filter((r) => r.replay?.verdict === 'pass').length,
    dropped: scored.filter((r) => r.status === 'dropped').length, noAction: scored.filter((r) => r.status === 'no_action').length,
    failedReplay: scored.filter((r) => r.status === 'proposal' && r.replay?.beatsBaseline !== true).length,
    winRate: rate, lower90: lower, upper90: upper, costUsd: Math.round(mine.reduce((a, r) => a + (r.costUsd ?? 0), 0) * 1e9) / 1e9,
    qualifies: lower !== null && lower > 0.5,
  };
}

/** The cheapest (earliest in TIER_ORDER) qualifying tier among the primary runs; null when none qualifies (Phase 2 then ships baseline partitions with small-model part naming). */
export function selectTier(statsByLabel) {
  for (const t of TIER_ORDER) if (statsByLabel[t]?.qualifies) return t;
  return null;
}

/** Variance diagnostic: mid versus its re-run over the same scorable candidates. */
export function varianceReport(results, scorable, label = VARIANCE_TIER) {
  const a = new Map(results.filter((r) => r.label === label && scorable.has(r.candidateId)).map((r) => [r.candidateId, r]));
  const b = new Map(results.filter((r) => r.label === `${label}-rerun` && scorable.has(r.candidateId)).map((r) => [r.candidateId, r]));
  const both = [...a.keys()].filter((id) => b.has(id));
  if (!both.length) return { candidates: 0, sameStatus: null, sameOutcome: null, winRateDelta: null };
  const win = (r) => r.replay?.beatsBaseline === true;
  const rate = (m) => both.filter((id) => win(m.get(id))).length / both.length;
  return {
    candidates: both.length,
    sameStatus: both.filter((id) => a.get(id).status === b.get(id).status).length / both.length,
    sameOutcome: both.filter((id) => win(a.get(id)) === win(b.get(id))).length / both.length,
    winRateDelta: Math.round((rate(b) - rate(a)) * 1e4) / 1e4,
  };
}

/** Pure summary over finished results. */
export function summarize(results, scorable, labels) {
  const stats = Object.fromEntries(labels.map((l) => [l, tierStats(l, results, scorable)]));
  return { stats, selected: selectTier(stats), variance: varianceReport(results, scorable) };
}

// ---- replay inputs ---------------------------------------------------------------------------------------------------------------

const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** Replay input for one candidate from signals.json (held-out side only) and a partition. */
export function buildReplayInput({ signals, candidate, facts, partition, partitionSource, mode, config, warn }) {
  const qual = (file, name) => (candidate.files.length > 1 ? `${file}#${name}` : name);
  const refs = {};
  for (const [a, b] of facts.calls) (refs[a] ??= []).push(b);
  const byTicket = new Map();
  for (const f of candidate.files) {
    for (const [sym, tickets] of Object.entries(signals.heldOut?.symbolTickets?.[f] ?? {})) {
      if (sym === '<top-level>') continue;
      for (const t of tickets) { if (!byTicket.has(t)) byTicket.set(t, new Set()); byTicket.get(t).add(qual(f, sym)); }
    }
  }
  const tickets = [...byTicket].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([id, s]) => ({ id, symbols: [...s].sort() }));
  const tests = [...new Set(candidate.files.flatMap((f) => signals.files[f]?.tests ?? []))].sort();
  const barrel = signals.dirs?.[dirOf(candidate.files[0])]?.barrelLines ?? 0;
  const input = {
    candidateId: candidate.id, partitionSource, symbols: facts.symbols.map((s) => ({ name: s.name, lines: s.lines })), refs, partition: partition.map((p) => ({ symbols: p.symbols })), tickets,
    model: { barrelLines: barrel, pairedTests: tests.map((p) => ({ path: p, lines: signals.tests?.[p] ?? 0 })) }, mode, config: config.costModel, warn,
  };
  if (candidate.files.length > 1) input.before = candidate.files.map((f) => ({ symbols: facts.symbols.filter((s) => s.file === f).map((s) => s.name) }));
  return input;
}

/** replayOne / replayBaseline over real signals. The baseline is scored as a partition of its own (partitionSource "louvain"). */
export function makeReplayer({ signals, config, factsOf, warn = makeWarn() }) {
  const quiet = (m) => warn(String(m).replace(/^WARN [\w-]+: /, ''));
  const run = (candidate, partition, source, mode, withBaseline) => {
    const facts = factsOf(candidate);
    const input = buildReplayInput({ signals, candidate, facts, partition, partitionSource: source, mode, config, warn: quiet });
    if (withBaseline) input.baselinePartition = candidate.baselinePartition.map((p) => ({ symbols: p.symbols }));
    const { detail, ...record } = replayPartition(input);
    return { ...record, detail };
  };
  return {
    replayBaseline: (candidate) => run(candidate, candidate.baselinePartition, 'louvain', candidate.kind === 'merge' || candidate.kind === 'bad_split' ? 'merge' : 'split', false),
    replayOne: (candidate, proposal) => run(candidate, proposal.partition, 'judge', proposal.verdict === 'merge' ? 'merge' : 'split', true),
  };
}

// ---- the runner ------------------------------------------------------------------------------------------------------------------

/**
 * @param {object} p
 * @param {object[]} p.candidates
 * @param {(candidate, usageName) => Promise<object>} p.judgeOne   judgeCandidate-shaped result: { status, proposal, meta: { costUsd } }
 * @param {(candidate, proposal) => object|Promise<object>} p.replayOne   replay record for the Proposal vs the candidate's Louvain partition
 * @param {(candidate) => object|Promise<object>} p.replayBaseline        replay record of the baseline partition alone (scorability)
 * @param {object} [p.usages]  tier -> usage name (default cohesion-judge-<tier>)
 * @returns {{ runs: object[], scorable: string[], stats: object, selected: string|null, variance: object, stopped: object|null, complete: boolean }}
 * A budget stop ends the sweep at once and is reported in `stopped` (the guard never asks); results so far are summarised and `complete` is false.
 */
export async function runTiers({ candidates, judgeOne, replayOne, replayBaseline, usages = DEFAULT_TIER_USAGES, warn = makeWarn() }) {
  const scorable = new Set();
  for (const c of candidates) {
    let rec;
    try { rec = await replayBaseline(c); } catch (err) { warn(`baseline replay failed for ${c.id}, not scorable: ${String(err.problem ?? err.message)}`); continue; }
    if (rec.verdict !== 'watchlist') scorable.add(c.id);
    else warn(`candidate ${c.id} is on the watchlist (${rec.heldOutTickets} held-out tickets): excluded from every tier's denominator`);
  }
  const plan = planRuns(usages);
  const runs = [];
  let stopped = null;
  outer: for (const step of plan) {
    for (const c of candidates) {
      if (!scorable.has(c.id)) continue; // a watchlist candidate cannot be scored, so it is not worth a model run
      let res;
      try { res = await judgeOne(c, step.usageName); } catch (err) {
        if (err.code === CONTEXT_REFUSED_CODE) { // t/3016: too big for the local model: a non-win at this tier, the sweep goes on
          warn(`dropped ${c.id} at ${step.label}: ${err.problem ?? err.message}`);
          runs.push({ label: step.label, tier: step.tier, usageName: step.usageName, candidateId: c.id, status: 'dropped', reason: 'context', replay: null, costUsd: 0, promptHash: null });
          continue;
        }
        if (!isBudgetStop(err)) throw err;
        stopped = { label: step.label, usageName: step.usageName, candidateId: c.id, spentUsd: err.spentUsd ?? null, estimateUsd: err.estimateUsd ?? null, capUsd: err.capUsd ?? null, message: err.message };
        warn(`budget stop at ${step.label} on ${c.id}: ${err.problem ?? err.message}`);
        break outer;
      }
      let replay = null; let status = res.status;
      if (res.status === 'proposal') {
        try { replay = await replayOne(c, res.proposal); } catch (err) {
          warn(`dropped ${c.id} at ${step.label}: replay rejected the partition (${String(err.problem ?? err.message)})`);
          status = 'dropped';
        }
      }
      runs.push({ label: step.label, tier: step.tier, usageName: step.usageName, candidateId: c.id, status, replay, costUsd: res.meta?.costUsd ?? 0, promptHash: res.meta?.promptHash ?? null });
    }
  }
  const labels = plan.map((p) => p.label);
  const { stats, selected, variance } = summarize(runs, scorable, labels);
  return { runs, scorable: [...scorable].sort(), stats, selected, variance, stopped, complete: stopped === null };
}
