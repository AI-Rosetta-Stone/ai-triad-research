// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Debate glossary: the shared type and its one validator (t/1524, t/1527; HLD
 * engineering/tech-lead/design/t1524-debate-glossary-hld.md §3.2 and §4a).
 *
 * Two layers use the same entry type: the generated layer (`session.glossary`, written by the glossary
 * pass and the backfill) and the admin layer (`debate-<id>-glossary.json`). The server, the desktop main
 * process and the renderer all validate through `validateDebateGlossary`, so the rules cannot drift.
 *
 * Definitions are text only (condition 6): no HTML, Markdown or links, so every reader renders them as
 * plain text. Generated entries must say which transcript turns they rest on.
 */

/** Hard bounds (Second Opinion condition 2). Servers apply the same numbers to a PUT body. */
export const GLOSSARY_MAX_ENTRIES = 200;
export const GLOSSARY_MAX_TERM_CHARS = 80;
export const GLOSSARY_MAX_ALIASES = 10;
export const GLOSSARY_MAX_DEFINITION_WORDS = 60;
/** Total serialised size of one glossary file or PUT body, in bytes (UTF-8 JSON). */
export const GLOSSARY_MAX_BYTES = 262_144;

/** The registries a glossary term can link to (t/1616 HLD §2). A closed list: the validator rejects any other kind. */
export const GLOSSARY_LINK_KIND_LIST = ['entity', 'organization', 'vocabulary', 'lineage'] as const;
export type GlossaryLinkKind = (typeof GLOSSARY_LINK_KIND_LIST)[number];

/** A typed reference to one registry item. Lineage ids are the exact lineage name (lineage has no ids). */
export interface GlossaryLink {
  kind: GlossaryLinkKind;
  id: string;
}

/** The registries an entry's kind label or registry-add marker may name (the 'also add' kinds exclude lineage). */
export type GlossaryRegistryAddKind = 'organization' | 'entity' | 'vocabulary';

export interface DebateGlossaryEntry {
  /** 'g-' + slug of the term; unique within a debate. */
  id: string;
  /** The display form as first used. */
  term: string;
  /** Other surface forms; matched case-insensitively at word boundaries. */
  aliases: string[];
  kind: 'text' | 'entity';
  /** Plain text, at most 60 words; required when kind === 'text'. */
  definition?: string;
  /** e.g. 'ent-467'; required when kind === 'entity'. */
  entity_ref?: string;
  /**
   * The linked registry item (t/1616). Read it only through `entryLink`, which also understands an `entity_ref`-only
   * entry. Writers set `entity_ref` as well for kind 'entity' so readers from before this field keep working.
   */
  link?: GlossaryLink;
  /** The kind chosen for an entry that has no link (kind 'text'): only a label, shown as the card's kind chip (Design §12.9). */
  term_kind?: GlossaryLinkKind;
  /** Set by the save when "also add" created the linked registry item; the item's id is in `link`. Names the same kind as the link. */
  added_to_registry?: GlossaryRegistryAddKind;
  origin: 'ai' | 'admin';
  /** Admin entry whose text began as an AI draft. */
  drafted_by_ai?: boolean;
  /** Transcript indexes the definition is based on. Required (non-empty) for origin 'ai'. */
  source_turns: number[];
  first_turn?: number;
  /** Admin layer only: hides the generated entry with the same normalised term. */
  suppressed?: boolean;
  /** AI provenance. */
  model?: string;
  prompt_version?: string;
  /** Admin stable id. Server-side only: never served to anonymous readers or non-admins (condition 1). */
  approved_by?: string;
  /** ISO UTC. */
  updated_at: string;
}

export interface DebateGlossary {
  schema_version: 1;
  debate_id: string;
  entries: DebateGlossaryEntry[];
}

/** The fields a public projection may serve (condition 1). `approved_by` is deliberately absent. */
export const GLOSSARY_PUBLIC_ENTRY_FIELDS = [
  'id', 'term', 'aliases', 'kind', 'definition', 'entity_ref', 'link', 'term_kind', 'added_to_registry', 'origin',
  'drafted_by_ai', 'source_turns', 'first_turn', 'updated_at',
] as const satisfies readonly (keyof DebateGlossaryEntry)[];

export interface GlossaryIssue {
  /** Dotted path of the offending field, e.g. 'entries[3].definition'. */
  field: string;
  message: string;
}

export type GlossaryValidation =
  | { ok: true; glossary: DebateGlossary }
  | { ok: false; issues: GlossaryIssue[] };

