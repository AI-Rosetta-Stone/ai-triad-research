// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Each reader's answer to every listed problem, with its reasons (t/3962, t/3995): one call for each reader, after the
// list is made and checked. A reason is kept only if it rests on an idea the prompt offered or a line copied from the
// reader's own values and boundaries. Nothing here reaches another prompt. Browser-safe.

import { parseAIJson } from '../helpers.js';
import { draftSoulBlock, draftWhyPrompt, type SoulValues } from '../prompts/draftTest.js';
import type { SpeakerId } from '../types/phase.js';
import type { TranscriptEntry } from '../types/session.js';
import type { PartTurn } from './listing.js';
import { startCall } from './callLog.js';
import { joinDraft, withSectionHeading } from './parts.js';
import { ATTEMPTS, type RunPartDeps } from './runPart.js';
import type { DraftPart, DraftProblem, DraftReason, DraftReaderWhy, DraftStand, DraftTest, DraftWhy } from './types.js';

export interface ReasonsDeps extends Pick<RunPartDeps, 'camps' | 'grounding' | 'taxonomy' | 'matchAgainst' | 'signal' | 'record'> {
  /** One AI call, to the model that runs the debate. Throws on a failed call. */
  ask: (prompt: string, camp: SpeakerId) => Promise<string>;
  /**
   * Saves one reader's reasons. The host applies `change` to the test as it is now, so what the author typed during the
   * call is kept, and returns the result.
   */
  save: (change: (latest: DraftTest) => DraftTest) => Promise<DraftTest>;
  /** Set when this is not the call that follows the debate, so the reasons are marked for counting (t/3962#17). */
  again?: boolean;
}

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((x): x is Row => !!x && typeof x === 'object') : []);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

const KINDS = [['belief', 'beliefs'], ['desire', 'desires'], ['intention', 'intentions']] as const;
const TAXONOMY_ID = /^[a-z]+-(?:(?:beliefs|desires|intentions)-)?\d+$/;
/** A copied line must be at least this long, as in the t/3952 scoring. */
const MIN_LINE = 20;
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

interface Offered { ideas: string; soul: string }

