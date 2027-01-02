// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// A debater's reply in a per-part debate (t/3792, fields t/3776#26): parse it, check it, and write the statement from it.
// Everything that knows the reply's shape is here. Browser-safe.

import { parseAIJson } from '../helpers.js';
import { PROMPT_WORD_LIMIT } from '../prompts/shared-instructions.js';
import type { DraftTurnKind } from '../prompts/draftTest.js';
import type { DraftSortAnswer, DraftNoteKind } from './types.js';
import { wordsIn } from './quote.js';

export interface ReplyProblem { quote: string; what: string; critic?: string; reply?: string; unanswered?: string }
export interface ReplyFix { problem: string; change: string; cost?: string }
export interface ReplyVerdict { on: string; agrees: boolean; reason?: string; better_reply?: string }
export interface ReplyNote { quote: string; note: string; kind: DraftNoteKind }
/** Later round: what would remove a problem this debater raised, or what is still missing. The ending rule ignores it. */
export interface ReplyOwn { problem: string; removed_by?: string; missing?: string }

export interface DraftReply {
  /** First round only. */
  position?: DraftSortAnswer;
  /** Why there is no objection (t/4008). For the screens only: it is not in the statement, so no other call reads it. */
  why_none?: string;
  problems: ReplyProblem[];
  fixes: ReplyFix[];
  verdicts: ReplyVerdict[];
  notes: ReplyNote[];
  own: ReplyOwn[];
  taxonomy_ids: string[];
}

export interface ReplyContext {
  kind: DraftTurnKind;
  part: string;
  /** Ids on the list this round that are not this debater's: every one needs a verdict (fixes, or problems when the part is fixed). */
  toJudge: string[];
  /** Ids of all problems on the list, which a new fix may name. */
  problemIds: string[];
  /** Ids of the problems this debater raised. */
  ownIds: string[];
  knownTaxonomyId: (id: string) => boolean;
}

const MAX_NOTES = 2;
const NOTE_KINDS: readonly DraftNoteKind[] = ['contradiction', 'impossible', 'nobody_named', 'unclear'];

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((x): x is Row => !!x && typeof x === 'object') : []);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const optional = <K extends string>(key: K, v: unknown): { [P in K]?: string } => (text(v) ? { [key]: text(v) } : {}) as { [P in K]?: string };

function readProblems(v: unknown): ReplyProblem[] {
  return rows(v).map(r => ({ quote: text(r.quote), what: text(r.what_goes_wrong), ...optional('critic', r.critic), ...optional('reply', r.reply), ...optional('unanswered', r.unanswered) }));
}

/** A note with a quote that is not in the part, or with no text, is dropped rather than retried: notes are not opposition. */
function readNotes(v: unknown, part: string): ReplyNote[] {
  const notes = rows(v).map(r => ({ quote: text(r.quote), note: text(r.note), kind: text(r.kind).replace(' ', '_') as DraftNoteKind }));
  const kept = notes.flatMap(n => {
    const quote = wordsIn(part, n.quote);
    return n.note && quote ? [{ ...n, quote }] : [];
  }).slice(0, MAX_NOTES);
  if (kept.length < notes.length) console.warn(`[draftTest] WARN: dropped ${notes.length - kept.length} drafting note(s): quote not in the part, empty, or over ${MAX_NOTES}.`);
  return kept.map(n => ({ ...n, kind: NOTE_KINDS.includes(n.kind) ? n.kind : 'unclear' }));
}

function readVerdicts(v: unknown, fixedPart: boolean): ReplyVerdict[] {
  const [yes, no] = fixedPart ? ['answers_it', 'does_not'] : ['accept', 'object'];
  return rows(v).flatMap(r => {
    const answer = text(r.answer).replace(/ /g, '_');
    if (answer !== yes && answer !== no) return [];
    return [{ on: text(fixedPart ? r.problem : r.fix), agrees: answer === yes, ...optional('reason', fixedPart ? r.leaves_open : r.reason), ...optional('better_reply', r.better_reply) }];
  });
}

/** Entries on this debater's own problems; one that names another id, or says nothing, is dropped. */
function readOwn(v: unknown, ownIds: readonly string[]): ReplyOwn[] {
  return rows(v).map(r => ({ problem: text(r.problem), ...optional('removed_by', r.removed_by), ...optional('missing', r.missing) }))
    .filter(o => ownIds.includes(o.problem) && (o.removed_by || o.missing));
}

/** A first reading: a position, and problems exactly when it opposes. */
function positionFault(reply: DraftReply): string | undefined {
  if (!reply.position) return 'no position';
  if (reply.position === 'none') return reply.problems.length > 0 || reply.fixes.length > 0 ? "'none' with a problem or a fix" : undefined;
  return reply.problems.length === 0 ? 'opposes but names no problem' : undefined;
}

/**
 * The reply's fixes, each naming a problem on the list or one of the reply's new ones (`N1`, `N2`). Small models write `1`
 * for `N1`, or repeat the problem's words (t/3821, seen on Flash-Lite in the t/3810 trial): a number is read as that new
 * problem, and a lone fix beside a lone new problem belongs to it. A fix that still names nothing is dropped by itself.
 */
function matchedFixes(reply: DraftReply, ctx: ReplyContext): ReplyFix[] {
  const named = new Set([...ctx.problemIds, ...reply.problems.map((_, i) => `N${i + 1}`)]);
  const lone = reply.problems.length === 1 && reply.fixes.length === 1;
  const kept = reply.fixes.flatMap(f => {
    const numbered = `N${/^n?\s*(\d+)\.?$/i.exec(f.problem)?.[1]}`;
    const problem = [f.problem, numbered, ...(lone ? ['N1'] : [])].find(id => named.has(id));
    return problem ? [{ ...f, problem }] : [];
  });
  if (kept.length < reply.fixes.length) console.warn(`[draftTest] WARN: dropped ${reply.fixes.length - kept.length} fix(es) that name no listed problem.`);
  return kept;
}

