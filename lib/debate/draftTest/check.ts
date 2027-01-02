// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The second reader of a part's problem list (t/3793): another model call says whether the statements named for each
// problem, change, cost and objection really say it. What it rejects is dropped. A claim it does not answer is not a
// rejection: the part then stays unchecked and nothing is dropped. Its reasons are never logged, because they can
// quote the draft. Browser-safe.

import { hasAuthorWork, keptEarlier, setEarlier } from './carryOver.js';
import { ActionableError } from '../errors.js';
import { parseAIJson } from '../helpers.js';
import { draftCheckPrompt, type DraftCheckClaim } from '../prompts/draftTest.js';
import type { BackendId } from '../../ai-client/types.js';
import type { TranscriptEntry } from '../types/session.js';
import { startCall, type RecordCall } from './callLog.js';
import { sharedWords } from './listing.js';
import { ATTEMPTS } from './runPart.js';
import { fromWording, statementsOf, turnsOf, withUnlisted, type Statement } from './summary.js';
import type { DraftCheckKind, DraftPart, DraftFix, DraftProblem, DraftTest } from './types.js';

export interface CheckDeps {
  /** One AI call, to the checking model. Throws on a failed call. */
  ask: (prompt: string) => Promise<string>;
  /** The checking model, the company serving it, and whether that company also runs the debate. */
  model: string;
  backend: BackendId;
  sameFamily: boolean;
  save: (test: DraftTest) => Promise<void>;
  signal?: AbortSignal;
  /** Saves each try of each call, for the author (t/3990). */
  record?: RecordCall;
}

/** A claim, and where it sits in the list: which problem, which of its changes, and which part of the change. */
interface Claim extends DraftCheckClaim { problem: number; fix?: number }

/**
 * The draft goes only to the company running the debate, or a second one the author kept for checking (D-335). With no
 * record of what the author kept, only the debate's own company (t/3793#4).
 */
function assertCheckCompany(test: DraftTest, { backend, sameFamily }: CheckDeps): void {
  const kept = test.ai_companies;
  const allowed = kept ? backend === kept.run || backend === kept.check : sameFamily;
  if (!allowed) {
    throw new ActionableError({
      goal: 'Check the problems of a part',
      problem: `The checking model is served by ${backend}, which the author did not keep for this draft.`,
      location: 'lib/debate/draftTest/check.ts',
      nextSteps: ['Check with the model that runs the debate, or ask the author about the second company again.'],
    });
  }
}

/** Share of words in common between a listed problem and a statement's own for them to be the same one. Stipulated. */
const SAME_PROBLEM = 0.6;

/** The problems each statement raises, and the changes its own reply proposes. */
export interface Said { raises: { quote: string; what: string }[]; proposes: string[] }

export function saidBy(turns: ReturnType<typeof turnsOf>): Map<string, Said> {
  return new Map(turns.map(({ entry, turn }) => [entry.id, { raises: turn.reply!.problems.map(p => ({ quote: p.quote, what: p.what })), proposes: turn.reply!.fixes.map(f => f.change) }]));
}

/**
 * Of the cited statements, those that raise a problem on these words, or raise this problem in nearly its words on
 * other words: whoever said it first may have quoted the draft differently (t/3878). When none does, those that raise
 * one at all. A statement that only accepts, objects or says 'my point' raises none (t/3867).
 */
function raisersOf(entries: readonly string[], said: ReadonlyMap<string, Said>, quote: string, what: string): string[] {
  const same = entries.filter(e => said.get(e)?.raises.some(r => (r.quote !== '' && (r.quote.includes(quote) || quote.includes(r.quote))) || sharedWords(r.what, what) >= SAME_PROBLEM));
  return same.length > 0 ? same : entries.filter(e => (said.get(e)?.raises.length ?? 0) > 0);
}

/**
 * Shares of words in common between a listed change and a statement's own. Set from the saved test parts, where the
 * same change scored 0.37 or more and most scored 0.6 or more, and a different one 0.3 or less.
 */
const THIS_CHANGE = 0.6;
const THIS_CHANGE_REWORDED = 0.35;

/**
 * Of the cited statements, those whose own reply carries this change. A statement that accepts it, or proposes a
 * different change on the same words, does not. When none has it in nearly these words, the closest rewording counts.
 */
export function proposersOf(entries: readonly string[], said: ReadonlyMap<string, Said>, change: string): string[] {
  const closeness = entries.map(e => ({ e, share: Math.max(0, ...(said.get(e)?.proposes ?? []).map(own => sharedWords(own, change))) }));
  const near = closeness.filter(c => c.share >= THIS_CHANGE);
  if (near.length > 0) return near.map(c => c.e);
  const best = Math.max(0, ...closeness.map(c => c.share));
  return best >= THIS_CHANGE_REWORDED ? closeness.filter(c => c.share === best).map(c => c.e) : [];
}

