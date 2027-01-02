// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The rounds of one part's debate (t/3792, design t/3792#2 and #4). No moderator: every camp answers every round.
// Everything is read back from the transcript, so a stopped part continues where it left off. Browser-safe: the host
// supplies the AI call, the camp grounding and the save. No host calls this yet (t/3806), and
// no user reaches it until the last test passes (t/3810).

import { ActionableError } from '../errors.js';
import { validateCitationsAgainstBank } from '../citationResolution.js';
import { checkFigures } from '../unsupportedFigures.js';
import { draftTurnPrompt, type DraftTurnKind, type SoulValues } from '../prompts/draftTest.js';
import type { SpeakerId } from '../types/phase.js';
import type { TranscriptEntry } from '../types/session.js';
import { joinDraft, withSectionHeading } from './parts.js';
import { startCall, type RecordCall } from './callLog.js';
import { parseDraftReply, renderStatement, type DraftReply } from './reply.js';
import { listing, type Listing, type PartTurn } from './listing.js';
import { draftPositions } from './positions.js';
import type { DraftPart, DraftResult, DraftTest } from './types.js';

export const MAX_ROUNDS = 3;
export const MAX_ROUNDS_FIXED = 2;
export const ATTEMPTS = 2;
/** The longest EARLIER PARTS block: the t/3894 test used at most 18 lines and 7,913 characters. */
export const EARLIER_MAX_LINES = 18;
export const EARLIER_MAX_CHARS = 8000;

export interface RunPartDeps {
  camps: { id: SpeakerId; viewpoint: string; soul: SoulValues }[];
  /** One AI call. Throws on a failed call. */
  /** `maxTokens` is set when the reply may run longer than a provider's default; the host keeps it within the model's limit. */
  ask: (prompt: string, camp: SpeakerId, maxTokens?: number) => Promise<string>;
  /** Whether the debaters are given taxonomy ideas: `draftUsesTaxonomy` for the model that runs them (t/3834). */
  taxonomy: boolean;
  /** The camp's taxonomy context, with its nodes chosen for how well they match `matchText`. */
  grounding: (camp: SpeakerId, matchText: string) => Promise<string>;
  /** What the camp's nodes are matched against: the part under debate, or the whole draft. The trial compares the two. */
  matchAgainst: 'part' | 'draft';
  knownTaxonomyId: (id: string) => boolean;
  newId: () => string;
  now: () => string;
  /** Called after each reply, so stopping loses nothing already said. */
  save: (test: DraftTest, added?: TranscriptEntry) => Promise<void>;
  signal?: AbortSignal;
  /** Saves each try of each call, for the author (t/3990). */
  record?: RecordCall;
  /** Stop after this many rounds, leaving an unfinished part `stopped`. The trial runs the first reading only (t/3810). */
  rounds?: number;
}

/**
 * Debates one part, or carries on a stopped one. Returns the test with that part updated and the entries added. A part
 * already done, or whose text changed, starts again and keeps its last result under `earlier`. Problems are written by the summary step (t/3793), not here.
 */
