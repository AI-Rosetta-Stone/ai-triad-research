// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The "Problems to fix" list of one debated part (t/3793): one call over the debaters' statements, then checks in code.
// Every problem and change kept points to statements that exist and quotes them and the part word for word; anything
// else is dropped. `checked_by` is left unset: the second reader is check.ts. Browser-safe.

import { carryOver } from './carryOver.js';
import { ActionableError } from '../errors.js';
import { parseAIJson } from '../helpers.js';
import { draftSummaryPrompt } from '../prompts/draftTest.js';
import type { TranscriptEntry } from '../types/session.js';
import type { PartTurn } from './listing.js';
import { problemTitle } from './parts.js';
import { renderStatement } from './reply.js';
import { ATTEMPTS } from './runPart.js';
import type { DraftFix, DraftNote, DraftPart, DraftProblem, DraftTest } from './types.js';
import { wordsIn } from './quote.js';
import { startCall, type RecordCall } from './callLog.js';

export interface SummaryDeps {
  /** One AI call, to the model that runs the debate. Throws on a failed call. */
  ask: (prompt: string) => Promise<string>;
  save: (test: DraftTest) => Promise<void>;
  signal?: AbortSignal;
  /** Saves each try of each call, for the author (t/3990). */
  record?: RecordCall;
}

/** One statement of the part's debate, as the summary is shown it. */
export interface Statement {
  entry: string;
  camp: string;
  round: number;
  /** The position in that round's own reply, else the camp's first reading, marked as such. */
  position: string;
  fromFirst?: true;
  text: string;
}

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((x): x is Row => !!x && typeof x === 'object') : []);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const unique = (items: string[]): string[] => [...new Set(items)];

/** The part's usable turns, in order. A note is not opposition, so it is left out of what the summary reads. */
export function turnsOf(part: DraftPart, transcript: readonly TranscriptEntry[]): { entry: TranscriptEntry; turn: PartTurn }[] {
  return transcript.filter(e => part.entry_ids.includes(e.id))
    .flatMap(entry => { const turn = entry.metadata?.draft as PartTurn | undefined; return turn?.reply ? [{ entry, turn }] : []; });
}

export function statementsOf(turns: ReturnType<typeof turnsOf>): Statement[] {
  const first = new Map(turns.filter(t => t.turn.round === 1).map(t => [t.turn.camp, t.turn.reply!.position]));
  return turns.map(({ entry, turn }) => {
    // Only a first reading carries notes, and it names no listed item.
    const spoken = turn.round === 1 ? renderStatement({ ...turn.reply!, notes: [] }, id => id) : entry.content;
    const own = turn.reply!.position;
    return { entry: entry.id, camp: turn.camp, round: turn.round, position: own ?? first.get(turn.camp) ?? 'none', ...(own ? {} : { fromFirst: true as const }), text: spoken };
  });
}

/** The drafting notes of the first reading, one for each quote and kind, with everyone who made it. */
function notesOf(turns: ReturnType<typeof turnsOf>): DraftNote[] {
  const notes: DraftNote[] = [];
  for (const { entry, turn } of turns) {
    for (const n of turn.reply!.notes) {
      const same = notes.find(o => o.quote === n.quote && o.kind === n.kind);
      if (same) same.entry_ids.push(entry.id);
      else notes.push({ by: turn.camp, quote: n.quote, note: n.note, kind: n.kind, entry_ids: [entry.id] });
    }
  }
  return notes;
}

/**
 * A contradiction, something impossible or nobody named goes with the problems, marked as found in the wording
 * (t/3776#18). One problem for the same words (t/3866): a note quoting words a debated problem quotes is left to that
 * problem, and a note quoting all or part of another note's words joins it. Every note stays in the part's `notes`.
 */