/**
 * One claim per item, naming the statements that raise the problem or propose the change. A problem found in the wording
 * was copied from a note by code, so there is nothing to check. A change none of its statements proposes is returned as
 * `unproposed`, with no claim.
 */
function claimsOf(problems: readonly DraftProblem[], turns: ReturnType<typeof turnsOf>, statements: readonly Statement[]): { claims: Claim[]; unproposed: Claim[] } {
  const claims: Claim[] = [];
  const unproposed: Claim[] = [];
  const said = saidBy(turns);
  const add = (kind: DraftCheckKind, entries: readonly string[], text: string, at: { problem: number; fix?: number }): void => {
    const names = statements.flatMap((s, i) => (entries.includes(s.entry) ? [`S${i + 1}`] : []));
    claims.push({ id: `C${claims.length + 1}`, kind, statements: names, text, ...at });
  };
  problems.forEach((p, problem) => {
    if (p.from_wording) return;
    const raisers = raisersOf(p.entry_ids, said, p.quote, p.what);
    // A problem cited to no statement that raises one keeps what it cited, for the reader to judge.
    add('problem', raisers.length > 0 ? raisers : p.entry_ids, p.what, { problem });
    p.fixes.forEach((f, fix) => {
      const proposers = proposersOf(f.entry_ids, said, f.text);
      if (proposers.length === 0) {
        unproposed.push({ id: f.id, kind: 'fix', statements: [], text: f.text, problem, fix });
        return;
      }
      add('fix', proposers, f.text, { problem, fix });
      if (f.cost) add('cost', proposers, `Change: ${f.text} Cost: ${f.cost.text}`, { problem, fix });
      if (f.objection) add('objection', f.objection.entry_ids, `Change: ${f.text} Objection: ${f.objection.text}`, { problem, fix });
    });
  });
  return { claims, unproposed };
}

/** The verdicts of one reply, for the ids that were asked and have none yet. */
function readVerdicts(raw: string, claims: readonly Claim[], verdicts: Map<string, boolean>): void {
  const json = parseAIJson<unknown>(raw, { privatePayload: true });
  for (const row of Array.isArray(json) ? json : []) {
    const { id, supported } = (row ?? {}) as { id?: unknown; supported?: unknown };
    if (typeof id === 'string' && typeof supported === 'boolean' && claims.some(c => c.id === id) && !verdicts.has(id)) verdicts.set(id, supported);
  }
}

/** Asks, and once more when ids are missing. */
async function askVerdicts(prompt: string, part: DraftPart, claims: readonly Claim[], deps: CheckDeps): Promise<Map<string, boolean>> {
  const partId = part.id;
  const verdicts = new Map<string, boolean>();
  for (let attempt = 1; attempt <= ATTEMPTS && verdicts.size < claims.length && !deps.signal?.aborted; attempt++) {
    const ended = startCall(deps.record, { step: 'check', part_id: partId, run: part.run ?? 0, try: attempt, prompt });
    let raw: string;
    try {
      raw = await deps.ask(prompt);
      readVerdicts(raw, claims, verdicts);
    } catch (err) {
      // The error's name only: its message can quote the request, which holds the draft.
      const why = `the AI call failed (${err instanceof Error ? err.name : 'unknown error'})`;
      console.warn(`[draftTest] WARN: ${partId} check, attempt ${attempt}: ${why}`);
      await ended({ unused: why });
      continue;
    }
    const short = verdicts.size < claims.length ? `${claims.length - verdicts.size} of ${claims.length} claims have no answer` : undefined;
    if (short) console.warn(`[draftTest] WARN: ${partId} check, attempt ${attempt}: ${short}`);
    await ended({ answer: raw, ...(short ? { unused: short } : {}) });
  }
  return verdicts;
}

/** The list without what was rejected. `dropped` counts every item removed, a problem's changes included. */
function withoutRejected(problems: readonly DraftProblem[], rejected: readonly Claim[]): { problems: DraftProblem[]; dropped: Partial<Record<DraftCheckKind, number>> } {
  const dropped: Partial<Record<DraftCheckKind, number>> = {};
  const count = (kind: DraftCheckKind, n = 1): void => { if (n > 0) dropped[kind] = (dropped[kind] ?? 0) + n; };
  const no = (kind: DraftCheckKind, problem: number, fix?: number): boolean => rejected.some(c => c.kind === kind && c.problem === problem && c.fix === fix);
  const checkedFix = (f: DraftFix, problem: number, fix: number): DraftFix[] => {
    if (no('fix', problem, fix)) { count('fix'); return []; }
    const kept = { ...f };
    if (no('cost', problem, fix)) { count('cost'); delete kept.cost; }
    if (no('objection', problem, fix)) { count('objection'); delete kept.objection; }
    return [kept];
  };
  const kept = problems.flatMap((p, i) => {
    if (no('problem', i)) { count('problem'); count('fix', p.fixes.length); return []; }
    return [{ ...p, fixes: p.fixes.flatMap((f, j) => checkedFix(f, i, j)) }];
  });
  return { problems: kept, dropped };
}

