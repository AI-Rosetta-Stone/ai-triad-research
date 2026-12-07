// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (t/1524 C, HLD §3.2 and §4a): the glossary entry type and the validator the PUT route runs. INTERIM: the type and
// validator are Debate Engine's (t/1527, lib/debate/types); this copy follows the §3.2 text so the routes can be built and
// tested now, and is replaced by an import of that export when it lands (the route takes the validator as a dependency).
// Pure: no I/O. The first problem found is returned with the NAME of the field, so the 400 can say which one.

/** One glossary entry, as the PUT body carries it and the admin file stores it (HLD §3.2). */
export interface DebateGlossaryEntry {
  id: string;
  term: string;
  aliases: string[];
  kind: 'text' | 'entity';
  definition?: string;
  entity_ref?: string;
  origin: 'ai' | 'admin';
  drafted_by_ai?: boolean;
  source_turns: number[];
  first_turn?: number;
  suppressed?: boolean;
  model?: string;
  prompt_version?: string;
  approved_by?: string;
  updated_at: string;
}

export interface DebateGlossary {
  schema_version: 1;
  debate_id: string;
  entries: DebateGlossaryEntry[];
}

export const GLOSSARY_MAX_ENTRIES = 200;
export const GLOSSARY_MAX_ALIASES = 10;
export const GLOSSARY_MAX_TERM_CHARS = 80;
export const GLOSSARY_MAX_DEFINITION_WORDS = 60;
export const GLOSSARY_MAX_SOURCE_TURNS = 50;
/** The most bytes of JSON a PUT body may carry (cond. 2). 200 entries x about 600 bytes is 120 KB; this leaves 2x. */
export const GLOSSARY_MAX_BODY_BYTES = 256 * 1024;

const ID_RE = /^g-[a-z0-9][a-z0-9-]{0,78}$/;
const ENTITY_REF_RE = /^ent-\d{1,9}$/;
const CLIENT_KEYS: ReadonlySet<string> = new Set([
  'id', 'term', 'aliases', 'kind', 'definition', 'entity_ref', 'origin', 'drafted_by_ai', 'source_turns', 'first_turn',
  'suppressed', 'model', 'prompt_version', 'approved_by', 'updated_at',
]);

export interface GlossaryProblem { field: string; message: string }
export type GlossaryValidation = { ok: true; entries: DebateGlossaryEntry[] } | { ok: false; problem: GlossaryProblem };

