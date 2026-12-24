// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The glossary pass (t/1524, t/1527; HLD §3.4). After the synthesis it asks the model for the names the
 * debaters coined, validates each entry with the one glossary validator, and returns the generated layer
 * (`session.glossary`). Modelled on runMissingArgumentsPass: a failure logs a WARN and returns undefined; it
 * never fails the synthesis. A regenerated synthesis replaces only `session.glossary`, never the admin file
 * (condition 8). Pure of I/O: the model call is injected.
 */

import type { TranscriptEntry } from './types.js';
import {
  glossaryEntryId, uniqueGlossaryId, validateDebateGlossary,
  type DebateGlossary, type DebateGlossaryEntry,
} from './debateGlossary.js';
import { glossaryPrompt, glossaryTermDraftPrompt, GLOSSARY_PROMPT_VERSION, GLOSSARY_PASS_MAX_TERMS } from './prompts/glossary.js';
import { parseJsonRobust } from './helpers.js';
import { quotedTopicPhrases, emptyRetryHint } from './glossaryTopicRetry.js';
import { ActionableError } from './errors.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

/**
 * What one model call returns: the text, or the text plus the model that actually served it (the provider-reported id).
 * The served model is recorded on each entry; a caller that cannot tell passes a plain string and the configured model is used.
 */
export type GlossaryGenerateResult = string | { text: string; model?: string };

function unwrapGenerated(r: GlossaryGenerateResult): { text: string; model?: string } {
  return typeof r === 'string' ? { text: r } : r;
}

export interface GlossaryPassInput {
  debateId: string;
  topic: string;
  /** True for a topic other than the built-in AI one: the prompt's examples then name no subject (t/3132). */
  otherTopic?: boolean;
  transcript: readonly TranscriptEntry[];
  model: string;
  /** One model call: prompt in, raw text (or text plus the serving model) out. */
  generate: (prompt: string) => Promise<GlossaryGenerateResult>;
  /**
   * Optional: true when a term (or alias) names a registry entity, so it is not a coined name. A matching
   * term is dropped with a WARN. Not wired to a registry in the engine yet (t/1527, CL note).
   */
  isKnownEntity?: (term: string) => boolean;
  /** Logs a WARN (the pipeline's ctx.warn). */
  warn: (operation: string, error: unknown, recovery: string) => void;
  /** Optional: receives the one count line per run ('glossary pass: N proposed, M kept'), for a console that the flight recorder does not reach (t/1720). */
  info?: (message: string) => void;
  now?: () => string;
}

/** One `[turn N] speaker (type): text` block per entry, so the model can cite turn numbers. */
export function numberTranscript(transcript: readonly TranscriptEntry[]): string {
  return transcript
    .map((e, i) => `[turn ${i}] ${e.speaker} (${e.type}): ${e.content}`)
    .join('\n\n');
}

interface RawTerm {
  term?: unknown;
  aliases?: unknown;
  definition?: unknown;
  source_turns?: unknown;
  first_turn?: unknown;
}

function toEntry(raw: RawTerm, id: string, model: string, at: string): DebateGlossaryEntry {
  const aliases = Array.isArray(raw.aliases) ? raw.aliases.filter((a): a is string => typeof a === 'string').slice(0, 10) : [];
  return {
    id,
    term: typeof raw.term === 'string' ? raw.term.trim() : '',
    aliases,
    kind: 'text',
    definition: typeof raw.definition === 'string' ? raw.definition.trim() : undefined,
    origin: 'ai',
    source_turns: Array.isArray(raw.source_turns) ? (raw.source_turns as number[]) : [],
    ...(typeof raw.first_turn === 'number' ? { first_turn: raw.first_turn } : {}),
    model,
    prompt_version: GLOSSARY_PROMPT_VERSION,
    updated_at: at,
  };
}

export const squash = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ');

/** Does `surface` appear verbatim (case-insensitive) in `haystack`? */
export function appearsIn(surface: string, haystack: string): boolean {
  const needle = squash(surface.trim());
  return needle !== '' && haystack.includes(needle);
}

/**
 * Code check on a model-built entry (CL, t/1527): the term or an alias must appear verbatim in at least one
 * turn of the WHOLE transcript. source_turns names the turns the definition's content comes from, which may
 * differ from the turns that use the name, so the cited turns are not required to contain it. first_turn becomes
 * the earliest turn where the term or an alias appears. Returns the reason to drop, or undefined.
 */
export function checkGrounding(entry: DebateGlossaryEntry, turns: readonly string[]): string | undefined {
  const surfaces = [entry.term, ...entry.aliases];
  const first = turns.findIndex(t => surfaces.some(s => appearsIn(s, t)));
  if (first < 0) return 'neither the term nor an alias appears verbatim in any turn of the transcript';
  entry.first_turn = first;
  return undefined;
}

type Warn = GlossaryPassInput['warn'];