/** Why the reply cannot be used, or nothing. The reason is logged and saved, so it never carries words of the draft. */
function fault(reply: DraftReply, ctx: ReplyContext): string | undefined {
  const wrong = ctx.kind === 'first' || ctx.kind === 'firstFixed' ? positionFault(reply) : undefined;
  if (wrong) return wrong;
  if (reply.problems.some(p => !p.what || !p.quote)) return 'a problem with no quote, or that says nothing';
  const found = reply.problems.map(p => wordsIn(ctx.part, p.quote));
  if (found.includes(undefined)) return "a problem's quote is not in the part";
  // Kept in the part's own words, so the author's change can replace them.
  reply.problems = reply.problems.map((p, i) => ({ ...p, quote: found[i]! }));
  const fixedKind = ctx.kind === 'firstFixed' || ctx.kind === 'laterFixed';
  if (fixedKind && reply.problems.some(p => !p.reply || !p.unanswered)) return 'a problem with no honest reply, or nothing on what it leaves unanswered';
  // After the position check: dropping a fix must never turn a 'none' with a fix into a clean 'none'.
  reply.fixes = matchedFixes(reply, ctx);
  if (reply.fixes.some(f => !f.change)) return 'a fix that says nothing';
  const judged = new Set(reply.verdicts.map(v => v.on));
  const missing = ctx.toJudge.filter(id => !judged.has(id));
  if (missing.length > 0) return `no answer on ${missing.join(', ')}`;
  const unknown = reply.taxonomy_ids.find(id => !ctx.knownTaxonomyId(id));
  if (unknown) return 'an unknown taxonomy id';
  const words = renderStatement(reply, () => '').split(/\s+/).length;
  if (words > PROMPT_WORD_LIMIT) return `${words} words, over the limit of ${PROMPT_WORD_LIMIT}`;
  return undefined;
}

/** Kept only on a first reading that does not object (t/4008). */
const reasonForNone = (first: boolean, position: string, v: unknown): { why_none?: string } => (first && position === 'none' ? optional('why_none', v) : {});

export function parseDraftReply(raw: string, ctx: ReplyContext): { reply: DraftReply } | { fault: string } {
  const json = parseAIJson<Row>(raw, { privatePayload: true });
  if (!json || typeof json !== 'object') return { fault: 'not a JSON object' };
  const first = ctx.kind === 'first' || ctx.kind === 'firstFixed';
  const fixedPart = ctx.kind === 'firstFixed' || ctx.kind === 'laterFixed';
  const position = text(json.position) as DraftSortAnswer;
  const reply: DraftReply = {
    ...(first && ['objection', 'condition', 'none'].includes(position) ? { position } : {}),
    ...reasonForNone(first, position, json.why_none),
    problems: readProblems(first ? json.problems : json.new_problems),
    fixes: fixedPart ? [] : rows(first ? json.fixes : json.new_fixes).map(r => ({ problem: text(r.problem), change: text(r.change), ...optional('cost', r.cost) })),
    verdicts: first ? [] : readVerdicts(json.verdicts, fixedPart).filter(v => ctx.toJudge.includes(v.on)),
    notes: ctx.kind === 'first' ? readNotes(json.notes, ctx.part) : [],
    own: ctx.kind === 'later' ? readOwn(json.own, ctx.ownIds) : [],
    taxonomy_ids: Array.isArray(json.taxonomy_ids) ? json.taxonomy_ids.map(text).filter(Boolean) : [],
  };
  const why = fault(reply, ctx);
  return why ? { fault: why } : { reply };
}

/** The statement the reader and the summary see. Listed items are named by their words, not their ids. */
export function renderStatement(reply: DraftReply, listed: (id: string) => string): string {
  const out: string[] = [];
  if (reply.position === 'none') out.push('No objection to this part.');
  if (reply.position === 'objection') out.push('I object to this part.');
  if (reply.position === 'condition') out.push('I would accept this part only on a condition.');
  for (const v of reply.verdicts) {
    const head = v.agrees ? 'Accept' : 'Object to';
    out.push([`${head}: ${listed(v.on)}`, v.reason, v.better_reply && `A better reply: ${v.better_reply}`].filter(Boolean).join(' '));
  }
  for (const o of reply.own) {
    const removed = o.removed_by && `${listed(o.removed_by)} would remove it.`;
    out.push([`My point "${listed(o.problem)}":`, removed, o.missing && `Still missing: ${o.missing}`].filter(Boolean).join(' '));
  }
  reply.problems.forEach((p, i) => {
    out.push([`On "${oneLine(p.quote)}": ${p.what}`, p.critic && `Who would raise it: ${p.critic}.`, p.reply && `An honest reply: ${p.reply}`, p.unanswered && `It leaves unanswered: ${p.unanswered}`].filter(Boolean).join(' '));
    for (const f of reply.fixes.filter(f => f.problem === `N${i + 1}`)) out.push(fixLine(f));
  });
  for (const f of reply.fixes.filter(f => !f.problem.startsWith('N'))) out.push(`For "${listed(f.problem)}": ${fixLine(f)}`);
  for (const n of reply.notes) out.push(`Drafting note on "${oneLine(n.quote)}": ${n.note}`);
  return out.join('\n\n');
}

const oneLine = (quote: string): string => quote.replace(/\s+/g, ' ');

const fixLine = (f: ReplyFix): string => [`Change: ${f.change}`, f.cost && `Cost: ${f.cost}`].filter(Boolean).join(' ');