export async function runPart(test: DraftTest, partId: string, transcript: readonly TranscriptEntry[], deps: RunPartDeps): Promise<{ test: DraftTest; added: TranscriptEntry[] }> {
  const found = test.parts.find(p => p.id === partId);
  if (!found) throw new ActionableError({ goal: 'Debate a part', problem: `There is no part ${partId}.`, location: 'lib/debate/draftTest/runPart.ts', nextSteps: ['Use an id from draft_test.parts.'] });
  const resume = resumes(found);
  const part: DraftPart = { ...found, state: 'running', debated_text: found.text, debated_fixed: found.fixed === true, entry_ids: resume ? [...found.entry_ids] : [] };
  if (!resume) setAsideEarlier(part, found, transcript);
  const added: TranscriptEntry[] = [];
  const { leftOut } = earlierParts(test, partId);
  if (leftOut > 0) console.warn(`[draftTest] WARN: ${partId}: ${leftOut} line(s) from earlier parts not sent; the list is limited to what was tested (t/3911).`);
  const current = (): DraftTest => ({ ...test, parts: test.parts.map(p => (p.id === partId ? { ...part, entry_ids: [...part.entry_ids] } : p)) });
  const turns: PartTurn[] = transcript.filter(e => part.entry_ids.includes(e.id)).flatMap(e => (e.metadata?.draft ? [e.metadata.draft as PartTurn] : []));

  const [first, max] = roundsToRun(part);
  for (let round = first; round <= max; round++) {
    // Taken once per round, so the order of the camps cannot change what any of them sees (t/3792#4 term 1).
    const snapshot = listing(turns.filter(t => t.round < round));
    for (const camp of deps.camps) {
      if (turns.some(t => t.round === round && t.camp === camp.id)) continue;
      if (deps.signal?.aborted) return stop();
      const entry = await takeTurn(current(), part, camp, round, snapshot, deps);
      if (!entry) return stop();
      turns.push(entry.metadata!.draft as PartTurn);
      part.entry_ids.push(entry.id);
      added.push(entry);
      await deps.save(current(), entry);
    }
    // Nobody answered: stop, so the part is not left looking unopposed, and Continue asks those camps again.
    if (dropRoundNobodyAnswered(part, round, turns, [...transcript, ...added])) return stop();
    if (roundEnds(round, turns)) break;
    if (cutShort(round, max, deps.rounds)) return stop();
  }
  part.state = 'done';
  if (part.further_round) part.list_stale = true;
  delete part.further_round;
  await deps.save(current());
  return { test: current(), added };

  async function stop(): Promise<{ test: DraftTest; added: TranscriptEntry[] }> {
    part.state = 'stopped';
    await deps.save(current());
    return { test: current(), added };
  }
}

/** The ordinary rounds, or the single added one (`debateFurther`). */
function roundsToRun(part: DraftPart): [first: number, last: number] {
  if (part.further_round) return [part.further_round, part.further_round];
  return [1, part.fixed ? MAX_ROUNDS_FIXED : MAX_ROUNDS];
}

/** Whether the host's round limit stops a part that had rounds left. */
function cutShort(round: number, max: number, limit: number | undefined): boolean {
  return round === limit && round < max;
}

/** A stopped part continues, unless its text or its "can't change" mark differs from what was debated. */
function resumes(part: DraftPart): boolean {
  const unfinished = part.state === 'stopped' || part.state === 'running';
  return unfinished && part.debated_text === part.text && (part.debated_fixed === true) === (part.fixed === true);
}

/**
 * Starting again: the last finished result moves to the earlier list, with the text it was about, so it can still be
 * shown until the new one is saved and no answer is lost. A result with no problems is kept too (t/3962).
 */
function setAsideEarlier(part: DraftPart, before: DraftPart, transcript: readonly TranscriptEntry[]): void {
  if (before.debated_text !== undefined) part.run = (before.run ?? 0) + 1;
  if (before.problems) {
    const result: DraftResult = {
      positions: draftPositions(before, transcript),
      ...(before.unlisted_opposition ? { unlisted_opposition: before.unlisted_opposition } : {}),
      ...(before.checked_by ? { checked_by: before.checked_by } : {}),
      entry_ids: before.entry_ids,
    };
    part.earlier = [...(before.earlier ?? []), { text: before.debated_text ?? before.text, problems: before.problems, result }];
  }
  delete part.problems;
  delete part.checked_by;
  delete part.notes;
  delete part.unlisted_opposition;
  delete part.further_round;
  delete part.list_stale;
}