/** Parse the model output into raw terms. Throws an ActionableError when there is no "terms" list. */
function parseTerms(text: string): RawTerm[] {
  const parsed = parseJsonRobust(text) as { terms?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.terms)) {
    throw new ActionableError({
      goal: 'Build the debate glossary',
      problem: `The glossary pass returned no "terms" list (${String(text).length} characters of output)`,
      location: 'glossaryPass.parseTerms',
      nextSteps: ['Check the glossary prompt and the model output', 'The debate keeps its synthesis and has no generated glossary'],
    });
  }
  return parsed.terms as RawTerm[];
}

/** Drop entries that name a registry entity or are not grounded in their cited turns, with a WARN each. */
function dropUngrounded(entries: DebateGlossaryEntry[], transcript: readonly TranscriptEntry[], input: GlossaryPassInput): DebateGlossaryEntry[] {
  const turns = transcript.map(e => squash(String(e.content ?? '')));
  return entries.filter(e => {
    const known = input.isKnownEntity?.bind(null);
    const reason = known && [e.term, ...e.aliases].some(t => known(t))
      ? 'it names a registry entity, not a name coined in the debate'
      : checkGrounding(e, turns);
    if (reason) input.warn('Glossary pass', `Dropped "${e.term}": ${reason}`, 'The term is left out; the rest of the glossary is kept');
    return !reason;
  });
}

/** Validate; drop each failing entry with a WARN naming why, and retry. Undefined when nothing is left. */
function validateDroppingBad(entries: DebateGlossaryEntry[], debateId: string, transcriptLength: number, warn: Warn): DebateGlossary | undefined {
  let current = entries;
  for (let round = 0; round < 3 && current.length > 0; round++) {
    const result = validateDebateGlossary({ schema_version: 1, debate_id: debateId, entries: current }, { transcriptLength });
    if (result.ok) return result.glossary;
    const bad = new Set<number>();
    for (const issue of result.issues) {
      const m = /^entries\[(\d+)\]/.exec(issue.field);
      if (m) bad.add(Number(m[1]));
    }
    if (bad.size === 0) {
      throw new ActionableError({
        goal: 'Build the debate glossary',
        problem: `Glossary failed validation: ${result.issues.map(i => `${i.field || 'glossary'}: ${i.message}`).join('; ')}`,
        location: 'glossaryPass.validateDroppingBad',
        nextSteps: ['The debate keeps its synthesis and has no generated glossary'],
      });
    }
    for (const i of bad) {
      const why = result.issues.filter(x => x.field.startsWith(`entries[${i}]`)).map(x => `${x.field}: ${x.message}`).join('; ');
      warn('Glossary pass', `Dropped "${current[i]?.term ?? '?'}": ${why}`, 'The term is left out; the rest of the glossary is kept');
    }
    current = current.filter((_, i) => !bad.has(i));
  }
  return undefined;
}

/** t/1664: one line per run, so 'the model proposed 0 terms' is told apart from a pass that never ran (t/1637). To the flight recorder, and to input.info when the caller has a console (t/1720). */
function reportCount(input: GlossaryPassInput, proposed: number, kept: number, retried: boolean): void {
  const message = `glossary pass: ${proposed} proposed, ${kept} kept${retried ? ' (asked again with the quoted topic phrases)' : ''}`;
  getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'debate-engine', level: 'info', debate_id: input.debateId, message, data: { proposed, kept, retried } });
  input.info?.(message);
}

/**
 * One ask, and a second only when the first reply is an empty list while the topic quotes phrases the transcript uses
 * (t/1720: the same prompt gave 5 terms once and none the next time). The second ask names those phrases; a failure of either call
 * propagates to the caller, as before.
 */
async function askForTerms(input: GlossaryPassInput): Promise<{ terms: RawTerm[]; model?: string; retried: boolean }> {
  const prompt = glossaryPrompt(input.topic, numberTranscript(input.transcript), input.transcript.length - 1, input.otherTopic);
  const first = unwrapGenerated(await input.generate(prompt));
  const terms = parseTerms(first.text);
  if (terms.length > 0) return { terms, model: first.model, retried: false };
  const phrases = quotedTopicPhrases(input.topic, input.transcript.map(e => String(e.content ?? '')));
  if (phrases.length === 0) return { terms, model: first.model, retried: false };
  input.warn('Glossary pass', 'The first reply was an empty list although the topic quotes phrases the debate uses', `Asking once more with the quoted phrases: ${phrases.join(', ')}`);
  const second = unwrapGenerated(await input.generate(prompt + emptyRetryHint(phrases)));
  return { terms: parseTerms(second.text), model: second.model ?? first.model, retried: true };
}

/**
 * Run the pass. Returns the generated glossary, or undefined when the transcript is empty, the model call
 * or its JSON fails, or no entry survives. Every drop and failure logs a WARN.
 */
