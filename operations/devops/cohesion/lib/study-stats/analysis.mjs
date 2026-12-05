// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1135: the pure analysis of study-analysis-plan.md (sections 0-4, 7 and Amendment 1). Input: the history and the file trees as plain data
// (study.mjs gathers them from git); output: one canonical object. No git, no clock, no unseeded randomness.

import {
  dateMinusDays, exclusionShares, familyCommits, formTickets, makeIndex, makeWindows, modelledCost, preSlope, recoveryStats,
  selectControls, topQuartileCut, WEEK_DAYS,
} from './tickets.mjs';
import {
  backTransform, inferFamilies, mean, meanLog, median, medianLog, sd, shareAtLeastOne, signOf, simulateMde, stopArmReachable, winsorCap,
} from './stats.mjs';

export const OUTCOMES = Object.freeze(['P', 'S1', 'S2', 'cost', 'Pevents']);
export const PLACEBO_OFFSET_DAYS = 130;
export const PLACEBO_MAX_PER_DATE = 40;
export const MIN_TREATED_FOR_INTERVAL = 6;
export const MIN_PLACEBO_FOR_MDE = 8;

export const areaOf = (p) => (p.startsWith('lib/') ? 'lib' : p.startsWith('taxonomy-editor/src/server/') ? 'server' : null);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const rawOf = { P: (t) => t.P, S1: (t) => t.S1, cost: (t) => t.cost, Pevents: (t) => t.Pevents };

/** Statistic of one family-window for an outcome. `cap` = winsor cap (raw scale) or null for unwinsorised; `variant` 'mean' | 'median'. */
export function windowStat(tickets, outcome, cap, variant = 'mean') {
  if (outcome === 'S2') return shareAtLeastOne(tickets.filter((t) => !t.s2Censored).map((t) => t.S2));
  const raw = tickets.map(rawOf[outcome]);
  if (!raw.length) return NaN;
  return variant === 'median' ? medianLog(raw) : meanLog(raw, cap);
}

const num = (x) => (Number.isFinite(x) ? x : null);

/**
 * @param data { commits, droppedRecovered, numstat, cutoffMs, cutoffIso,
 *               treated: [{ name, files, splitDate, offset, predictedCut, predictedPass }],
 *               trees: { [date]: { at: Map file -> lines, postStart: Map file -> lines } }  (source files in scope at each treated and placebo date),
 *               contamination: [{ file, ms, kind }] }
 * @param opts { seed, minTickets = 8, openChargeLines = 50, reuseCap = 2, controlsPer = 3, level = 0.9, mdeDraws = 10000, mdeGrid = 0.005 }
 */