export function fromWording(notes: readonly DraftNote[], debated: readonly { quote: string }[]): Omit<DraftProblem, 'id'>[] {
  const faults = notes.filter(n => n.kind !== 'unclear' && !debated.some(p => p.quote.includes(n.quote)));
  const kept: Omit<DraftProblem, 'id'>[] = [];
  // Longest quote first, so a shorter one finds the problem it joins.
  for (const n of [...faults].sort((a, b) => b.quote.length - a.quote.length)) {
    const same = kept.find(k => k.quote.includes(n.quote));
    if (same) {
      same.raised_by = unique([...same.raised_by, n.by]);
      same.entry_ids = unique([...same.entry_ids, ...n.entry_ids]);
    } else kept.push({ title: problemTitle(n.note), quote: n.quote, what: n.note, raised_by: [n.by], entry_ids: [...n.entry_ids], fixes: [], from_wording: true });
  }
  const order = (quote: string): number => faults.findIndex(n => n.quote === quote);
  return kept.sort((a, b) => order(a.quote) - order(b.quote));
}

/** The statements a reply names (`S1`), as their entries. A name that points at nothing is left out. */
const cited = (names: unknown, statements: readonly Statement[]): Statement[] =>
  (Array.isArray(names) ? names : []).flatMap(n => { const s = statements[Number(/^\[?S(\d+)\]?$/i.exec(String(n).trim())?.[1]) - 1]; return s ? [s] : []; });

/**
 * A whole clause that says who took a position on the change and nothing more: statement names, a verb, then words that
 * point back to the change. Anything after those words is new, so the clause is not a note.
 */
const NOTE_CLAUSE = /^S\d+(?:(?:,\s*and|,|\s+and)\s+S\d+)*\s+(?:also\s+)?(?:accepts?|agrees?(?:\s+with)?|supports?|proposes?|puts?|objects?(?:\s+to)?)\s+(?:this(?:\s+wording(?:\s+forward)?|\s+change)?|the\s+part\s+on\s+this\s+condition)[.!?]?$/;

/** A sentence that only reports who said the change: every clause of it is a note. */
const isNote = (sentence: string): boolean => sentence.split(';').every(c => NOTE_CLAUSE.test(c.trim()));

interface Quoting { straight: boolean; curly: number; single: boolean }