export async function runGlossaryPass(input: GlossaryPassInput): Promise<DebateGlossary | undefined> {
  const { transcript, warn } = input;
  if (transcript.length === 0) {
    // t/1664: an empty transcript is not a working pass that found nothing; say so.
    warn('Glossary pass', 'The transcript is empty', 'The pass was skipped; the debate has no generated glossary');
    return undefined;
  }
  try {
    const asked = await askForTerms(input);
    const servedModel = asked.model ?? input.model;
    const terms = asked.terms;
    const at = (input.now ?? (() => new Date().toISOString()))();
    const used = new Set<string>();
    const built = terms.slice(0, GLOSSARY_PASS_MAX_TERMS)
      .map(raw => toEntry(raw ?? {}, uniqueGlossaryId(String((raw ?? {}).term ?? 'term'), used), servedModel, at));
    const glossary = validateDroppingBad(dropUngrounded(built, transcript, input), input.debateId, transcript.length, warn);
    if (!glossary && terms.length > 0) warn('Glossary pass', 'No term survived validation', 'The debate has no generated glossary');
    reportCount(input, terms.length, glossary?.entries.length ?? 0, asked.retried);
    return glossary;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: input.debateId, message: 'Glossary pass failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    warn('Glossary pass', err, 'Non-critical — the synthesis is unaffected and the debate has no generated glossary');
    return undefined;
  }
}

export interface DraftGlossaryTermInput {
  /** The whole transcript; turn numbers in the result index into it. */
  transcript: readonly TranscriptEntry[];
  /** The synthesis text the term may have been selected from (may be empty). */
  synthesis?: string;
  /** The term as the admin selected it. */
  term: string;
  /** Turns the admin pointed at (optional). */
  turnHint?: readonly number[];
  topic?: string;
  model: string;
  /** One model call: prompt in, raw text (or text plus the serving model) out. Its errors propagate to the caller. */
  generate: (prompt: string) => Promise<GlossaryGenerateResult>;
  warn: (operation: string, error: unknown, recovery: string) => void;
}

export interface DraftGlossaryTermResult {
  definition: string;
  source_turns: number[];
  model: string;
  prompt_version: string;
}

/** The model's draft, checked: the definition and cited turns, or the reason to refuse it. */
function checkDraft(term: string, raw: unknown, transcriptLength: number): { definition: string; source_turns: number[] } | string {
  const parsed = raw as { definition?: unknown; source_turns?: unknown } | null;
  const definition = typeof parsed?.definition === 'string' ? parsed.definition.trim() : '';
  if (definition === '') return 'the model could not define it from the debate';
  const source_turns = Array.isArray(parsed?.source_turns) ? (parsed.source_turns as number[]) : [];
  const probe = validateDebateGlossary({
    schema_version: 1, debate_id: 'draft',
    entries: [{ id: glossaryEntryId(term), term, aliases: [], kind: 'text', definition, origin: 'admin', drafted_by_ai: true, source_turns, updated_at: new Date().toISOString() }],
  }, { transcriptLength });
  if (!probe.ok) return 'the draft failed validation: ' + probe.issues.map(i => i.field + ': ' + i.message).join('; ');
  if (source_turns.length === 0) return 'the draft cites no turn';
  return { definition, source_turns };
}

/**
 * Draft a definition for ONE term (HLD §3.5 step 3). The one draft implementation for the desktop and the
 * server: same usage id (synthesis.glossary), same grounding rules, same validator. Returns undefined, with
 * a WARN, when the term is not in the transcript or synthesis, the model's answer is not parseable JSON, the model
 * says it cannot define it, or the draft fails validation (definition at most 60 plain words, source_turns integers
 * inside the transcript, at least one). An error from `generate` itself (a BYOK key problem, a 402 billing failure, no
 * key) is NOT swallowed: it propagates as thrown so the caller can show it (TL, t/1524#26).
 */
export async function draftGlossaryTerm(input: DraftGlossaryTermInput): Promise<DraftGlossaryTermResult | undefined> {
  const { transcript, warn } = input;
  const term = input.term.trim();
  const fail = (why: string): undefined => { warn('Glossary draft', `"${term}": ${why}`, 'No draft; the admin can write the definition'); return undefined; };
  if (term === '' || transcript.length === 0) return fail('no term or no transcript');
  const turns = transcript.map(e => squash(String(e.content ?? '')));
  const inSynthesis = appearsIn(term, squash(input.synthesis ?? ''));
  if (!inSynthesis && !turns.some(t => appearsIn(term, t))) return fail('the term does not appear in any turn or in the synthesis');
  const prompt = glossaryTermDraftPrompt(term, numberTranscript(transcript), transcript.length - 1, input.synthesis ?? '', input.turnHint ?? []);
  const generated = unwrapGenerated(await input.generate(prompt)); // errors propagate (BYOK, 402, no key)
  let parsed: unknown;
  try {
    parsed = parseJsonRobust(generated.text);
  } catch (err) {
    warn('Glossary draft', err, 'No draft; the admin can write the definition');
    return undefined;
  }
  const checked = checkDraft(term, parsed, transcript.length);
  if (typeof checked === 'string') return fail(checked);
  return { ...checked, model: generated.model ?? input.model, prompt_version: GLOSSARY_PROMPT_VERSION };
}