export function analyse(data, opts) {
  const o = { mdeOnly: false, minTickets: 8, openChargeLines: 50, reuseCap: 2, controlsPer: 3, level: 0.9, mdeDraws: 10000, mdeGrid: 0.005, ...opts };
  if (!Number.isInteger(o.seed)) throw new Error('analyse: opts.seed (integer) is required');
  const stages = [];
  const index = makeIndex(data.commits);
  const treatedFiles = new Set(data.treated.flatMap((t) => t.files));
  const contamByFile = new Map();
  for (const c of data.contamination ?? []) { const a = contamByFile.get(c.file) ?? []; a.push(c); contamByFile.set(c.file, a); }
  const preWeeks = 120 / WEEK_DAYS;

  /** Everything about one family on one date. Post-window tickets are formed here but nothing below reads a treated post value before the stage that says so. */
  const buildFam = (name, files, date, offset, area) => {
    const fileSet = new Set(files);
    const windows = makeWindows(date, offset);
    const fc = familyCommits(index, fileSet);
    const { tickets, dropped } = formTickets(fc, { windows, numstat: data.numstat, fileSet, cutoffMs: data.cutoffMs });
    const tree = data.trees[date];
    for (const t of tickets.pre) t.cost = modelledCost(t, tree.at, o.openChargeLines);
    for (const t of tickets.post) t.cost = modelledCost(t, tree.postStart, o.openChargeLines);
    const famDropped = (data.droppedRecovered ?? []).filter((c) => c.files.some((f) => fileSet.has(f)));
    const contaminated = files.some((f) => (contamByFile.get(f) ?? []).some((c) => c.ms >= windows.preStart && c.ms < windows.postEnd));
    const lines = files.reduce((a, f) => a + (tree.at.get(f) ?? 0), 0);
    const preP = tickets.pre.reduce((a, t) => a + t.P, 0);
    return {
      name, files: [...fileSet].sort(), date, offset, area, windows, tickets, dropped, contaminated, lines,
      sharesTreatedFile: files.some((f) => treatedFiles.has(f)),
      nPre: tickets.pre.length, nPost: tickets.post.length,
      ticketsPerWeek: tickets.pre.length / preWeeks, pPerWeek: preP / preWeeks, slope: preSlope(tickets.pre, windows),
      exclusion: exclusionShares(fc, windows),
      recovery: recoveryStats(fc, famDropped, windows, { cutoff: data.cutoffMs, split: windows.preEnd }),
    };
  };

  /** Directory-level candidate families at a date: the source files of each directory (2+ files) in an area, as of that date. */
  const candidatesAt = (date, offset) => {
    const byDir = new Map();
    for (const f of data.trees[date].at.keys()) { const a = areaOf(f); if (!a) continue; const d = dirOf(f); const e = byDir.get(d) ?? { area: a, files: [] }; e.files.push(f); byDir.set(d, e); }
    return [...byDir].filter(([, e]) => e.files.length >= 2).sort(([a], [b]) => (a < b ? -1 : 1)).map(([d, e]) => buildFam(d, e.files, date, offset, e.area));
  };
  const markQuartiles = (fams) => {
    for (const area of new Set(fams.map((f) => f.area))) {
      const pop = fams.filter((f) => f.area === area && f.nPre >= o.minTickets);
      const cut = topQuartileCut(pop.map((f) => f.pPerWeek));
      for (const f of fams.filter((x) => x.area === area)) f.topQuartile = f.nPre >= o.minTickets && f.pPerWeek >= cut;
    }
  };
  const poolFor = (cands, area) => cands.filter((c) => c.area === area && !c.contaminated && !c.sharesTreatedFile && c.nPre >= o.minTickets && c.nPost >= o.minTickets);

  // ---- Stage 1: families, windows, tickets (pre-window selection data; the post window contributes only ticket COUNTS to the 8-ticket floor)
  stages.push('1 families, windows, tickets, minimum-ticket floor (post window: counts only)');
  const dates = [...new Set(data.treated.map((t) => `${t.splitDate}|${t.offset}`))].sort();
  const candByDate = new Map();
  for (const k of dates) { const [d, off] = k.split('|'); const c = candidatesAt(d, off); markQuartiles(c); candByDate.set(k, c); }
  const treatedAll = data.treated.map((t) => {
    const fam = buildFam(t.name, t.files, t.splitDate, t.offset, 'lib');
    fam.treated = true; fam.predictedCut = t.predictedCut ?? null; fam.predictedPass = t.predictedPass ?? null; fam.predictedVerdict = t.predictedVerdict ?? (t.predictedCut === null || t.predictedCut === undefined ? 'watchlist' : t.predictedPass ? 'pass' : 'fail');
    return fam;
  }).sort((a, b) => (a.name < b.name ? -1 : 1));
  const treatedDropped = treatedAll.filter((f) => f.nPre < o.minTickets || f.nPost < o.minTickets).map((f) => ({ name: f.name, nPre: f.nPre, nPost: f.nPost }));
  const preCause = treatedAll.map((f) => ({ family: f.name, preTickets: f.nPre, postTickets: f.nPost, preCommits: f.exclusion.pre.commits, ticketlessPreCommits: f.exclusion.pre.byReason.no_ticket ?? 0, ticketlessPreShare: f.exclusion.pre.commits ? (f.exclusion.pre.byReason.no_ticket ?? 0) / f.exclusion.pre.commits : null }));
  const treated = treatedAll.filter((f) => f.nPre >= o.minTickets && f.nPost >= o.minTickets);

  // ---- Stage 2: matched controls (pre-window P per week, top quartile; reuse cap; contamination)
  stages.push('2 matched controls (top quartile of pre-window P per week, reuse cap, contamination exclusions)');
  const used = new Map();
  const controlsOf = new Map();
  for (const f of treated) {
    const cands = candByDate.get(`${f.date}|${f.offset}`);
    const pool = poolFor(cands, 'lib').map((c) => ({ name: c.name, lines: c.lines, ticketsPerWeek: c.ticketsPerWeek, topQuartile: c.topQuartile }));
    // a treated family's target values: its lines at the split date and its pre tickets per week
    const chosen = selectControls({ name: f.name, lines: f.lines, ticketsPerWeek: f.ticketsPerWeek }, pool, { n: o.controlsPer, reuseCap: o.reuseCap, used });
    for (const c of chosen) used.set(c.name, (used.get(c.name) ?? 0) + 1);
    controlsOf.set(f.name, chosen.map((c) => ({ ...c, fam: cands.find((x) => x.name === c.name) })));
  }
  const controlUse = [...used].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, uses]) => ({ name, uses }));

  // ---- Stage 3: winsorising caps (one threshold per outcome, pooled pre-period tickets of the treated families and their controls)
  const pooledPre = (outcome) => {
    const fams = [...treated, ...[...controlsOf.values()].flat().map((c) => c.fam)];
    const seen = new Set(); const vals = [];
    for (const f of fams) { const k = `${f.name}|${f.date}`; if (seen.has(k)) continue; seen.add(k); for (const t of f.tickets.pre) vals.push(rawOf[outcome](t)); }
    return vals;
  };
  const caps = {}; for (const oc of ['P', 'S1', 'cost', 'Pevents']) caps[oc] = winsorCap(pooledPre(oc), 95);

  // ---- Stage 4: placebo (distinct placebo dates; every qualifying never-split family, up to 40 per date, each with its own controls)
  stages.push('3 placebo (all qualifying families per placebo date, up to 40, own three controls)');
  const placeboDates = [...new Set(data.treated.map((t) => `${dateMinusDays(t.splitDate, PLACEBO_OFFSET_DAYS)}|${t.offset}`))].sort();
  const placebo = []; const placeboPerDate = {};
  for (const k of placeboDates) {
    const [d, off] = k.split('|');
    if (!data.trees[d]) continue;
    const cands = candidatesAt(d, off); markQuartiles(cands);
    const quals = cands.filter((c) => c.topQuartile && !c.contaminated && !c.sharesTreatedFile && c.nPre >= o.minTickets && c.nPost >= o.minTickets)
      .sort((a, b) => b.pPerWeek - a.pPerWeek || (a.name < b.name ? -1 : 1)).slice(0, PLACEBO_MAX_PER_DATE);
    placeboPerDate[d] = { candidates: cands.length, qualifying: quals.length };
    for (const f of quals) {
      const pool = poolFor(cands, f.area).map((c) => ({ name: c.name, lines: c.lines, ticketsPerWeek: c.ticketsPerWeek, topQuartile: c.topQuartile }));
      const chosen = selectControls({ name: f.name, lines: f.lines, ticketsPerWeek: f.ticketsPerWeek }, pool, { n: o.controlsPer });
      if (!chosen.length) continue;
      placebo.push({ fam: f, controls: chosen.map((c) => ({ ...c, fam: cands.find((x) => x.name === c.name) })) });
    }
  }

  // ---- shifts and d_f per outcome and variant
  const shiftOf = (fam, oc, cap, variant) => windowStat(fam.tickets.post, oc, cap, variant) - windowStat(fam.tickets.pre, oc, cap, variant);
  const dfOf = (fam, controls, oc, cap, variant) => {
    const own = shiftOf(fam, oc, cap, variant);
    const cs = controls.map((c) => shiftOf(c.fam, oc, cap, variant)).filter(Number.isFinite);
    return { shift: own, controlShift: cs.length ? mean(cs) : NaN, d: cs.length ? own - mean(cs) : NaN };
  };
  const variantsOf = (oc) => (oc === 'S2' ? [['share', 'mean', null]] : [['winsorisedMean', 'mean', caps[oc]], ['unwinsorisedMean', 'mean', null], ['median', 'median', null]]);

  // Pre-trend (before any treated post value is read): slope differences of the placebo families give the SD used for the flag.
  stages.push('4 pre-trend check (placebo slope-difference SD)');
  const placeboSlopeDiffs = placebo.map((p) => p.fam.slope - mean(p.controls.map((c) => c.fam.slope)));
  const slopeSd = sd(placeboSlopeDiffs);

  // MDE: placebo and pre-period data only.
  stages.push('5 minimum detectable effect (placebo d_f of P and treated pre-period level only)');
  const placeboP = placebo.map((p) => dfOf(p.fam, p.controls, 'P', caps.P, 'mean').d).filter(Number.isFinite);
  const m = mean(treated.map((f) => windowStat(f.tickets.pre, 'P', caps.P)));
  let mde;
  if (!o.mdeOnly) {
    if (!o.mde) throw new Error('analyse: opts.mde (the registered mde.json content) is required; run `study.mjs mde` first');
    mde = o.mde.mde;
  } else if (placeboP.length < MIN_PLACEBO_FOR_MDE || !Number.isFinite(m)) mde = { computable: false, reason: `${placeboP.length} placebo d_f (need ${MIN_PLACEBO_FOR_MDE}) and treated pre-period level ${m}` };
  else {
    const sim = simulateMde(placeboP, { n: 8, draws: o.mdeDraws, grid: o.mdeGrid, seed: o.seed });
    if (sim.mde === null) mde = { computable: true, ...sim, mdeLog: null, note: 'power 80% not reached up to the grid maximum' };
    else {
      const bt = backTransform(m, sim.mde);
      mde = {
        computable: true, ...sim, mdeLog: sim.mde, preLevelM: m, ...bt,
        stopArmReachable: stopArmReachable(bt.percentCut),
        wording: stopArmReachable(bt.percentCut) ? 'the 5% arm is reachable at this power' : 'inconclusive at this power: the stop rule is not triggered by a null; the TL takes this wording, not a stop, to the PI',
      };
    }
  }

  const placeboCounts = {
    pairs: placebo.length, distinctFamilies: new Set(placebo.map((p) => p.fam.name)).size, dates: placeboPerDate,
    distinctControls: new Set(placebo.flatMap((p) => p.controls.map((c) => `${p.fam.date}|${c.name}`))).size,
    note: 'the same family can appear at both placebo dates and controls are shared, so the placebo draws are correlated, not independent',
  };
  if (o.mdeOnly) {
    return {
      schema: 'cohesion-study-mde/1', seed: o.seed, mde, placebo: { ...placeboCounts, dP: placeboP, dPSd: num(sd(placeboP)) },
      inputs: { treatedUsedForLevel: treated.map((f) => f.name), preLevelM: num(m), caps, note: 'placebo and treated PRE data only; no treated post-period P value is used' },
    };
  }

  // ---- Stage 6: treated post-period statistics (first read of any treated post value)
  stages.push('6 treated post-period statistics, d_f, inference');
  const tables = {};
  for (const oc of OUTCOMES) {
    tables[oc] = {};
    for (const [vname, variant, cap] of variantsOf(oc)) {
      const rows = treated.map((f) => {
        const ctl = controlsOf.get(f.name);
        const r = dfOf(f, ctl, oc, cap, variant);
        const pre = windowStat(f.tickets.pre, oc, cap, variant); const post = windowStat(f.tickets.post, oc, cap, variant);
        return { family: f.name, pre: num(pre), post: num(post), shift: num(r.shift), controlShift: num(r.controlShift), d: num(r.d), nPre: f.nPre, nPost: f.nPost, controls: ctl.map((c) => c.name) };
      });
      const ds = rows.map((r) => r.d).filter((x) => x !== null);
      const placeboD = placebo.map((p) => dfOf(p.fam, p.controls, oc, cap, variant)).filter((r) => Number.isFinite(r.d));
      const inf = ds.length >= MIN_TREATED_FOR_INTERVAL ? inferFamilies(ds, { level: o.level }) : { n: ds.length, withheld: `fewer than ${MIN_TREATED_FOR_INTERVAL} treated families remain: table only, no interval` };
      tables[oc][vname] = {
        rows, inference: inf,
        placebo: { n: placeboD.length, dSd: num(sd(placeboD.map((r) => r.d))), dMedian: num(median(placeboD.map((r) => r.d))), rawShiftMedian: num(median(placeboD.map((r) => r.shift))) },
        treatedShiftMedian: num(median(rows.map((r) => r.shift).filter((x) => x !== null))),
      };
      const h = inf.hl?.estimate;
      const pm = tables[oc][vname].placebo.dMedian;
      tables[oc][vname].regressionToTheMean = (Number.isFinite(h) && pm !== null && signOf(h) === signOf(pm) && Math.abs(pm) >= Math.abs(h) && h !== 0)
        ? 'not distinguishable from regression to the mean (the placebo d_f has the same sign and at least the size of the treated estimate)' : 'treated estimate is not matched by the placebo';
    }
  }
  if (tables.S2) tables.S2.censoredExcluded = treated.map((f) => ({ family: f.name, pre: f.tickets.pre.filter((t) => t.s2Censored).length, post: f.tickets.post.filter((t) => t.s2Censored).length }));

  // P vs P_events (Amendment 1 item 7)
  const hlP = tables.P.winsorisedMean.inference; const hlE = tables.Pevents.winsorisedMean.inference;
  let sourceDependence = { evaluated: false };
  if (hlP.hl && hlE.hl) {
    const excl = (i) => (i.hl.lower !== null && (i.hl.lower > 1e-12 || i.hl.upper < -1e-12));
    const signDiff = signOf(hlP.hl.estimate) !== signOf(hlE.hl.estimate);
    const exclDiff = excl(hlP) !== excl(hlE);
    sourceDependence = {
      evaluated: true, P: { estimate: hlP.hl.estimate, excludesZero: excl(hlP) }, Pevents: { estimate: hlE.hl.estimate, excludesZero: excl(hlE) },
      disagree: signDiff || exclDiff,
      wording: signDiff || exclDiff ? 'the result depends on the history source; no conclusion is drawn from either P or P_events' : 'P and P_events agree in sign and in whether the interval excludes zero',
    };
  }

  // Prediction check (section 5.4): sign agreement only
  const predictionCheck = treated.map((f) => {
    const row = tables.P.winsorisedMean.rows.find((r) => r.family === f.name);
    const d = row?.d ?? null;
    const agree = d === null || f.predictedCut === null ? null : (f.predictedCut > 0 && d < 0) || (f.predictedCut < 0 && d > 0) || (f.predictedCut === 0 && d === 0);
    return { family: f.name, predictedCut: f.predictedCut, predictedPass: f.predictedPass, verdict: f.predictedVerdict, d, signAgrees: agree };
  });

  // Pre-trend rows (printed beside d_f)
  const pretrend = treated.map((f) => {
    const cm = mean(controlsOf.get(f.name).map((c) => c.fam.slope));
    const diff = f.slope - cm;
    return { family: f.name, slope: f.slope, controlSlope: num(cm), diff: num(diff), flagged: Number.isFinite(slopeSd) && Math.abs(diff) > 2 * slopeSd };
  });

  const famRep = (f) => ({
    name: f.name, date: f.date, files: f.files, nPre: f.nPre, nPost: f.nPost, dropped: f.dropped, lines: f.lines, ticketsPerWeek: num(f.ticketsPerWeek), pPerWeek: num(f.pPerWeek),
    exclusion: f.exclusion, recovery: f.recovery,
  });
  return {
    schema: 'cohesion-study-outcomes/1', stages, options: { minTickets: o.minTickets, reuseCap: o.reuseCap, controlsPer: o.controlsPer, level: o.level, seed: o.seed },
    cutoff: data.cutoffIso, treatedDropped, preCause, mdeRegistered: o.mde ? { sha256Of: 'mde.json', seed: o.mde.seed } : null, treatedRemaining: treated.length,
    treated: treated.map((f) => ({ ...famRep(f), controls: controlsOf.get(f.name).map((c) => ({ name: c.name, distance: num(c.distance), notTopQuartile: c.notTopQuartile, ...famRep(c.fam) })) })),
    controlUse, caps, tables, mde, pretrend, placeboSlopeDiffSd: num(slopeSd), placeboSlopeDiffCount: placeboSlopeDiffs.length,
    placebo: { ...placeboCounts, dates: placeboPerDate, familyCount: placebo.length, dP: placeboP, dPSd: num(sd(placeboP)), families: placebo.map((p) => ({ name: p.fam.name, date: p.fam.date, controls: p.controls.map((c) => c.name) })) },
    sourceDependence, predictionCheck, prediction2x2: twoByTwo(treatedAll, predictionCheck), straddlers: treatedAll.map((f) => ({ family: f.name, ...f.dropped })), recoveryTotals: recoveryTotals(treatedAll),
    predictionAgreeCount: predictionCheck.filter((x) => x.signAgrees === true).length,
    correlationNote: 'the eight splits share almost the same calendar window, so the d_f are correlated through common shocks and the effective n is below 8',
  };
}

