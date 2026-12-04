// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1142 (Cohesion P1-1): the deterministic Checks gate between Judge and Replay: schema, symbol existence, full coverage, no cycle among
// the proposed parts. Model output is untrusted; every check returns data (never throws) so the caller can re-ask or drop with a WARN.

import { validate, loadSchema } from './contracts.mjs';

/** Candidate's symbol facts from signals.json: qualified names (`<path>#<name>` when the candidate has several files), extents, call edges. */
export function candidateFacts({ signals, candidate }) {
  const paths = candidate.files;
  const q = (file, name) => (paths.length > 1 ? `${file}#${name}` : name);
  const symbols = [];
  const calls = [];
  for (const p of paths) {
    const info = signals.files?.[p];
    if (!info) continue;
    for (const s of info.symbols ?? []) symbols.push({ name: q(p, s.name), file: p, startLine: s.startLine, endLine: s.endLine, lines: s.lines });
    for (const [a, b] of info.calls ?? []) calls.push([q(p, a), q(p, b)]);
  }
  if (paths.length > 1) {
    const inSet = new Set(paths);
    for (const [ff, fsym, tf, tsym] of signals.refs?.symbols ?? []) if (inSet.has(ff) && inSet.has(tf) && ff !== tf) calls.push([q(ff, fsym), q(tf, tsym)]);
  }
  const known = new Set(symbols.map((s) => s.name));
  return { symbols, calls: calls.filter(([a, b]) => known.has(a) && known.has(b)) };
}

export const checkSchema = (proposal) => validate(loadSchema('proposal'), proposal).map((m) => ({ check: 'schema', message: m }));

/** Every symbol named in responsibilities or partition must be in the candidate's symbol table. */
export function checkSymbols(proposal, facts) {
  const known = new Set(facts.symbols.map((s) => s.name));
  const bad = new Set();
  for (const r of proposal.responsibilities ?? []) for (const s of r.symbols ?? []) if (!known.has(s)) bad.add(s);
  for (const p of proposal.partition ?? []) for (const s of p.symbols ?? []) if (!known.has(s)) bad.add(s);
  return [...bad].sort().map((s) => ({ check: 'symbols', message: `invented symbol "${s}" is not in the candidate's symbol table` }));
}

/** A real proposal's partition places every table symbol exactly once. no_action carries no partition. */
export function checkCoverage(proposal, facts) {
  if (proposal.verdict === 'no_action') return [];
  const out = [];
  const seen = new Map();
  (proposal.partition ?? []).forEach((p, i) => {
    for (const s of p.symbols ?? []) {
      if (seen.has(s)) out.push({ check: 'coverage', message: `symbol "${s}" is placed twice (parts ${seen.get(s)} and ${i})` });
      else seen.set(s, i);
    }
  });
  const missing = facts.symbols.map((s) => s.name).filter((n) => !seen.has(n));
  if (missing.length) out.push({ check: 'coverage', message: `${missing.length} symbol(s) not placed: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', ...' : ''}` });
  if ((proposal.partition ?? []).length === 0) out.push({ check: 'coverage', message: `verdict ${proposal.verdict} has an empty partition` });
  return out;
}

/** Parts depend on each other when a symbol in one calls a symbol in the other; a cycle (A -> B -> A) means the parts could not be separate modules. */
export function checkCycle(proposal, facts) {
  if (proposal.verdict === 'no_action') return [];
  const partOf = new Map();
  (proposal.partition ?? []).forEach((p, i) => { for (const s of p.symbols ?? []) if (!partOf.has(s)) partOf.set(s, i); });
  const edges = new Map();
  for (const [a, b] of facts.calls) {
    const pa = partOf.get(a); const pb = partOf.get(b);
    if (pa === undefined || pb === undefined || pa === pb) continue;
    if (!edges.has(pa)) edges.set(pa, new Set());
    edges.get(pa).add(pb);
  }
  const state = new Map(); // 1 visiting, 2 done
  const stack = [];
  let cycle = null;
  const visit = (n) => {
    state.set(n, 1); stack.push(n);
    for (const m of [...(edges.get(n) ?? [])].sort((x, y) => x - y)) {
      if (cycle) return;
      if (state.get(m) === 1) { cycle = [...stack.slice(stack.indexOf(m)), m]; return; }
      if (!state.has(m)) visit(m);
    }
    stack.pop(); state.set(n, 2);
  };
  for (const n of [...edges.keys()].sort((x, y) => x - y)) if (!state.has(n) && !cycle) visit(n);
  if (!cycle) return [];
  const label = (i) => proposal.partition[i].targetPath;
  return [{ check: 'cycle', message: `cycle among proposed parts: ${cycle.map(label).join(' -> ')}` }];
}

/**
 * All checks in order. Schema failure short-circuits (the other checks need a well-formed record). `candidateId`, when given, must match.
 * @returns {{ ok: boolean, problems: {check: string, message: string}[] }}
 */
export function runChecks({ proposal, facts, candidateId }) {
  const schema = checkSchema(proposal);
  if (schema.length) return { ok: false, problems: schema };
  const problems = [];
  if (candidateId && proposal.candidateId !== candidateId) problems.push({ check: 'schema', message: `candidateId ${proposal.candidateId} is not the candidate under review (${candidateId})` });
  problems.push(...checkSymbols(proposal, facts), ...checkCoverage(proposal, facts), ...checkCycle(proposal, facts));
  return { ok: problems.length === 0, problems };
}
