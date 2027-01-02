// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Writes each change the critics proposed as exact wording the author can put in the draft (t/4030; prompt and code rules
// t/4030#9). One call per part, after its list is checked and joined. Browser-safe. Logs ids and reasons, never words.

import { parseAIJson } from '../helpers.js';
import { draftWordingPrompt, type DraftWordingChange } from '../prompts/draftTest.js';
import type { TranscriptEntry } from '../types/session.js';
import { startCall, type RecordCall } from './callLog.js';
import { proposersOf, saidBy } from './check.js';
import { sharedWords } from './listing.js';
import { ATTEMPTS } from './runPart.js';
import { turnsOf } from './summary.js';
import type { DraftFix, DraftPart, DraftProblem, DraftTest } from './types.js';

export interface WordingDeps {
  /** One AI call, to the model that runs the debate. Throws on a failed call. */
  ask: (prompt: string) => Promise<string>;
  /** That model's id, saved as who wrote the wording. */
  model: string;
  save: (test: DraftTest) => Promise<void>;
  signal?: AbortSignal;
  record?: RecordCall;
}

export interface WordingRequest {
  /** In the order the prompt numbers them from 1. */
  changes: (DraftWordingChange & { fixId: string })[];
  /** Changes not asked about: no proposer's own words were found, or the words it was made for are not in the part. */
  leftOut: string[];
}

interface Turned { camp: string; order: number; proposes: string[] }

/** The problem a change was made for: on a joined problem, the member that held it. */
const madeFor = (problem: DraftProblem, fix: DraftFix): DraftProblem | undefined =>
  (problem.joined_from ? problem.joined_from.find(m => m.fixes.some(f => f.id === fix.id)) : problem);

/** The statements behind a change. Identical changes on the same words were joined into one, so their statements count. */
function citedBy(problem: DraftProblem, fix: DraftFix, member: DraftProblem): string[] {
  const twins = (problem.joined_from ?? []).filter(m => m.quote === member.quote).flatMap(m => m.fixes.filter(f => f.text === fix.text));
  return [...new Set([fix, ...twins].flatMap(f => f.entry_ids))];
}

/** Each proposing critic's own words: from its latest proposing reply, the change closest to the listed one. */
function ownWords(entries: readonly string[], change: string, turns: ReadonlyMap<string, Turned>): DraftWordingChange['critics'] {
  const latest = new Map<string, Turned>();
  for (const turn of entries.flatMap(e => turns.get(e) ?? []).sort((a, b) => a.order - b.order)) latest.set(turn.camp, turn);
  return [...latest.values()].flatMap(({ camp, proposes }) => {
    const words = [...proposes].sort((a, b) => sharedWords(b, change) - sharedWords(a, change))[0];
    return words ? [{ camp, words }] : [];
  });
}

/** What the part's call is asked about. */
export function wordingRequest(part: DraftPart, transcript: readonly TranscriptEntry[]): WordingRequest {
  const replies = turnsOf(part, transcript);
  const said = saidBy(replies);
  const turns = new Map(replies.map(({ entry, turn }, order) => [entry.id, { camp: turn.camp, order, proposes: turn.reply!.fixes.map(f => f.change) }]));
  const out: WordingRequest = { changes: [], leftOut: [] };
  for (const problem of part.problems ?? []) {
    for (const fix of problem.fixes.filter(f => !f.ai_drafted)) {
      const member = madeFor(problem, fix);
      const critics = member && part.text.includes(member.quote)
        ? ownWords(proposersOf(citedBy(problem, fix, member), said, fix.text), fix.text, turns)
        : [];
      if (critics.length === 0) out.leftOut.push(fix.id);
      else out.changes.push({ fixId: fix.id, marked: member!.quote, what: member!.what, change: fix.text, critics });
    }
  }
  return out;
}

type Wording = Pick<DraftFix, 'replaces' | 'revised' | 'remove' | 'blanks' | 'no_wording'>;
type Row = { n?: unknown; revised?: unknown; remove?: unknown; blanks?: unknown; no_wording?: unknown };

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const brackets = (s: string): string[] => s.match(/\[[^\[\]]*\]/g) ?? [];
const LABEL = /\b[SFNXC]\d+\b/g;
/** t/4030#9: a blank names what goes there in one to five words. A longer one is as good as unlisted. */
const BLANK_WORDS = 5;
const isBlank = (b: string): boolean => /^\[[^\[\]]+\]$/.test(b) && b.slice(1, -1).trim().split(/\s+/).length <= BLANK_WORDS;

/** The same words, however they are spaced or their quote marks drawn. */
const plain = (s: string): string => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim();