/** The one form two terms are compared in (HLD cond. 3, 8): trimmed, lower-cased, inner whitespace collapsed. */
export function normalizeGlossaryTerm(term: string): string {
  return term.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

const bad = (field: string, message: string): GlossaryValidation => ({ ok: false, problem: { field, message } });
const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Plain text only (cond. 6): no HTML tag, no Markdown link or image, no URL. The renderer shows it as text regardless. */
function plainTextProblem(text: string): string | null {
  if (CONTROL_CHARS.test(text)) return 'contains control characters';
  if (/<[^>]*>/.test(text)) return 'contains an HTML tag';
  if (/\]\(|!\[/.test(text)) return 'contains a Markdown link or image';
  if (/\b(?:https?|ftp):\/\/|\bwww\./i.test(text)) return 'contains a link';
  return null;
}

function stringList(value: unknown, field: string, max: number): GlossaryValidation | string[] {
  if (!Array.isArray(value)) return bad(field, 'must be an array');
  if (value.length > max) return bad(field, `has ${value.length} items, at most ${max}`);
  return value as string[];
}

function checkText(entry: Record<string, unknown>, at: string, transcriptLength: number): GlossaryValidation | null {
  const def = entry.definition;
  if (typeof def !== 'string' || def.trim().length === 0) return bad(`${at}.definition`, 'is required for kind "text"');
  if (def.trim().split(/\s+/).length > GLOSSARY_MAX_DEFINITION_WORDS) return bad(`${at}.definition`, `is longer than ${GLOSSARY_MAX_DEFINITION_WORDS} words`);
  const why = plainTextProblem(def);
  if (why) return bad(`${at}.definition`, why);
  if (entry.entity_ref !== undefined) return bad(`${at}.entity_ref`, 'must be absent for kind "text"');
  void transcriptLength;
  return null;
}

function checkTurns(entry: Record<string, unknown>, at: string, transcriptLength: number): GlossaryValidation | null {
  const turns = stringList(entry.source_turns, `${at}.source_turns`, GLOSSARY_MAX_SOURCE_TURNS);
  if (!Array.isArray(turns)) return turns;
  for (let t = 0; t < turns.length; t++) {
    if (!isInt(turns[t]) || (turns[t] as unknown as number) >= transcriptLength) return bad(`${at}.source_turns[${t}]`, `must be an integer turn index below ${transcriptLength}`);
  }
  if (entry.first_turn !== undefined && (!isInt(entry.first_turn) || entry.first_turn >= transcriptLength)) return bad(`${at}.first_turn`, `must be an integer turn index below ${transcriptLength}`);
  return null;
}

function checkTermAndAliases(entry: Record<string, unknown>, at: string): GlossaryValidation | null {
  const term = entry.term;
  if (typeof term !== 'string' || term.trim().length < 1 || term.length > GLOSSARY_MAX_TERM_CHARS) return bad(`${at}.term`, `must be 1 to ${GLOSSARY_MAX_TERM_CHARS} characters`);
  const termWhy = plainTextProblem(term);
  if (termWhy) return bad(`${at}.term`, termWhy);
  const aliases = stringList(entry.aliases ?? [], `${at}.aliases`, GLOSSARY_MAX_ALIASES);
  if (!Array.isArray(aliases)) return aliases;
  for (let a = 0; a < aliases.length; a++) {
    const alias = aliases[a];
    if (typeof alias !== 'string' || alias.trim().length < 1 || alias.length > GLOSSARY_MAX_TERM_CHARS) return bad(`${at}.aliases[${a}]`, `must be 1 to ${GLOSSARY_MAX_TERM_CHARS} characters`);
    const why = plainTextProblem(alias);
    if (why) return bad(`${at}.aliases[${a}]`, why);
  }
  return null;
}

/** The shape rules that do not depend on the kind: known keys, id, kind, origin, flags and provenance strings. */
function checkCommon(e: Record<string, unknown>, at: string): GlossaryValidation | null {
  for (const key of Object.keys(e)) if (!CLIENT_KEYS.has(key)) return bad(`${at}.${key}`, 'is not a glossary field');
  if (typeof e.id !== 'string' || !ID_RE.test(e.id)) return bad(`${at}.id`, 'must be "g-" followed by lower-case letters, digits and hyphens (up to 80 characters)');
  if (e.kind !== 'text' && e.kind !== 'entity') return bad(`${at}.kind`, 'must be "text" or "entity"');
  if (e.origin !== 'admin') return bad(`${at}.origin`, 'must be "admin" (the generated layer is not written here)');
  for (const flag of ['drafted_by_ai', 'suppressed'] as const) if (e[flag] !== undefined && typeof e[flag] !== 'boolean') return bad(`${at}.${flag}`, 'must be a boolean');
  for (const text of ['model', 'prompt_version'] as const) if (e[text] !== undefined && (typeof e[text] !== 'string' || (e[text] as string).length > 80)) return bad(`${at}.${text}`, 'must be a string of at most 80 characters');
  return null;
}

function checkEntityKind(e: Record<string, unknown>, at: string): GlossaryValidation | null {
  if (e.definition !== undefined) return bad(`${at}.definition`, 'must be absent for kind "entity"');
  if (typeof e.entity_ref !== 'string' || !ENTITY_REF_RE.test(e.entity_ref)) return bad(`${at}.entity_ref`, 'is required for kind "entity" and must look like ent-123');
  return null;
}

function checkOne(entry: unknown, i: number, transcriptLength: number): GlossaryValidation | null {
  const at = `entries[${i}]`;
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return bad(at, 'must be an object');
  const e = entry as Record<string, unknown>;
  const common = checkCommon(e, at);
  if (common) return common;
  const words = checkTermAndAliases(e, at);
  if (words) return words;
  const turns = checkTurns(e, at, transcriptLength);
  if (turns) return turns;
  return e.kind === 'text' ? checkText(e, at, transcriptLength) : checkEntityKind(e, at);
}

function checkUnique(entries: DebateGlossaryEntry[]): GlossaryValidation | null {
  const ids = new Set<string>();
  const terms = new Map<string, string>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (ids.has(e.id)) return bad(`entries[${i}].id`, 'is used by an earlier entry');
    ids.add(e.id);
    for (const form of [e.term, ...(e.aliases ?? [])]) {
      const key = normalizeGlossaryTerm(form);
      const owner = terms.get(key);
      if (owner !== undefined && owner !== e.id) return bad(`entries[${i}].term`, 'a term or alias is already used by another entry');
      terms.set(key, e.id);
    }
  }
  return null;
}

/** Validate a PUT body's entries against the §3.2 rules and the §4a bounds. `transcriptLength` is the debate's turn count. */
export function validateGlossaryEntries(raw: unknown, transcriptLength: number): GlossaryValidation {
  if (!Array.isArray(raw)) return bad('entries', 'must be an array');
  if (raw.length > GLOSSARY_MAX_ENTRIES) return bad('entries', `has ${raw.length} entries, at most ${GLOSSARY_MAX_ENTRIES}`);
  for (let i = 0; i < raw.length; i++) {
    const problem = checkOne(raw[i], i, transcriptLength);
    if (problem) return problem;
  }
  const entries = raw.map((e) => ({ ...(e as DebateGlossaryEntry), aliases: (e as DebateGlossaryEntry).aliases ?? [] }));
  const dup = checkUnique(entries);
  if (dup) return dup;
  return { ok: true, entries };
}

/** The fields an entry may carry to a reader who is not an admin (HLD §4a cond. 1): an allowlist, so a field added later is
 *  private until someone lists it here. approved_by (an admin stable id) is never in it. */
export const PUBLIC_GLOSSARY_FIELDS = [
  'id', 'term', 'aliases', 'kind', 'definition', 'entity_ref', 'origin', 'drafted_by_ai', 'source_turns', 'first_turn', 'suppressed', 'updated_at',
] as const;

/** The entry a non-admin may see: only the allowlisted fields. */
export function publicGlossaryEntry(entry: DebateGlossaryEntry): Partial<DebateGlossaryEntry> {
  const out: Record<string, unknown> = {};
  for (const field of PUBLIC_GLOSSARY_FIELDS) if ((entry as unknown as Record<string, unknown>)[field] !== undefined) out[field] = (entry as unknown as Record<string, unknown>)[field];
  return out as Partial<DebateGlossaryEntry>;
}

/** The reason a model-written definition may not be stored or shown, or null when it is acceptable (plain text, at most 60 words). */
export function definitionProblem(text: unknown): string | null {
  if (typeof text !== 'string' || text.trim().length === 0) return 'is empty';
  if (text.trim().split(/\s+/).length > GLOSSARY_MAX_DEFINITION_WORDS) return `is longer than ${GLOSSARY_MAX_DEFINITION_WORDS} words`;
  return plainTextProblem(text);
}

/** The reason a term may not be used (1 to 80 characters, plain text), or null. */
export function termProblem(text: unknown): string | null {
  if (typeof text !== 'string' || text.trim().length < 1 || text.length > GLOSSARY_MAX_TERM_CHARS) return `must be 1 to ${GLOSSARY_MAX_TERM_CHARS} characters`;
  return plainTextProblem(text);
}
