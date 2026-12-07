// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// One-term AI draft for the desktop "Define this term" editor (t/1530, HLD t1524 §3.5 step 3).
// Picks the turns, asks the model, and returns a validated draft. `generate` is injected (the
// IPC handler passes embeddings.generateText), so this file has no Electron import.

import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { GLOSSARY_MAX_DEFINITION_WORDS, validateDebateGlossary } from '../../../lib/debate/debateGlossary.js';
import { buildGlossaryDraftPrompt, GLOSSARY_DRAFT_PROMPT_VERSION, type DraftTurn } from './glossaryDraftPrompt.js';
import type { GlossaryDraftRequest, GlossaryDraftResult } from './debateGlossaryTypes.js';

const MAX_TURNS = 12;
const MAX_TURN_CHARS = 4000;
const MAX_TERM_CHARS = 80;
const LOCATION = 'glossaryDraft';

export type DraftGenerate = (prompt: string, model?: string) => Promise<{ text: string; servedModel?: string }>;

interface TranscriptEntry { speaker?: unknown; content?: unknown }

function fail(problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal: 'Draft a glossary definition', problem, location: LOCATION, nextSteps });
}

/** The turns to ground the draft in: the requested ones, else the first turns that use the term. */
export function pickDraftTurns(transcript: TranscriptEntry[], term: string, requested?: number[]): DraftTurn[] {
  const toTurn = (index: number): DraftTurn => ({
    index,
    speaker: typeof transcript[index].speaker === 'string' ? (transcript[index].speaker as string) : 'unknown',
    content: String(transcript[index].content ?? '').slice(0, MAX_TURN_CHARS),
  });
  if (requested !== undefined) {
    const bad = requested.find((n) => !Number.isInteger(n) || n < 0 || n >= transcript.length);
    if (bad !== undefined) fail(`turn ${String(bad)} is not in this debate (0-${transcript.length - 1})`, ['Pick turns that exist']);
    return [...new Set(requested)].slice(0, MAX_TURNS).map(toTurn);
  }
  const needle = term.toLowerCase();
  const hits: number[] = [];
  transcript.forEach((t, i) => {
    if (hits.length < MAX_TURNS && String(t.content ?? '').toLowerCase().includes(needle)) hits.push(i);
  });
  if (hits.length === 0) fail(`no turn uses "${term}"`, ['Select the term as it appears in the transcript, or write the definition by hand']);
  return hits.map(toTurn);
}

function parseDraft(text: string, turnIndexes: Set<number>): { definition: string; source_turns: number[] } {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let obj: { definition?: unknown; source_turns?: unknown };
  try {
    obj = JSON.parse(text.slice(start, end + 1));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'glossaryDraft', level: 'warn',
      message: 'the model reply was not parseable JSON',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    return fail('the model did not return a JSON definition', ['Try again, or write the definition by hand']);
  }
  const definition = typeof obj.definition === 'string' ? obj.definition.trim() : '';
  if (!definition) fail('the model returned an empty definition', ['Try again, or write the definition by hand']);
  // The lib validator is the one rule set for definitions (length, plain text); probe it with a one-entry glossary.
  const probe = validateDebateGlossary({
    schema_version: 1, debate_id: 'probe',
    entries: [{ id: 'g-probe', term: 'probe', aliases: [], kind: 'text', definition, origin: 'admin', source_turns: [], updated_at: new Date().toISOString() }],
  });
  if (!probe.ok) fail(`the model's definition is not acceptable: ${probe.issues.map((i) => i.message).join('; ')}`, ['Try again, or write the definition by hand']);
  const cited = Array.isArray(obj.source_turns) ? obj.source_turns.filter((n): n is number => Number.isInteger(n) && turnIndexes.has(n as number)) : [];
  return { definition, source_turns: cited.length ? [...new Set(cited)].sort((a, b) => a - b) : [...turnIndexes].sort((a, b) => a - b) };
}

// TODO(t/1527): the draft runs on the default model with this module's own one-term prompt. t/1527 landed
// the full-debate runGlossaryPass but no one-term variant; switch to its usage id and prompt when it has one.
export async function draftGlossaryTerm(
  transcript: TranscriptEntry[],
  req: GlossaryDraftRequest,
  generate: DraftGenerate,
): Promise<GlossaryDraftResult> {
  const term = typeof req.term === 'string' ? req.term.trim() : '';
  if (!term || term.length > MAX_TERM_CHARS) fail(`the term must be 1-${MAX_TERM_CHARS} characters`, ['Select a shorter piece of text']);
  const turns = pickDraftTurns(transcript, term, req.turns);
  const prompt = buildGlossaryDraftPrompt(term, turns, GLOSSARY_MAX_DEFINITION_WORDS);
  const { text, servedModel } = await generate(prompt, req.model);
  const draft = parseDraft(text, new Set(turns.map((t) => t.index)));
  return { ...draft, model: servedModel ?? req.model ?? 'default', prompt_version: GLOSSARY_DRAFT_PROMPT_VERSION };
}