/** When every camp failed a round, takes those turns off the part (the transcript keeps them) and says so. */
function dropRoundNobodyAnswered(part: DraftPart, round: number, turns: readonly PartTurn[], entries: readonly TranscriptEntry[]): boolean {
  if (turns.some(t => t.round === round && t.reply)) return false;
  const failed = new Set(entries.filter(e => (e.metadata?.draft as PartTurn | undefined)?.round === round).map(e => e.id));
  part.entry_ids = part.entry_ids.filter(id => !failed.has(id));
  console.warn(`[draftTest] WARN: ${part.id} round ${round}: no camp gave a usable reply; the part is stopped, not done.`);
  return true;
}

/**
 * Whether the debate of a part is over after `round`: everyone passed in round 1, or a later round added nothing. A
 * failed reply is not a pass and not silence, so it never ends a part early (t/3792#4 term 3). A round-0 turn is a
 * change the command-line run planted (t/3854); it has not been answered, so the first reading does not end the part.
 */
export function roundEnds(round: number, turns: readonly PartTurn[]): boolean {
  const these = turns.filter(t => t.round === round);
  if (these.some(t => !t.reply)) return false;
  if (round === 1) return these.every(t => t.reply!.position === 'none') && !turns.some(t => t.round === 0);
  const before = listing(turns.filter(t => t.round < round));
  const after = listing(turns.filter(t => t.round <= round));
  return after.problems.length === before.problems.length && after.fixes.length === before.fixes.length;
}

/** What a reply may cite: a known node, or an id the prompt offered (policy actions are `pol-*`, not nodes; t/3892).
 *  With no ideas given every id passes the check, and `replyEntry` drops them all. */
function citable(deps: RunPartDeps, offered: string): (id: string) => boolean {
  return deps.taxonomy ? id => deps.knownTaxonomyId(id) || offered.includes(`[${id}]`) : () => true;
}

/** One camp's turn: ask, check, retry once. Nothing when the run was stopped during the call. */
async function takeTurn(test: DraftTest, part: DraftPart, camp: RunPartDeps['camps'][number], round: number, list: Listing, deps: RunPartDeps): Promise<TranscriptEntry | undefined> {
  const kind: DraftTurnKind = round === 1 ? (part.fixed ? 'firstFixed' : 'first') : (part.fixed ? 'laterFixed' : 'later');
  const draft = joinDraft(test.parts);
  const grounding = await ideasFor(camp.id, deps, () => (deps.matchAgainst === 'draft' ? draft : withSectionHeading(test.parts, part.id)));
  const prompt = draftTurnPrompt({ kind, partId: part.id, viewpoint: camp.viewpoint, soul: camp.soul, draft, part: part.text, grounding, earlier: earlierParts(test, part.id).text, list: round === 1 ? undefined : list.text(part.fixed === true) });
  const others = (items: { id: string; by: string }[]): string[] => items.filter(i => i.by !== camp.id).map(i => i.id);
  const context = { kind, part: part.text, toJudge: round === 1 ? [] : others(part.fixed ? list.problems : list.fixes), problemIds: list.problems.map(p => p.id), ownIds: list.problems.filter(p => p.by === camp.id).map(p => p.id), knownTaxonomyId: citable(deps, grounding) };

  let why = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    let raw: string;
    const ended = startCall(deps.record, { step: 'turn', part_id: part.id, run: part.run ?? 0, round, camp: camp.id, try: attempt, prompt });
    try {
      raw = await deps.ask(prompt, camp.id);
    } catch (err) {
      if (deps.signal?.aborted) {
        await ended({ unused: 'stopped during the call' });
        console.warn(`[draftTest] WARN: ${part.id} round ${round} ${camp.id}: stopped during the call; no reply saved.`);
        return undefined;
      }
      // The error's name only: its message can quote the request, which holds the draft.
      why = `the AI call failed (${err instanceof Error ? err.name : 'unknown error'})`;
      console.warn(`[draftTest] WARN: ${part.id} round ${round} ${camp.id}, attempt ${attempt}: ${why}`);
      await ended({ unused: why });
      continue;
    }
    const parsed = parseDraftReply(raw, context);
    if ('reply' in parsed) {
      const entry = replyEntry(part.id, round, camp.id, parsed.reply, list, [draft, grounding], deps);
      await ended({ answer: raw, entry_id: entry.id });
      return entry;
    }
    why = parsed.fault;
    await ended({ answer: raw, unused: why });
    console.warn(`[draftTest] WARN: ${part.id} round ${round} ${camp.id}, attempt ${attempt}: reply not used: ${why} (${raw.length} characters)`);
  }
  return {
    id: deps.newId(), timestamp: deps.now(), type: 'system', speaker: 'system', taxonomy_refs: [],
    content: `${camp.id} gave no usable reply in round ${round}.`,
    metadata: { draft: { part: part.id, round, camp: camp.id, failed: why } satisfies PartTurn },
  };
}