/** The slot, or nothing when it is empty or does not rest on something offered. */
function readReason(slot: unknown, kind: string, offered: Offered): DraftReason | 'untraceable' | undefined {
  const row = (slot && typeof slot === 'object' ? slot : {}) as Row;
  const said = text(row.text);
  const on = text(row.id).replace(/^\[|\]$/g, '');
  if (!said && !on) return undefined;
  if (!said || !on) return 'untraceable';
  if (TAXONOMY_ID.test(on)) return on.includes(`-${kind}-`) && offered.ideas.includes(`[${on}]`) ? { text: said, idea: on } : 'untraceable';
  const line = squash(on).replace(/^[ ."']+|[ ."']+$/g, '');
  return line.length >= MIN_LINE && offered.soul.includes(line) ? { text: said, line: on } : 'untraceable';
}

/** One reader's answer on one problem. No `why`: a reader that didn't raise it and doesn't hold it. */
interface Answered { stand: DraftStand; why?: DraftWhy | 'dropped' }

const STANDS: readonly string[] = ['objection', 'condition', 'none'];

/** The reader doesn't hold it: its own problem is dropped, another's is simply not joined. */
const notHeld = (yours: boolean): Answered => ({ stand: 'none', ...(yours ? { why: 'dropped' as const } : {}) });

/** One entry of the reply, or nothing when it gives no usable answer. */
function readEntry(row: Row, offered: Offered, yours: boolean): { answered: Answered; untraceable: number; bare?: true } | undefined {
  const stand = text(row.stand).toLowerCase();
  if (!STANDS.includes(stand)) return undefined;
  const raw = (v: unknown): string => (v && typeof v === 'object' ? `${text((v as Row).text)}${text((v as Row).id)}` : '');
  const free = [text(row.words_take_for_granted), text(row.must_achieve)];
  const blank = ![...KINDS.map(([slot]) => raw(row[slot])), ...free].some(Boolean);
  // Joining a problem with no reason at all is not shown as agreement.
  if (stand === 'none') return { answered: notHeld(yours), untraceable: 0 };
  if (blank && !yours) return { answered: notHeld(yours), untraceable: 0, bare: true };
  const why: DraftWhy = {};
  let untraceable = 0;
  for (const [slot, kind] of KINDS) {
    const reason = readReason(row[slot], kind, offered);
    if (reason === 'untraceable') untraceable += 1;
    else if (reason) why[slot] = reason;
  }
  if (free[0]) why.takes_for_granted = free[0];
  if (free[1]) why.must_achieve = free[1];
  return { answered: { stand: stand as DraftStand, why }, untraceable };
}

/**
 * The problems this reader is still to be asked about: never asked, or asked and unreadable. Wording notes have none.
 * Reasons saved before `stand` existed count as asked.
 */
function toAsk(part: DraftPart, camp: string): DraftProblem[] {
  return (part.problems ?? []).filter(p => !p.from_wording && p.stand?.[camp] === undefined && (p.why?.[camp] ?? 'unread') === 'unread');
}

function statementsBy(part: DraftPart, camp: string, transcript: readonly TranscriptEntry[]): { round: number; text: string }[] {
  return transcript.filter(e => part.entry_ids.includes(e.id) && e.type === 'statement' && e.speaker === camp)
    .flatMap(e => { const turn = e.metadata?.draft as PartTurn | undefined; return turn ? [{ round: turn.round, text: e.content }] : []; });
}

/** The prompt shows the words that were debated, even if the author has changed them since. */
async function promptFor(test: DraftTest, part: DraftPart, camp: RunPartDeps['camps'][number], mine: DraftProblem[], transcript: readonly TranscriptEntry[], deps: ReasonsDeps): Promise<{ prompt: string; offered: Offered }> {
  const debated = part.debated_text ?? part.text;
  const parts = test.parts.map(p => (p.id === part.id ? { ...p, text: debated } : p));
  const draft = joinDraft(parts);
  const grounding = deps.taxonomy ? await deps.grounding(camp.id, deps.matchAgainst === 'draft' ? draft : withSectionHeading(parts, part.id)) : '';
  const soul: SoulValues = camp.soul;
  const prompt = draftWhyPrompt({
    partId: part.id, viewpoint: camp.viewpoint, soul, grounding, draft, part: debated,
    statements: statementsBy(part, camp.id, transcript), listed: mine.map(p => ({ quote: p.quote, what: p.what, yours: p.raised_by.includes(camp.id) })),
  });
  return { prompt, offered: { ideas: grounding, soul: squash(draftSoulBlock(soul)) } };
}

interface Sent { raw: string; ended: ReturnType<typeof startCall> }

/** One try: the answer and the record still to be closed, or nothing when the call failed or the run was stopped. */
async function sendWhy(prompt: string, part: DraftPart, camp: SpeakerId, attempt: number, deps: ReasonsDeps): Promise<Sent | 'stopped' | undefined> {
  const label = `${part.id} ${camp}`;
  const ended = startCall(deps.record, { step: 'why', part_id: part.id, run: part.run ?? 0, camp, try: attempt, prompt });
  try {
    return { raw: await deps.ask(prompt, camp), ended };
  } catch (err) {
    // The error's name only: its message can quote the request, which holds the draft.
    const why = `the AI call failed (${err instanceof Error ? err.name : 'unknown error'})`;
    const stopped = deps.signal?.aborted === true;
    await ended({ unused: stopped ? 'stopped during the call' : why });
    console.warn(stopped ? `[draftTest] WARN: ${label} reasons: stopped during the call; none saved` : `[draftTest] WARN: ${label} reasons, attempt ${attempt}: ${why}`);
    return stopped ? 'stopped' : undefined;
  }
}

/** Fills the answers still open from one reply, and counts what was left out of them. */
function takeRows(raw: string, answers: (Answered | undefined)[], offered: Offered, yours: readonly boolean[]): { untraceable: number; bare: number } {
  let untraceable = 0;
  let bare = 0;
  for (const row of rows(parseAIJson<Row>(raw, { privatePayload: true })?.why)) {
    const at = Number(/^L(\d+)$/i.exec(text(row.problem))?.[1]) - 1;
    if (!(at >= 0 && at < answers.length) || answers[at] !== undefined) continue;
    const entry = readEntry(row, offered, yours[at]);
    if (!entry) continue;
    answers[at] = entry.answered;
    untraceable += entry.untraceable;
    if (entry.bare) bare += 1;
  }
  return { untraceable, bare };
}

/** The answers to L1 up, by position; `yours` says which the reader raised. Nothing when the run was stopped during a call. */
async function askReader(prompt: string, offered: Offered, yours: readonly boolean[], part: DraftPart, camp: SpeakerId, deps: ReasonsDeps): Promise<(Answered | undefined)[] | undefined> {
  const label = `${part.id} ${camp}`;
  const count = yours.length;
  const answers: (Answered | undefined)[] = Array.from({ length: count });
  for (let attempt = 1; attempt <= ATTEMPTS && answers.includes(undefined); attempt++) {
    const sent = await sendWhy(prompt, part, camp, attempt, deps);
    if (sent === 'stopped') return undefined;
    if (!sent) continue;
    const { raw, ended } = sent;
    const { untraceable, bare } = takeRows(raw, answers, offered, yours);
    const missing = answers.filter(a => a === undefined).length;
    if (missing > 0) console.warn(`[draftTest] WARN: ${label} reasons, attempt ${attempt}: ${missing} of ${count} problem(s) not answered`);
    await ended({ answer: raw, ...(missing > 0 ? { unused: `${missing} of ${count} problem(s) not answered` } : {}) });
    if (bare > 0) console.warn(`[draftTest] WARN: ${label} reasons: ${bare} agreement(s) with another reader's problem gave no reason; saved as none`);
    if (untraceable > 0) console.warn(`[draftTest] WARN: ${label} reasons: ${untraceable} reason(s) left empty, resting on nothing the prompt offered`);
  }
  return answers;
}

/** The problem with this reader's answer on it. No answer is saved as 'unread', never as 'none'. */
function withAnswer(p: DraftProblem, camp: string, answered: Answered | undefined, again: boolean): DraftProblem {
  // An answer after an unreadable one is an ask-again even if the host did not say so.
  const mark = again || p.why?.[camp] === 'unread' ? { why_asked_again: [...new Set([...(p.why_asked_again ?? []), camp])] } : {};
  const { [camp]: _before, ...others } = p.why ?? {};
  const why: DraftReaderWhy | undefined = answered ? answered.why : 'unread';
  return {
    ...p, ...mark,
    why: why === undefined ? others : { ...others, [camp]: why },
    ...(answered ? { stand: { ...p.stand, [camp]: answered.stand } } : {}),
  };
}

/** The test with this reader's answers on the problems that are still listed. */
function withAnswers(partId: string, camp: string, byProblem: ReadonlyMap<string, Answered | undefined>, again: boolean): (latest: DraftTest) => DraftTest {
  const answered = (p: DraftProblem): DraftProblem => (byProblem.has(p.id) ? withAnswer(p, camp, byProblem.get(p.id), again) : p);
  return latest => ({ ...latest, parts: latest.parts.map(p => (p.id === partId && p.problems ? { ...p, problems: p.problems.map(answered) } : p)) });
}

/**
 * Asks each reader of a finished part about every listed problem, and saves after each. Asks only where
 * there is no answer or it was unreadable, so calling again is "try again". A part with no current list is left alone.
 */
export async function askReasons(test: DraftTest, partId: string, transcript: readonly TranscriptEntry[], deps: ReasonsDeps): Promise<DraftTest> {
  let current = test;
  for (const camp of deps.camps) {
    const part = current.parts.find(p => p.id === partId);
    if (!part || part.state !== 'done' || part.list_stale || deps.signal?.aborted) break;
    const mine = toAsk(part, camp.id);
    if (mine.length === 0) continue;
    const { prompt, offered } = await promptFor(current, part, camp, mine, transcript, deps);
    const answers = await askReader(prompt, offered, mine.map(p => p.raised_by.includes(camp.id)), part, camp.id, deps);
    if (!answers) break;
    current = await deps.save(withAnswers(partId, camp.id, new Map(mine.map((p, i) => [p.id, answers[i]])), deps.again === true));
  }
  return current;
}