/**
 * A list made before every note was listed (t/4020) may hold a rejected problem that stood for a note on the same words:
 * that note gets its own problem, under a number never used on this part. A note already listed is not added again.
 */
function withUncovered(part: DraftPart, problems: readonly DraftProblem[]): DraftProblem[] {
  const listed = problems.filter(p => p.from_wording);
  // A note joined into a listed problem (t/4009) is still listed, under that problem's other quotes.
  const quoted = problems.flatMap(p => p.also_quotes ?? []);
  const back = fromWording(part.notes ?? [])
    .filter(n => !listed.some(p => p.quote.includes(n.quote)) && !quoted.some(q => q.includes(n.quote)));
  const used = new Set([...part.problems!, ...(part.earlier ?? []).flatMap(e => e.problems)].map(p => p.id));
  let next = 0;
  return [...problems, ...back.map(n => {
    do next += 1; while (used.has(`${part.id}-${next}`));
    return { ...n, id: `${part.id}-${next}` };
  })];
}

/**
 * The check's result without losing the author's work (t/3808). A problem they worked on that was rejected, or whose
 * picked fix was, stays readable on the earlier list, and no answer is left pointing at a fix that is gone.
 */
function keepingAuthorWork(part: DraftPart, checked: readonly DraftProblem[]): { part: DraftPart; problems: DraftProblem[] } {
  const lost: DraftProblem[] = [];
  const problems = checked.map(p => {
    if (!p.answer?.fix_id || p.fixes.some(f => f.id === p.answer!.fix_id)) return p;
    lost.push(part.problems!.find(o => o.id === p.id)!);
    const { fix_id: _gone, ...answer } = p.answer;
    return { ...p, answer };
  });
  // Not one already put there when the list was rebuilt.
  const rejected = part.problems!.filter(p => hasAuthorWork(p) && !checked.some(k => k.id === p.id) && !keptEarlier(part, p));
  return { part: setEarlier(part, [...rejected, ...lost]), problems };
}

/**
 * Checks a summarised part's problems and sets `checked_by`. Without an answer for every claim the test is returned
 * unchanged, so the part shows as not checked and can be checked again. Logs claim ids and kinds only.
 */
export async function checkPart(test: DraftTest, partId: string, transcript: readonly TranscriptEntry[], deps: CheckDeps): Promise<DraftTest> {
  const found = test.parts.find(p => p.id === partId);
  if (!found?.problems) {
    throw new ActionableError({ goal: 'Check the problems of a part', problem: found ? `${partId} has no list of problems yet.` : `There is no part ${partId}.`, location: 'lib/debate/draftTest/check.ts', nextSteps: ['Summarise the part first.'] });
  }
  assertCheckCompany(test, deps);
  const turns = turnsOf(found, transcript);
  const statements = statementsOf(turns);
  const { claims, unproposed } = claimsOf(found.problems, turns, statements);
  if (claims.length === 0 || found.checked_by) return test;

  for (const c of unproposed) console.warn(`[draftTest] WARN: ${partId} check: change ${c.id} is proposed by none of its statements and is dropped`);
  const named = new Set(claims.flatMap(c => c.statements));
  const prompt = draftCheckPrompt({
    part: found.text,
    statements: statements.flatMap((s, i) => (named.has(`S${i + 1}`) ? [{ name: `S${i + 1}`, view: s.camp, round: s.round, text: s.text }] : [])),
    claims,
  });
  const verdicts = await askVerdicts(prompt, found, claims, deps);
  if (verdicts.size < claims.length) return test;

  const rejected = claims.filter(c => !verdicts.get(c.id));
  for (const c of rejected) console.warn(`[draftTest] WARN: ${partId} check: ${c.id} (${c.kind}) is not supported and is dropped`);
  const { problems, dropped } = withoutRejected(found.problems, [...rejected, ...unproposed]);
  const after = keepingAuthorWork(found, problems);
  // A rejected problem can leave a viewpoint that still opposes the part with nothing listed.
  const listed = dropped.problem ? withUncovered(found, after.problems) : after.problems;
  const part = withUnlisted({ ...after.part, problems: listed, checked_by: { model: deps.model, same_family: deps.sameFamily, dropped } }, statements);
  const next = { ...test, parts: test.parts.map(p => (p.id === partId ? part : p)) };
  await deps.save(next);
  return next;
}
