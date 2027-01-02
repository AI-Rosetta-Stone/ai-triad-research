// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Each reader's reasons for the problems the list credits to it (t/3962): one call for each reader, after the list is
// made and checked. A reason is kept only if it rests on an idea the prompt offered or a line copied from the reader's
// own values and boundaries. Nothing here reaches another prompt. Browser-safe.

import { parseAIJson } from '../helpers.js';
import { draftSoulBlock, draftWhyPrompt, type SoulValues } from '../prompts/draftTest.js';
import type { SpeakerId } from '../types/phase.js';
import type { TranscriptEntry } from '../types/session.js';
import type { PartTurn } from './listing.js';
import { startCall } from './callLog.js';
import { joinDraft, withSectionHeading } from './parts.js';
import { ATTEMPTS, type RunPartDeps } from './runPart.js';
import type { DraftPart, DraftProblem, DraftReason, DraftReaderWhy, DraftTest, DraftWhy } from './types.js';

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

/** One entry of the reply. All fields empty means the reader no longer holds the problem, judged before any check. */
function readEntry(row: Row, offered: Offered): { why: DraftReaderWhy; untraceable: number } {
  const raw = (v: unknown): string => (v && typeof v === 'object' ? `${text((v as Row).text)}${text((v as Row).id)}` : '');
  const free = [text(row.words_take_for_granted), text(row.must_achieve)];
  if (![...KINDS.map(([slot]) => raw(row[slot])), ...free].some(Boolean)) return { why: 'dropped', untraceable: 0 };
  const why: DraftWhy = {};
  let untraceable = 0;
  for (const [slot, kind] of KINDS) {
    const reason = readReason(row[slot], kind, offered);
    if (reason === 'untraceable') untraceable += 1;
    else if (reason) why[slot] = reason;
  }
  if (free[0]) why.takes_for_granted = free[0];
  if (free[1]) why.must_achieve = free[1];
  return { why, untraceable };
}

/** The problems this reader is still to be asked about: never asked, or asked and unreadable. Wording notes have none. */
function toAsk(part: DraftPart, camp: string): DraftProblem[] {
  return (part.problems ?? []).filter(p => !p.from_wording && p.raised_by.includes(camp) && (p.why?.[camp] ?? 'unread') === 'unread');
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
    statements: statementsBy(part, camp.id, transcript), listed: mine.map(p => ({ quote: p.quote, what: p.what })),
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

/** The answers to L1 up, by position. Nothing when the run was stopped during a call. */
async function askReader(prompt: string, offered: Offered, count: number, part: DraftPart, camp: SpeakerId, deps: ReasonsDeps): Promise<(DraftReaderWhy | undefined)[] | undefined> {
  const label = `${part.id} ${camp}`;
  const answers: (DraftReaderWhy | undefined)[] = Array.from({ length: count });
  for (let attempt = 1; attempt <= ATTEMPTS && answers.includes(undefined); attempt++) {
    const sent = await sendWhy(prompt, part, camp, attempt, deps);
    if (sent === 'stopped') return undefined;
    if (!sent) continue;
    const { raw, ended } = sent;
    let untraceable = 0;
    for (const row of rows(parseAIJson<Row>(raw, { privatePayload: true })?.why)) {
      const at = Number(/^L(\d+)$/i.exec(text(row.problem))?.[1]) - 1;
      if (!(at >= 0 && at < count) || answers[at] !== undefined) continue;
      const entry = readEntry(row, offered);
      answers[at] = entry.why;
      untraceable += entry.untraceable;
    }
    const missing = answers.filter(a => a === undefined).length;
    if (missing > 0) console.warn(`[draftTest] WARN: ${label} reasons, attempt ${attempt}: ${missing} of ${count} problem(s) not answered`);
    await ended({ answer: raw, ...(missing > 0 ? { unused: `${missing} of ${count} problem(s) not answered` } : {}) });
    if (untraceable > 0) console.warn(`[draftTest] WARN: ${label} reasons: ${untraceable} reason(s) left empty, resting on nothing the prompt offered`);
  }
  return answers;
}

/** The test with this reader's answers on the problems that are still listed. */
function withAnswers(partId: string, camp: string, byProblem: ReadonlyMap<string, DraftReaderWhy>, again: boolean): (latest: DraftTest) => DraftTest {
  // An answer after an unreadable one is an ask-again even if the host did not say so.
  const mark = (p: DraftProblem): Pick<DraftProblem, 'why_asked_again'> =>
    (again || p.why?.[camp] === 'unread' ? { why_asked_again: [...new Set([...(p.why_asked_again ?? []), camp])] } : {});
  const answered = (p: DraftProblem): DraftProblem => (byProblem.has(p.id) ? { ...p, ...mark(p), why: { ...p.why, [camp]: byProblem.get(p.id)! } } : p);
  return latest => ({ ...latest, parts: latest.parts.map(p => (p.id === partId && p.problems ? { ...p, problems: p.problems.map(answered) } : p)) });
}

/**
 * Asks each reader of a finished part why it holds what the list credits to it, and saves after each. Asks only where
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
    const answers = await askReader(prompt, offered, mine.length, part, camp.id, deps);
    if (!answers) break;
    current = await deps.save(withAnswers(partId, camp.id, new Map(mine.map((p, i) => [p.id, answers[i] ?? 'unread'])), deps.again === true));
  }
  return current;
}