/** One entry as saved, or why it is not usable. A bracket or label already in the marked words is the author's. */
function readEntry(row: Row, marked: string): { wording: Wording } | { fault: string } {
  const revised = text(row.revised);
  const replaces = marked;
  if (row.remove === true) return revised ? { fault: 'removes the words and rewrites them' } : { wording: { replaces, remove: true } };
  if (!revised) {
    const no_wording = text(row.no_wording);
    return no_wording ? { wording: { replaces, no_wording } } : { fault: 'no wording and no reason' };
  }
  if (plain(revised) === plain(marked)) return { fault: 'the wording is the marked words' };
  const blanks = (Array.isArray(row.blanks) ? row.blanks : [])
    .map((b: { blank?: unknown; decide?: unknown } | null) => ({ blank: text(b?.blank), decide: text(b?.decide) }))
    .filter(b => isBlank(b.blank) && b.decide && revised.includes(b.blank));
  if (brackets(revised).some(b => !marked.includes(b) && !blanks.some(k => k.blank === b))) return { fault: 'a blank that is not listed, or is over five words' };
  if ((revised.match(LABEL) ?? []).some(label => !marked.includes(label))) return { fault: 'the wording holds a label' };
  return { wording: { replaces, revised, ...(blanks.length > 0 ? { blanks } : {}) } };
}

/** The usable entries of one reply, by position, for those that have none yet. False: the reply can't be read. */
function readWordingReply(raw: string, changes: WordingRequest['changes'], found: Map<number, { wording: Wording } | { fault: string }>): boolean {
  const rows = parseAIJson<{ changes?: unknown }>(raw, { privatePayload: true })?.changes;
  if (!Array.isArray(rows)) return false;
  for (const row of rows as (Row | null)[]) {
    const i = typeof row?.n === 'number' ? row.n - 1 : -1;
    if (changes[i] && !found.has(i)) found.set(i, readEntry(row!, changes[i].marked));
  }
  return true;
}

/** Asks, and once more when the reply can't be read or skips a change. */
async function askWording(part: DraftPart, changes: WordingRequest['changes'], deps: WordingDeps): Promise<Map<number, { wording: Wording } | { fault: string }>> {
  const prompt = draftWordingPrompt(part.id, part.text, changes);
  const found = new Map<number, { wording: Wording } | { fault: string }>();
  for (let attempt = 1; attempt <= ATTEMPTS && found.size < changes.length && !deps.signal?.aborted; attempt++) {
    const ended = startCall(deps.record, { step: 'wording', part_id: part.id, run: part.run ?? 0, try: attempt, prompt });
    let why: string | undefined;
    let raw: string | undefined;
    try {
      raw = await deps.ask(prompt);
      if (!readWordingReply(raw, changes, found)) why = 'not the JSON object asked for';
      else if (found.size < changes.length) why = `${changes.length - found.size} of ${changes.length} changes have no entry`;
    } catch (err) {
      // The error's name only: its message can quote the request, which holds the draft.
      why = `the AI call failed (${err instanceof Error ? err.name : 'unknown error'})`;
    }
    if (why) console.warn(`[draftTest] WARN: ${part.id} wording, attempt ${attempt}: ${why}`);
    await ended({ ...(raw === undefined ? {} : { answer: raw }), ...(why ? { unused: why } : {}) });
  }
  return found;
}

/**
 * Writes one checked part's changes as wording and sets `worded_by`. A change with no usable entry keeps its description
 * alone. With no usable reply at all the test is returned unchanged, so calling again is "try again".
 */
export async function wordPart(test: DraftTest, partId: string, transcript: readonly TranscriptEntry[], deps: WordingDeps): Promise<DraftTest> {
  const part = test.parts.find(p => p.id === partId);
  if (!part?.problems || !part.checked_by || part.list_stale || part.worded_by || deps.signal?.aborted) return test;
  const { changes, leftOut } = wordingRequest(part, transcript);
  if (leftOut.length > 0) console.warn(`[draftTest] WARN: ${partId} wording: ${leftOut.join(', ')} keep their description only, with no proposer's own words found`);
  if (changes.length === 0) return test;
  const found = await askWording(part, changes, deps);
  if (found.size === 0) return test;

  const written = new Map<string, Wording>();
  for (const [i, entry] of found) {
    if ('wording' in entry) written.set(changes[i].fixId, entry.wording);
    else console.warn(`[draftTest] WARN: ${partId} wording: ${changes[i].fixId} is dropped: ${entry.fault}`);
  }
  const problems = part.problems.map(p => ({ ...p, fixes: p.fixes.map(f => ({ ...f, ...written.get(f.id) })) }));
  const next = { ...test, parts: test.parts.map(p => (p.id === partId ? { ...part, problems, worded_by: deps.model } : p)) };
  await deps.save(next);
  return next;
}