/** Which quotation marks are open after the character at `i`. An apostrophe inside a word opens and closes nothing. */
function quotingAt(text: string, i: number, q: Quoting): Quoting {
  const c = text[i];
  if (c === '"') return { ...q, straight: !q.straight };
  if (c === '“' || c === '”') return { ...q, curly: q.curly + (c === '“' ? 1 : -1) };
  if (c !== "'" && c !== '‘' && c !== '’') return q;
  if (c !== '’' && (i === 0 || /[\s(:]/.test(text[i - 1]))) return { ...q, single: true };
  return c !== '‘' && !/[\p{L}\p{N}]/u.test(text[i + 1] ?? '') ? { ...q, single: false } : q;
}

/** The text cut after each sentence that ends outside quotation marks. Each piece keeps the space before it. */
function sentencesOf(change: string): string[] {
  const out: string[] = [];
  let start = 0;
  let q: Quoting = { straight: false, curly: 0, single: false };
  for (let i = 0; i < change.length; i++) {
    q = quotingAt(change, i, q);
    const outside = !q.straight && q.curly <= 0 && !q.single;
    if (outside && /\s/.test(change[i]) && /[.!?]["”'’)]*$/.test(change.slice(start, i))) {
      out.push(change.slice(start, i));
      start = i;
    }
  }
  return [...out, change.slice(start)];
}

/**
 * The change without the summary's notes on who else said it (t/3878): the second reader takes a note for part of the
 * change and drops a sound one. Only whole note sentences go, never the first one and never words inside quotes, so a
 * note we are not sure of stays.
 */
function withoutNotes(change: string): string {
  return sentencesOf(change).filter((s, i) => i === 0 || !isNote(s.trim())).join('');
}

function readFix(row: Row, statements: readonly Statement[]): Omit<DraftFix, 'id'> | undefined {
  const sources = cited(row.statements, statements);
  const change = withoutNotes(text(row.change));
  if (!change || sources.length === 0) return undefined;
  const entry_ids = unique(sources.map(s => s.entry));
  const proposers = new Set(sources.map(s => s.camp));
  // An objection counts only from a statement of someone who did not propose the change.
  const objection = rows(row.objections).flatMap(o => cited([o.statement], statements).filter(s => !proposers.has(s.camp) && text(o.objection)).map(s => ({ by: s.camp, text: text(o.objection), entry_ids: [s.entry] })))[0];
  return { text: change, ai_drafted: false, entry_ids, ...(text(row.cost) ? { cost: { text: text(row.cost), entry_ids } } : {}), ...(objection ? { objection } : {}) };
}

function readReplyDraft(replies: unknown, statements: readonly Statement[]): DraftProblem['reply_draft'] {
  for (const row of rows(replies)) {
    const sources = cited(row.statements, statements);
    if (text(row.reply) && sources.length > 0) return { text: text(row.reply), does_not_answer: text(row.unanswered), entry_ids: unique(sources.map(s => s.entry)) };
  }
  return undefined;
}

/** One listed problem, or nothing: it must quote the part and at least one statement word for word. */
function readProblem(row: Row, part: DraftPart, statements: readonly Statement[]): Omit<DraftProblem, 'id'> | undefined {
  const quote = wordsIn(part.text, text(row.draft_words));
  const what = text(row.what_goes_wrong);
  const sources = rows(row.sources).flatMap(src => cited([src.statement], statements).filter(s => wordsIn(s.text, text(src.sentence))));
  if (!what || !quote || sources.length === 0) return undefined;
  const fixes = part.fixed ? [] : rows(row.changes).flatMap(c => readFix(c, statements) ?? []);
  const reply = part.fixed ? readReplyDraft(row.replies, statements) : undefined;
  return {
    title: problemTitle(what), quote, what,
    raised_by: unique(sources.map(s => s.camp)), entry_ids: unique(sources.map(s => s.entry)),
    fixes: fixes.map(f => ({ ...f, id: '' })),
    ...(text(row.to_find_out) ? { open_question: text(row.to_find_out) } : {}),
    ...(reply ? { reply_draft: reply } : {}),
  };
}

/** The camps whose latest statement still opposes the part. One that withdrew its objection is not expected in the list. */
function stillOpposed(statements: readonly Statement[]): string[] {
  const stands = new Map(statements.map(s => [s.camp, s.position]));
  return [...stands].filter(([, position]) => position !== 'none').map(([camp]) => camp);
}

/** The part with `unlisted_opposition` set from the list it now has. */
export function withUnlisted(part: DraftPart, statements: readonly Statement[]): DraftPart {
  const carried = new Set((part.problems ?? []).filter(p => !p.from_wording).flatMap(p => p.raised_by));
  const unlisted = stillOpposed(statements).filter(camp => !carried.has(camp));
  const next: DraftPart = { ...part, unlisted_opposition: unlisted };
  if (unlisted.length === 0) delete next.unlisted_opposition;
  return next;
}

interface Parsed { problems: Omit<DraftProblem, 'id'>[]; /** Logged, so it never carries words of the draft. */ fault?: string }

function parseSummary(raw: string, part: DraftPart, statements: readonly Statement[]): Parsed | undefined {
  const json = parseAIJson<Row>(raw, { privatePayload: true });
  if (!json || !Array.isArray(json.problems)) return undefined;
  const listed = rows(json.problems);
  const problems = listed.flatMap(row => readProblem(row, part, statements) ?? []);
  const carried = new Set(problems.flatMap(p => p.raised_by));
  const lost = stillOpposed(statements).filter(camp => !carried.has(camp));
  const faults = [
    ...(problems.length < listed.length ? [`${listed.length - problems.length} of ${listed.length} problems failed the checks`] : []),
    ...(lost.length > 0 ? [`no problem carries the opposition of ${lost.join(', ')}`] : []),
  ];
  return { problems, ...(faults.length > 0 ? { fault: faults.join('; ') } : {}) };
}

/** The better of two usable answers: the one that carries more opposing camps, then more problems. */
function better(a: Parsed | undefined, b: Parsed): Parsed {
  const camps = (p: Parsed): number => new Set(p.problems.flatMap(x => x.raised_by)).size;
  if (!a) return b;
  return camps(b) > camps(a) || (camps(b) === camps(a) && b.problems.length > a.problems.length) ? b : a;
}

async function askSummary(part: DraftPart, statements: Statement[], deps: SummaryDeps): Promise<Parsed | undefined> {
  const prompt = draftSummaryPrompt({ partId: part.id, part: part.text, fixed: part.fixed === true, statements: statements.map(s => ({ view: s.camp, answer: s.fromFirst && s.round > 1 ? `${s.position} (first-round answer)` : s.position, text: s.text })) });
  let best: Parsed | undefined;
  for (let attempt = 1; attempt <= ATTEMPTS && !deps.signal?.aborted; attempt++) {
    let why = 'not a JSON object with a list of problems';
    let raw: string | undefined;
    const ended = startCall(deps.record, { step: 'summary', part_id: part.id, run: part.run ?? 0, try: attempt, prompt });
    try {
      raw = await deps.ask(prompt);
      const parsed = parseSummary(raw, part, statements);
      if (parsed) {
        best = better(best, parsed);
        if (!parsed.fault) {
          await ended({ answer: raw });
          return best;
        }
        why = parsed.fault;
      }
    } catch (err) {
      // The error's name only: its message can quote the request, which holds the draft.
      why = `the AI call failed (${err instanceof Error ? err.name : 'unknown error'})`;
    }
    console.warn(`[draftTest] WARN: ${part.id} summary, attempt ${attempt}: ${why}`);
    await ended({ ...(raw === undefined ? {} : { answer: raw }), unused: why });
  }
  return best;
}

/**
 * Writes a debated part's problems and notes. A part nobody opposed gets an empty list without a call. When no usable
 * summary comes back, or it lists no problem while a viewpoint still opposes the part, `problems` stays unset, so the
 * part is never taken to have none; calling again asks again. A list that replaces an earlier one keeps what the author
 * put on each problem it still holds (`carryOver`).
 */
export async function summarizePart(test: DraftTest, partId: string, transcript: readonly TranscriptEntry[], deps: SummaryDeps): Promise<DraftTest> {
  const found = test.parts.find(p => p.id === partId);
  if (found?.state !== 'done') {
    throw new ActionableError({ goal: 'List the problems of a part', problem: found ? `${partId} has not finished its debate.` : `There is no part ${partId}.`, location: 'lib/debate/draftTest/summary.ts', nextSteps: ['Run the part first.'] });
  }
  const turns = turnsOf(found, transcript);
  const statements = statementsOf(turns);
  const opposed = statements.some(s => s.position !== 'none');
  const summary = opposed ? await askSummary(found, statements, deps) : { problems: [] };
  if (!summary) return test;
  if (summary.problems.length === 0 && stillOpposed(statements).length > 0) {
    console.warn(`[draftTest] WARN: ${partId} summary: a viewpoint still opposes the part and no listed problem passed the checks; nothing saved`);
    return test;
  }

  const notes = notesOf(turns);
  const part = withUnlisted({ ...carryOver(found, [...summary.problems, ...fromWording(notes, summary.problems)]), notes }, statements);
  delete part.checked_by;
  delete part.joined_by;
  delete part.marked_by;
  delete part.list_stale;
  const next = { ...test, parts: test.parts.map(p => (p.id === partId ? part : p)) };
  await deps.save(next);
  return next;
}
