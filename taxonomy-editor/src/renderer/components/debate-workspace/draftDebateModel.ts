// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964: the debate on a draft as the running screen and the debate page show it, read from the saved turns. No rendering.

import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { passageName } from '@lib/debate/draftTest/passageName';

export interface DraftTurn {
  id: string;
  camp: string;
  round: number;
  text: string;
  /** The reader gave no usable reply. */
  failed: boolean;
  /** First reading, no objection, nothing noted. */
  silent: boolean;
  /** t/4024: the critic's own sentence on why it has no objection. Runs saved before t/4008 have none. */
  reason?: string;
  /** The problems this turn is the first to raise. */
  raised: { number: number; problem: DraftProblem }[];
}

export interface DraftSection {
  part: DraftPart;
  /** The part's place in the draft (1-based): what every screen calls it. */
  number: number;
  /** What the screens call the passage (t/4003). */
  name: string;
  turns: DraftTurn[];
  /** Finished, and every reader's first answer was no objection: there was no debate to show. */
  quiet: boolean;
  /** Said in place of turns that were about the old wording (t/3964#32, #34). */
  instead?: string;
}

interface SavedTurn { part?: string; round: number; camp: string; failed?: string; reply?: { position?: string; why_none?: string; problems?: unknown[]; notes?: unknown[] } }

const savedTurn = (entry: TranscriptEntry): SavedTurn | undefined => entry.metadata?.draft as SavedTurn | undefined;

/** t/3982: a finished section kept a turn nothing could be used from, so its list may be short. A round nobody answered
 *  is taken off the section and asked again, so it is not counted. */
export const answersLost = (part: DraftPart, transcript: readonly TranscriptEntry[]): boolean =>
  part.state === 'done' && transcript.some(e => part.entry_ids.includes(e.id) && savedTurn(e)?.failed !== undefined);

/** t/3982: this reader gave a turn on this section that nothing could be used from, so it may have more to say. */
export const readerAnswerLost = (part: DraftPart, camp: string, transcript: readonly TranscriptEntry[]): boolean =>
  transcript.some(e => part.entry_ids.includes(e.id) && savedTurn(e)?.camp === camp && savedTurn(e)?.failed !== undefined);

/** t/3982: the section stopped because no reader's answer could be used, not because the author stopped it: its last turn
 *  failed and the run took that round off the section. */
export function stoppedUnanswered(part: DraftPart, transcript: readonly TranscriptEntry[]): boolean {
  const last = [...transcript].reverse().find(e => savedTurn(e)?.part === part.id);
  return part.state === 'stopped' && !!last && savedTurn(last)?.failed !== undefined && !part.entry_ids.includes(last.id);
}

/** Parts in agenda order, then the ones taken off it that were debated earlier. */
export function inReadingOrder(draft: DraftTest): DraftPart[] {
  const byId = new Map(draft.parts.map(p => [p.id, p]));
  const onAgenda = draft.agenda.map(id => byId.get(id)).filter((p): p is DraftPart => !!p);
  return [...onAgenda, ...draft.parts.filter(p => !draft.agenda.includes(p.id) && p.entry_ids.length > 0)];
}

/** The problems the critics raised, numbered across the draft in the list's order: the most raised first, then reading order
 *  (t/4005). Wording notes are not objections (D-333), so they have no number. */
export function numberedProblems(draft: DraftTest): { number: number; part: DraftPart; problem: DraftProblem }[] {
  return inReadingOrder(draft)
    .flatMap(part => (part.problems ?? []).filter(p => !p.from_wording).map(problem => ({ part, problem })))
    // t/4005: what can’t work as written is looked at first; within each, by how many critics raised it.
    .sort((a, b) => Number(!!b.problem.cannot_work) - Number(!!a.problem.cannot_work) || b.problem.raised_by.length - a.problem.raised_by.length)
    .map((entry, i) => ({ number: i + 1, ...entry }));
}

