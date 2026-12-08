// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (t/1524 C, HLD §3.2 and §4a): what the PUT route adds to Debate Engine's one validator (t/1527,
// lib/debate/debateGlossary.ts). The type, bounds and shape rules are THEIRS and are imported; this file holds only the rules
// that belong to the write route: the client may send only known keys and origin "admin", plain text with no control
// characters, a cap on source_turns, and no two entries sharing a term or alias. Pure: no I/O.
import {
  validateDebateGlossary, normalizeGlossaryTerm, GLOSSARY_MAX_BYTES, GLOSSARY_MAX_ENTRIES, GLOSSARY_MAX_ALIASES,
  GLOSSARY_MAX_TERM_CHARS, GLOSSARY_MAX_DEFINITION_WORDS, GLOSSARY_PUBLIC_ENTRY_FIELDS,
  type DebateGlossary, type DebateGlossaryEntry,
} from '../../../../lib/debate/debateGlossary.js';

export type { DebateGlossary, DebateGlossaryEntry };
export { normalizeGlossaryTerm, GLOSSARY_MAX_ENTRIES, GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_TERM_CHARS, GLOSSARY_MAX_DEFINITION_WORDS };

export const GLOSSARY_MAX_SOURCE_TURNS = 50;
/** The most bytes of JSON a PUT body may carry (cond. 2): the shared bound. */
export const GLOSSARY_MAX_BODY_BYTES = GLOSSARY_MAX_BYTES;

const CLIENT_KEYS: ReadonlySet<string> = new Set([
  'id', 'term', 'aliases', 'kind', 'definition', 'entity_ref', 'origin', 'drafted_by_ai', 'source_turns', 'first_turn',
  'suppressed', 'model', 'prompt_version', 'approved_by', 'updated_at',
  'link', 'term_kind', 'added_to_registry', // t/1616: the typed link, the kind label of an unlinked term, the registry-add marker
]);

export interface GlossaryProblem { field: string; message: string }
export type GlossaryValidation = { ok: true; entries: DebateGlossaryEntry[] } | { ok: false; problem: GlossaryProblem };

const bad = (field: string, message: string): GlossaryValidation => ({ ok: false, problem: { field, message } });
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Plain text only (cond. 6): no control character, HTML tag, Markdown link or image, or URL. */
function plainTextProblem(text: string): string | null {
  if (CONTROL_CHARS.test(text)) return 'contains control characters';
  if (/<[^>]*>/.test(text)) return 'contains an HTML tag';
  if (/\]\(|!\[/.test(text)) return 'contains a Markdown link or image';
  if (/\b(?:https?|ftp):\/\/|\bwww\./i.test(text)) return 'contains a link';
  return null;
}

type Obj = Record<string, unknown>;

/** The route-only rules for one entry, or null. */
function routeProblem(e: Obj, at: string): GlossaryValidation | null {
  for (const key of Object.keys(e)) if (!CLIENT_KEYS.has(key)) return bad(`${at}.${key}`, 'is not a glossary field');
  if (e.origin !== 'admin') return bad(`${at}.origin`, 'must be "admin" (the generated layer is not written here)');
  if (Array.isArray(e.source_turns) && e.source_turns.length > GLOSSARY_MAX_SOURCE_TURNS) return bad(`${at}.source_turns`, `has more than ${GLOSSARY_MAX_SOURCE_TURNS} items`);
  const texts: Array<[string, unknown]> = [[`${at}.term`, e.term], [`${at}.definition`, e.definition]];
  (Array.isArray(e.aliases) ? e.aliases : []).forEach((a, i) => texts.push([`${at}.aliases[${i}]`, a]));
  for (const [field, value] of texts) {
    const why = typeof value === 'string' ? plainTextProblem(value) : null;
    if (why) return bad(field, why);
  }
  return null;
}

function checkUnique(entries: DebateGlossaryEntry[]): GlossaryValidation | null {
  const terms = new Map<string, string>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    for (const form of [e.term, ...e.aliases]) {
      const key = normalizeGlossaryTerm(form.normalize('NFKC'));
      const owner = terms.get(key);
      if (owner !== undefined && owner !== e.id) return bad(`entries[${i}].term`, 'a term or alias is already used by another entry');
      terms.set(key, e.id);
    }
  }
  return null;
}

/** Validate a PUT body's entries: the shared validator, then the route rules. `transcriptLength` is the debate's turn count. */
export function validateGlossaryEntries(raw: unknown, transcriptLength: number): GlossaryValidation {
  if (!Array.isArray(raw)) return bad('entries', 'must be an array');
  if (raw.length > GLOSSARY_MAX_ENTRIES) return bad('entries', `has ${raw.length} entries, at most ${GLOSSARY_MAX_ENTRIES}`);
  for (let i = 0; i < raw.length; i++) {
    const e = raw[i];
    if (typeof e !== 'object' || e === null || Array.isArray(e)) return bad(`entries[${i}]`, 'must be an object');
    const own = routeProblem(e as Obj, `entries[${i}]`);
    if (own) return own;
  }
  // The client need not send aliases or updated_at: the route stamps them. The shared validator wants both.
  const filled = raw.map((e) => ({ aliases: [], updated_at: new Date(0).toISOString(), ...(e as Obj) }));
  const checked = validateDebateGlossary({ schema_version: 1, debate_id: 'put', entries: filled }, { transcriptLength, allowNonEntityLinks: true }); // the flag is enforced by checkGlossaryLinks (a clear link_kinds_disabled code)
  if (!checked.ok) {
    const first = checked.issues[0];
    return bad(first.field, first.message);
  }
  const entries = checked.glossary.entries.map((e, i) => ((raw[i] as Obj).updated_at === undefined ? (({ updated_at: _u, ...rest }) => rest)(e) : e)) as unknown as DebateGlossaryEntry[];
  const dup = checkUnique(entries);
  return dup ?? { ok: true, entries };
}

/** The fields an entry may carry to a reader who is not an admin (HLD §4a cond. 1): an allowlist, so a field added later is
 *  private until someone lists it here. approved_by (an admin stable id) is never in it. */
export const PUBLIC_GLOSSARY_FIELDS = GLOSSARY_PUBLIC_ENTRY_FIELDS;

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