export interface ValidateGlossaryOptions {
  /** Number of transcript entries. When given, source_turns and first_turn must be integers in [0, n). */
  transcriptLength?: number;
  /**
   * Accept a `link` whose kind is not 'entity' (t/1616 HLD §10.1). Default false: a reader from before the feature
   * rejects those, and nothing writes them until the GLOSSARY_LINK_KINDS flag is on, so callers pass
   * `glossaryLinkKindsEnabled(process.env)`.
   */
  allowNonEntityLinks?: boolean;
}

/**
 * The ONE normaliser for comparing glossary forms (merge, replace, suppress and id uniqueness; SO t/1524#27): NFKC,
 * trim, collapse whitespace, lower-case. For comparison only: the matcher keeps literal, offset-preserving matching.
 */
export function normalizeGlossaryTerm(term: string): string {
  return term.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** 'g-' + slug of the term (lower-case, non-alphanumerics to '-', trimmed, at most 60 chars). */
export function glossaryEntryId(term: string): string {
  const slug = normalizeGlossaryTerm(term).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `g-${slug || 'term'}`;
}

/** Longest valid id: 'g-' plus the 60-char slug the id pattern allows. */
const GLOSSARY_ID_MAX_CHARS = 62;

/**
 * A glossary id for `term` that is not in `used`: the term's id, else it with '-2', '-3'... The suffix is kept and the
 * slug is cut to fit, so the result always passes the validator and always differs from every earlier candidate
 * (cutting the whole `${base}-${n}` string would return the base again once the base is at the limit).
 * Adds the id to `used`.
 */
export function uniqueGlossaryId(term: string, used: Set<string>): string {
  const base = glossaryEntryId(term);
  let id = base;
  for (let n = 2; used.has(id); n++) {
    const suffix = `-${n}`;
    id = `${base.slice(0, GLOSSARY_ID_MAX_CHARS - suffix.length)}${suffix}`;
  }
  used.add(id);
  return id;
}

const ENTITY_REF_RE = /^ent-[A-Za-z0-9_-]{1,60}$/;
const ID_RE = /^g-[a-z0-9-]{1,60}$/;
// A term or alias is a name shown inline: no control characters (incl. line breaks, U+2028/2029) and no HTML angle brackets.
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_RE = new RegExp(`[\\u0000-\\u001f\\u007f-\\u009f${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}<>]`);
// Text only: no HTML, Markdown emphasis/code/links, or bare URLs.
const NON_PLAIN_RE = /[<>`]|\*\*|__|\]\(|\[[^\]]*\]|https?:\/\/|www\./i;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function wordCount(s: string): number {
  const t = s.trim();
  return t === '' ? 0 : t.split(/\s+/).length;
}

function checkTurnIndex(v: unknown, limit: number | undefined): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && (limit === undefined || v < limit);
}

type Bad = (field: string, message: string) => void;
type Obj = Record<string, unknown>;

function isShortText(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length >= 1 && v.length <= GLOSSARY_MAX_TERM_CHARS && !UNSAFE_NAME_RE.test(v);
}

function checkNames(e: Obj, bad: Bad): void {
  if (typeof e.id !== 'string' || !ID_RE.test(e.id)) bad('id', "must be 'g-' followed by a lower-case slug");
  if (!isShortText(e.term)) bad('term', `must be 1-${GLOSSARY_MAX_TERM_CHARS} characters, with no control characters or HTML`);
  if (!Array.isArray(e.aliases)) { bad('aliases', 'must be an array'); return; }
  if (e.aliases.length > GLOSSARY_MAX_ALIASES) bad('aliases', `at most ${GLOSSARY_MAX_ALIASES}`);
  e.aliases.forEach((a, i) => {
    if (!isShortText(a)) bad(`aliases[${i}]`, `must be 1-${GLOSSARY_MAX_TERM_CHARS} characters, with no control characters or HTML`);
  });
}

function checkKindFields(e: Obj, bad: Bad): void {
  if (e.kind !== 'text' && e.kind !== 'entity') bad('kind', "must be 'text' or 'entity'");
  if (e.origin !== 'ai' && e.origin !== 'admin') bad('origin', "must be 'ai' or 'admin'");
  const hasDef = e.definition !== undefined;
  const hasRef = e.entity_ref !== undefined;
  const hasLink = e.link !== undefined;
  if (e.kind === 'text') {
    if (!hasDef) bad('definition', "required when kind is 'text'");
    if (hasRef) bad('entity_ref', "not allowed when kind is 'text'");
    if (hasLink) bad('link', "not allowed when kind is 'text'");
  } else if (e.kind === 'entity') {
    if (!hasRef && !hasLink) bad('entity_ref', "required when kind is 'entity' (as entity_ref or link)");
    if (hasDef) bad('definition', "not allowed when kind is 'entity'");
  }
}

/** The id form of each link kind (t/1616 HLD §2). Lineage ids are free text, checked separately. */
const LINK_ID_RE: Record<Exclude<GlossaryLinkKind, 'lineage'>, RegExp> = {
  entity: ENTITY_REF_RE,
  organization: /^org-[A-Za-z0-9_-]{1,60}$/,
  vocabulary: /^term:[a-z0-9_]{1,120}$/,
};
const LINEAGE_NAME_MAX_CHARS = 200;

function linkIdOk(kind: GlossaryLinkKind, id: unknown): boolean {
  if (typeof id !== 'string') return false;
  if (kind === 'lineage') return id.length >= 1 && id.length <= LINEAGE_NAME_MAX_CHARS && !UNSAFE_NAME_RE.test(id);
  return LINK_ID_RE[kind].test(id);
}

function checkLabels(e: Obj, bad: Bad): void {
  if (e.term_kind !== undefined) {
    if (typeof e.term_kind !== 'string' || !(GLOSSARY_LINK_KIND_LIST as readonly string[]).includes(e.term_kind)) {
      bad('term_kind', `must be one of ${GLOSSARY_LINK_KIND_LIST.join(', ')}`);
    } else if (e.link !== undefined || e.entity_ref !== undefined) bad('term_kind', 'only an entry without a link has a kind label');
  }
  if (e.added_to_registry !== undefined) {
    if (e.added_to_registry !== 'organization' && e.added_to_registry !== 'entity' && e.added_to_registry !== 'vocabulary') {
      bad('added_to_registry', 'must be organization, entity or vocabulary');
    } else if (!isObject(e.link) || e.link.kind !== e.added_to_registry) bad('added_to_registry', "must name the kind of the entry's link");
  }
}

function checkLink(e: Obj, bad: Bad, opts: ValidateGlossaryOptions): void {
  checkLabels(e, bad);
  if (e.link === undefined) return;
  if (!isObject(e.link)) { bad('link', 'must be an object { kind, id }'); return; }
  const kind = e.link.kind;
  if (typeof kind !== 'string' || !(GLOSSARY_LINK_KIND_LIST as readonly string[]).includes(kind)) {
    bad('link.kind', `must be one of ${GLOSSARY_LINK_KIND_LIST.join(', ')}`);
    return;
  }
  const k = kind as GlossaryLinkKind;
  if (!linkIdOk(k, e.link.id)) { bad('link.id', `is not a valid ${k} reference`); return; }
  if (k !== 'entity') {
    if (!opts.allowNonEntityLinks) bad('link', `a ${k} link is not enabled`);
    if (e.entity_ref !== undefined) bad('entity_ref', `not allowed with a ${k} link`);
  } else if (e.entity_ref !== undefined && e.entity_ref !== e.link.id) {
    bad('entity_ref', 'must equal link.id when both are given');
  }
}

function checkDefinition(e: Obj, bad: Bad): void {
  if (e.definition !== undefined) {
    if (typeof e.definition !== 'string' || e.definition.trim() === '') bad('definition', 'must be non-empty text');
    else {
      if (wordCount(e.definition) > GLOSSARY_MAX_DEFINITION_WORDS) bad('definition', `at most ${GLOSSARY_MAX_DEFINITION_WORDS} words`);
      if (NON_PLAIN_RE.test(e.definition)) bad('definition', 'must be plain text (no HTML, Markdown or links)');
    }
  }
  if (e.entity_ref !== undefined && (typeof e.entity_ref !== 'string' || !ENTITY_REF_RE.test(e.entity_ref))) {
    bad('entity_ref', "must look like 'ent-<id>'");
  }
}

function checkTurns(e: Obj, bad: Bad, opts: ValidateGlossaryOptions): void {
  if (!Array.isArray(e.source_turns)) bad('source_turns', 'must be an array of transcript indexes');
  else {
    e.source_turns.forEach((t, i) => {
      if (!checkTurnIndex(t, opts.transcriptLength)) {
        bad(`source_turns[${i}]`, opts.transcriptLength === undefined
          ? 'must be a non-negative integer'
          : `must be an integer in 0..${opts.transcriptLength - 1}`);
      }
    });
    if (e.origin === 'ai' && e.source_turns.length === 0) bad('source_turns', "required (non-empty) for origin 'ai'");
  }
  if (e.first_turn !== undefined && !checkTurnIndex(e.first_turn, opts.transcriptLength)) {
    bad('first_turn', 'must be an integer within the transcript');
  }
}

function checkFlagsAndProvenance(e: Obj, bad: Bad): void {
  if (e.suppressed !== undefined) {
    if (typeof e.suppressed !== 'boolean') bad('suppressed', 'must be a boolean');
    else if (e.suppressed && e.origin !== 'admin') bad('suppressed', "only an 'admin' entry may be suppressed");
  }
  if (e.drafted_by_ai !== undefined && typeof e.drafted_by_ai !== 'boolean') bad('drafted_by_ai', 'must be a boolean');
  for (const f of ['model', 'prompt_version', 'approved_by'] as const) {
    if (e[f] !== undefined && (typeof e[f] !== 'string' || (e[f] as string).length > 200)) bad(f, 'must be a string of at most 200 characters');
  }
  if (typeof e.updated_at !== 'string' || Number.isNaN(Date.parse(e.updated_at))) bad('updated_at', 'must be an ISO date-time string');
}

function validateEntry(raw: unknown, at: string, opts: ValidateGlossaryOptions, issues: GlossaryIssue[]): void {
  if (!isObject(raw)) { issues.push({ field: at, message: 'must be an object' }); return; }
  const bad: Bad = (field, message) => issues.push({ field: `${at}.${field}`, message });
  checkNames(raw, bad);
  checkKindFields(raw, bad);
  checkLink(raw, bad, opts);
  checkDefinition(raw, bad);
  checkTurns(raw, bad, opts);
  checkFlagsAndProvenance(raw, bad);
}

const KNOWN_ENTRY_FIELDS: readonly (keyof DebateGlossaryEntry)[] = [
  ...GLOSSARY_PUBLIC_ENTRY_FIELDS, 'suppressed', 'model', 'prompt_version', 'approved_by',
];

/** Copy of a validated glossary holding only the known fields, so unknown keys never travel on. */
function pickKnown(g: DebateGlossary): DebateGlossary {
  return {
    schema_version: 1,
    debate_id: g.debate_id,
    entries: g.entries.map(e => {
      const out: Record<string, unknown> = {};
      for (const f of KNOWN_ENTRY_FIELDS) if (e[f] !== undefined) out[f] = e[f];
      // link is an object: copy only its two known keys so an unknown key inside it never travels on
      if (e.link !== undefined) out.link = { kind: e.link.kind, id: e.link.id };
      return out as unknown as DebateGlossaryEntry;
    }),
  };
}

/**
 * The one glossary validator (server, main and renderer). Returns every issue it finds, each naming its
 * field, or the glossary itself. Never throws. Unknown extra keys are dropped:
 * the returned glossary keeps only the known fields.
 */
export function validateDebateGlossary(input: unknown, opts: ValidateGlossaryOptions = {}): GlossaryValidation {
  const issues: GlossaryIssue[] = [];
  if (!isObject(input)) return { ok: false, issues: [{ field: '', message: 'glossary must be an object' }] };

  let bytes = 0;
  try { bytes = new TextEncoder().encode(JSON.stringify(input)).length; } catch { issues.push({ field: '', message: 'glossary is not serialisable' }); }
  if (bytes > GLOSSARY_MAX_BYTES) issues.push({ field: '', message: `glossary is larger than ${GLOSSARY_MAX_BYTES} bytes` });

  if (input.schema_version !== 1) issues.push({ field: 'schema_version', message: 'must be 1' });
  if (typeof input.debate_id !== 'string' || input.debate_id.length === 0 || input.debate_id.length > 200) {
    issues.push({ field: 'debate_id', message: 'must be a non-empty string' });
  }
  if (!Array.isArray(input.entries)) {
    issues.push({ field: 'entries', message: 'must be an array' });
    return { ok: false, issues };
  }
  if (input.entries.length > GLOSSARY_MAX_ENTRIES) {
    issues.push({ field: 'entries', message: `at most ${GLOSSARY_MAX_ENTRIES} entries` });
    return { ok: false, issues }; // do not walk an oversized array
  }
  const seen = new Set<string>();
  input.entries.forEach((raw, i) => {
    validateEntry(raw, `entries[${i}]`, opts, issues);
    const id = isObject(raw) ? raw.id : undefined;
    if (typeof id === 'string') {
      if (seen.has(id)) issues.push({ field: `entries[${i}].id`, message: 'duplicate id' });
      seen.add(id);
    }
  });
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, glossary: pickKnown(input as unknown as DebateGlossary) };
}