// The saved statement says "part"; the screens say "section".
const inSectionWords = (text: string): string => text.replace(/^(No objection to|I object to|I would accept) this part/, '$1 this passage');

function turnOf(entry: TranscriptEntry, saved: SavedTurn): DraftTurn {
  const failed = saved.failed !== undefined;
  const reply = saved.reply;
  const reason = !failed && reply?.position === 'none' ? reply.why_none?.trim() : undefined;
  return {
    ...(reason ? { reason } : {}),
    id: entry.id, camp: saved.camp, round: saved.round, failed,
    silent: !failed && saved.round === 1 && reply?.position === 'none' && !reply.problems?.length && !reply.notes?.length,
    text: failed ? 'Gave no usable answer.' : inSectionWords(entry.content),
    raised: [],
  };
}

/**
 * The running screen's sections. A changed section shows none of the old turns and no problem numbers. The one the run is on says its first
 * answer is coming; the run saves a section only with that answer, so `activity` is what says which one it is. Any other has only changed.
 */
export function runningSections(draft: DraftTest, transcript: readonly TranscriptEntry[], activity: string | null): DraftSection[] {
  const on = /^Debating part (.+)$/.exec(activity ?? '')?.[1];
  return draftSections(draft, transcript).map(section => {
    const { part, turns } = section;
    const changed = part.debated_text !== undefined && part.debated_text !== part.text;
    const restarted = part.state === 'running' && turns.length === 0 && !!part.earlier?.length;
    if (!changed && !restarted) return section;
    const coming = part.id === on || part.state === 'running';
    return { ...section, turns: [], quiet: false, instead: coming ? 'Waiting for the first answer.' : 'Changed since the critics read it.' };
  });
}

/** The saved turns behind a list of entry ids: a section's current ones, or an earlier result's. */
export function turnsOf(entryIds: readonly string[], transcript: readonly TranscriptEntry[]): DraftTurn[] {
  const entries = new Map(transcript.map(e => [e.id, e]));
  return entryIds.flatMap(id => {
    const entry = entries.get(id);
    const saved = entry && savedTurn(entry);
    return saved ? [turnOf(entry, saved)] : [];
  });
}

export function draftSections(draft: DraftTest, transcript: readonly TranscriptEntry[]): DraftSection[] {
  const numbered = numberedProblems(draft);
  return inReadingOrder(draft).map(part => {
    const turns = turnsOf(part.entry_ids, transcript);
    for (const { number, part: of, problem } of numbered) {
      if (of.id === part.id) turns.find(t => problem.entry_ids.includes(t.id))?.raised.push({ number, problem });
    }
    return { part, number: draft.parts.indexOf(part) + 1, name: passageName(draft.parts, draft.parts.indexOf(part)), turns, quiet: part.state === 'done' && turns.length > 0 && turns.every(t => t.silent) };
  });
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];
export const countWord = (n: number): string => WORDS[n] ?? String(n);

export interface PassageLine { id: string; name: string; words: string }

function progressWords({ part, turns, quiet }: DraftSection, activity: string | null): string {
  if (activity === `Listing the problems in part ${part.id}`) return 'their objections are being collected';
  if (part.state === 'running' || activity === `Debating part ${part.id}`) {
    return turns.some(t => t.round > 1) ? 'the critics are answering each other' : 'the critics are reading';
  }
  if (part.state === 'stopped') return 'stopped before the end';
  if (part.state !== 'done' || (part.debated_text !== undefined && part.debated_text !== part.text)) return 'waiting';
  return quiet ? 'read, no objections' : 'done';
}

/** t/4004: one line for each passage in the test, in the order they are read. */
export function passageProgress(draft: DraftTest, sections: readonly DraftSection[], activity: string | null): PassageLine[] {
  return draft.agenda.flatMap(id => {
    const section = sections.find(s => s.part.id === id);
    return section ? [{ id, name: section.name, words: progressWords(section, activity) }] : [];
  });
}