/**
 * Report obligation (c): the full 2x2 of the predicted verdict (pass / fail) by the sign of the realised d_f (P, headline statistic); 'watchlist' families
 * (the replay could not score them) are listed apart, and so are families with no d_f (below the ticket floor).
 */
export function twoByTwo(treatedAll, predictionCheck) {
  const dOf = new Map(predictionCheck.map((p) => [p.family, p.d]));
  const cell = () => ({ negative: [], zero: [], positive: [] });
  const t = { pass: cell(), fail: cell(), watchlist: [], noDf: [] };
  for (const f of treatedAll) {
    const d = dOf.get(f.name);
    if (f.predictedVerdict === 'watchlist') { t.watchlist.push({ family: f.name, d: d ?? null }); continue; }
    if (d === undefined || d === null) { t.noDf.push({ family: f.name, verdict: f.predictedVerdict }); continue; }
    const s = signOf(d);
    t[f.predictedVerdict === 'pass' ? 'pass' : 'fail'][s < 0 ? 'negative' : s > 0 ? 'positive' : 'zero'].push(f.name);
  }
  return t;
}

/** Amendment 1 item 5/6 totals over the treated families, per window: recovered commits dropped by reason (empty = the empty-commit proxy for update-from-main). */
export function recoveryTotals(treatedAll) {
  const out = {};
  for (const w of ['pre', 'post']) {
    const t = { replacedPrs: 0, recoveredCounted: 0, recoveredDropped: 0, empty: 0, bot: 0, no_ticket: 0 };
    for (const f of treatedAll) {
      const r = f.recovery[w];
      t.replacedPrs += r.replacedPrs; t.recoveredCounted += r.recoveredCounted; t.recoveredDropped += r.recoveredDropped;
      for (const k of ['empty', 'bot', 'no_ticket']) t[k] += r.droppedByReason[k] ?? 0;
    }
    out[w] = t;
  }
  return out;
}