/** The camp's taxonomy block. Without it no node is selected or embedded at all (t/3834). */
function ideasFor(camp: SpeakerId, deps: RunPartDeps, matchText: () => string): Promise<string> {
  return deps.taxonomy ? deps.grounding(camp, matchText()) : Promise.resolve('');
}

function replyEntry(partId: string, round: number, camp: SpeakerId, parsed: DraftReply, list: Listing, given: string[], deps: RunPartDeps): TranscriptEntry {
  const reply = deps.taxonomy ? parsed : { ...parsed, taxonomy_ids: [] };
  if (!deps.taxonomy && parsed.taxonomy_ids.length > 0) {
    // The count only: an invented id can hold words of the draft.
    console.warn(`[draftTest] WARN: ${partId} round ${round} ${camp}: dropped ${parsed.taxonomy_ids.length} taxonomy id(s) cited with no taxonomy ideas given.`);
  }
  // A later round may add nothing; the turn is still saved, so it is not asked again, but never as an empty statement.
  const content = renderStatement(reply, list.words) || 'Nothing to add.';
  const citations = validateCitationsAgainstBank(content, []).filter(c => !given.some(g => g.includes(c.citation)));
  const figures = checkFigures(content, given).unsupported;
  return {
    id: deps.newId(), timestamp: deps.now(), type: 'statement', speaker: camp, content,
    taxonomy_refs: reply.taxonomy_ids.filter(id => !id.startsWith('pol-')).map(node_id => ({ node_id, relevance: '' })),
    ...(reply.taxonomy_ids.some(id => id.startsWith('pol-')) ? { policy_refs: reply.taxonomy_ids.filter(id => id.startsWith('pol-')) } : {}),
    metadata: {
      draft: { part: partId, round, camp, reply, matched: deps.matchAgainst, ideas_given: deps.taxonomy } satisfies PartTurn,
      ...(citations.length > 0 ? { citation_warnings: citations } : {}),
      ...(figures.length > 0 ? { unsupported_figures: figures } : {}),
    },
  };
}

/**
 * What earlier parts on the agenda raised, in code (no AI call). Nothing the author typed is read. No more is sent
 * than was tested (t/3911): whole lines, taken from the nearest parts backwards until the next one does not fit,
 * and printed in agenda order. `leftOut` is how many earlier lines were not sent.
 */
export function earlierParts(test: DraftTest, partId: string): { text: string; leftOut: number } {
  const before = test.agenda.slice(0, Math.max(0, test.agenda.indexOf(partId)));
  const lines = before.flatMap(id => {
    const part = test.parts.find(p => p.id === id);
    return (part?.problems ?? []).map(p => `${part!.title}: ${p.what}${p.fixes.map(f => ` Proposed change: ${f.text}`).join('')}`);
  });
  let first = lines.length;
  let size = -1; // the joining newline is not counted before the first line taken
  while (first > 0 && lines.length - first < EARLIER_MAX_LINES && size + 1 + lines[first - 1].length <= EARLIER_MAX_CHARS) {
    size += 1 + lines[--first].length;
  }
  return { text: lines.slice(first).join('\n'), leftOut: first };
}
