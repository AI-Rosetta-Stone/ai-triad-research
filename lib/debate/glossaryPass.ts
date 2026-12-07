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
  glossaryEntryId, validateDebateGlossary,
  type DebateGlossary, type DebateGlossaryEntry,
} from './debateGlossary.js';
import { glossaryPrompt, GLOSSARY_PROMPT_VERSION, GLOSSARY_PASS_MAX_TERMS } from './prompts/glossary.js';
import { parseJsonRobust } from './helpers.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

export interface GlossaryPassInput {
  debateId: string;
  topic: string;
  transcript: readonly TranscriptEntry[];
  model: string;
  /** One model call: prompt in, raw text out. */
  generate: (prompt: string) => Promise<string>;
  /** Logs a WARN (the pipeline's ctx.warn). */
  warn: (operation: string, error: unknown, recovery: string) => void;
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

function uniqueId(term: string, used: Set<string>): string {
  const base = glossaryEntryId(term);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`.slice(0, 63);
  used.add(id);
  return id;
}

function toEntry(raw: RawTerm, id: string, input: GlossaryPassInput, at: string): DebateGlossaryEntry {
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
    model: input.model,
    prompt_version: GLOSSARY_PROMPT_VERSION,
    updated_at: at,
  };
}

/**
 * Run the pass. Returns the generated glossary, or undefined when the transcript is empty, the model call
 * or its JSON fails, or no entry survives validation. Every drop and failure logs a WARN.
 */
export async function runGlossaryPass(input: GlossaryPassInput): Promise<DebateGlossary | undefined> {
  const { transcript, warn } = input;
  if (transcript.length === 0) return undefined;
  const transcriptLength = transcript.length;
  try {
    const prompt = glossaryPrompt(input.topic, numberTranscript(transcript), transcriptLength - 1);
    const text = await input.generate(prompt);
    const parsed = parseJsonRobust(text) as { terms?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.terms)) {
      throw new Error(`The glossary pass returned no "terms" list (${String(text).length} characters of output)`);
    }
    const at = (input.now ?? (() => new Date().toISOString()))();
    const used = new Set<string>();
    let entries = (parsed.terms as RawTerm[])
      .slice(0, GLOSSARY_PASS_MAX_TERMS)
      .map(raw => toEntry(raw ?? {}, uniqueId(String((raw ?? {}).term ?? 'term'), used), input, at));

    // Drop an entry that fails validation (naming why) rather than the whole glossary.
    for (let round = 0; round < 3 && entries.length > 0; round++) {
      const result = validateDebateGlossary({ schema_version: 1, debate_id: input.debateId, entries }, { transcriptLength });
      if (result.ok) {
        return entries.length > 0 ? { schema_version: 1, debate_id: input.debateId, entries: result.glossary.entries } : undefined;
      }
      const bad = new Set<number>();
      for (const issue of result.issues) {
        const m = /^entries\[(\d+)\]/.exec(issue.field);
        if (m) bad.add(Number(m[1]));
      }
      if (bad.size === 0) throw new Error(`Glossary failed validation: ${result.issues.map(i => `${i.field || 'glossary'}: ${i.message}`).join('; ')}`);
      for (const i of bad) {
        const why = result.issues.filter(x => x.field.startsWith(`entries[${i}]`)).map(x => `${x.field}: ${x.message}`).join('; ');
        warn('Glossary pass', `Dropped "${entries[i]?.term ?? '?'}": ${why}`, 'The term is left out; the rest of the glossary is kept');
      }
      entries = entries.filter((_, i) => !bad.has(i));
    }
    if (parsed.terms.length > 0) warn('Glossary pass', 'No term survived validation', 'The debate has no generated glossary');
    return undefined;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', debate_id: input.debateId, message: 'Glossary pass failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    warn('Glossary pass', err, 'Non-critical — the synthesis is unaffected and the debate has no generated glossary');
    return undefined;
  }
}
