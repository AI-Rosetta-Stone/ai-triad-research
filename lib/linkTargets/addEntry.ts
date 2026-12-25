// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Registry writers for "Also add it to <registry>" (t/1620; HLD t1616 §12-13, PI decision D-80: live at
// once). ONE add per call, ONE lock. Inside the lock, in this order: idempotency, text guard (done before
// the lock, it is pure), name rules, duplicate check across all registries, schema check, write, audit.
//
// Privacy (the data repo is PUBLIC, TL t/1620#8): the RAW debate id is written nowhere. The audit event and the
// coinage-log note carry debate_ref = first 16 hex of sha256('t1616:' + debate id). Entity and organization
// records carry created_via.key = sha256(debate id + NUL + glossary entry id), a one-way hash, which is the
// idempotency/reverse key; the term file carries no provenance key (its schema forbids one). Nothing here
// writes data-writes.jsonl: the caller's `audit` does (one writer).

import path from 'node:path';
import { ActionableError, errorMessage } from '../debate/errors.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { normalizeName } from '../entities/nameResolver.js';
import { DictionaryLoader } from '../dictionary/loader.js';
import { entityToItem, lineageToItem, orgToItem, termToItem } from './items.js';
import { atomicWrite, fileChangedError, isFileChanged, readJsonFile, sha256Hex, withLock } from './fileOps.js';
import { fileExists, readBytes, readText, removeFile } from './linkFiles.js';
import { checkNames } from '../entities/nameRules.js';
import { validateExternalRefs } from '../entities/externalRefs.js';
import {
  assertEntityRecord, assertOrganizationRecord, assertTermRecord, checkGlossaryText, checkOrgFields, DOLCE_FOR_TYPE, ENTITY_TYPES, ORG_TYPES,
  type TextIssue,
} from './recordValidation.js';
import type { EntityType } from '../entities/types.js';
import type { LinkItem, LinkKind, MatchReason } from './types.js';

/** Absolute paths of the files an add touches. `organizationsFile` etc. are the live registries (D-80). */
export interface LinkPaths {
  entitiesFile: string;
  organizationsFile: string;
  /** Read for the duplicate check only; lineage is never written. */
  lineageFile: string;
  /** `dictionary/standardized`; its parent holds `schema/`. */
  dictionaryStandardizedDir: string;
  coinageLogFile: string;
  /** One lock for every add, so the duplicate check and the write are one critical section. */
  lockFile: string;
}

export interface AddInput {
  term: string;
  aliases: string[];
  definition: string;
  /** The idempotency key is (debate_id, entry_id). */
  origin: { debate_id: string; entry_id: string };
  actor: string;
  fields?: {
    entity_type?: string; // entity: REQUIRED
    type?: string; // organization: REQUIRED
    short_name?: string; url?: string; headquarters?: string; founded?: number; // organization, optional
    primary_camp_origin?: string; // vocabulary: REQUIRED by the term schema (the first_turn speaker's POV)
    /** vocabulary: true when no debater introduced the term, so the camp is the first opening speaker's (flagged in the coinage note). */
    camp_fallback?: boolean;
    /** entity, optional (t/1868): links to more information, validated with validateExternalRefs; absent means none. Organizations have their own `url`. */
    external_refs?: { label: string; url: string }[];
  };
}

export interface AuditEvent {
  file: string;
  op: 'create' | 'delete';
  kind: Exclude<LinkKind, 'lineage'>;
  id: string;
  glossary_entry_id: string;
  /** First 16 hex of sha256('t1616:' + debate id). Never the raw id: data-writes.jsonl is in the public data repo. */
  debate_ref: string;
  actor: string;
  /** sha256 of the exact record written (the reverse script refuses if the record has changed since). */
  contentHash: string;
  versionBefore: string;
  versionAfter: string;
}

export interface AddOptions {
  audit?: (event: AuditEvent) => void;
  /** Optional sha256 of the target registry file as the caller last read it; a mismatch refuses ('conflict'). */
  expectedVersion?: string;
  now?: () => Date;
}

export type AddKind = Exclude<LinkKind, 'lineage'>;

export type AddRefusal =
  | { refused: 'fields'; field: string; message: string }
  | { refused: 'text'; issues: TextIssue[] }
  | { refused: 'name'; surface: string; rule: string; reason: string }
  | { refused: 'duplicate'; surface: string; existing: { kind: LinkKind; id: string; label: string; matchReason: MatchReason } }
  | { refused: 'conflict'; message: string };

export interface AddResult {
  kind: AddKind;
  id: string;
  created: boolean;
  /** Each surface's matching mode by the rejection rule. NOT stored: new aliases match case-insensitively (TL ruling C). */
  modes?: { surface: string; mode: 'insensitive' | 'exact_case' }[];
}

/** The idempotency/reverse key. One-way, so the debate id never lands in a registry or term file. */
export const glossaryAddKey = (debateId: string, entryId: string): string => sha256Hex(`${debateId}\u0000${entryId}`);

/** The public stand-in for a debate id in committed files (coinage note, audit line). */
export const debateRefOf = (debateId: string): string => sha256Hex(`t1616:${debateId}`).slice(0, 16);

export const termSchemaFile = (p: LinkPaths): string => path.join(p.dictionaryStandardizedDir, '..', 'schema', 'standardized_term.schema.json');

/** The data folder these files belong to: it holds the shared lock file. */
export const dataRootOf = (p: LinkPaths): string => path.dirname(p.lockFile);

export const canonicalFormOf = (term: string): string =>
  normalizeName(term).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120);

const nextNumber = (ids: string[], prefix: string): string => {
  let max = 0;
  for (const id of ids) {
    const m = new RegExp(`^${prefix}-(\\d+)$`).exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
};

/** The empty value of the same kind, for organization fields the admin did not supply. */
function emptyLike(v: unknown): unknown {
  if (Array.isArray(v)) return [];
  if (v === null || typeof v === 'number') return null;
  if (typeof v === 'string') return '';
  if (typeof v === 'boolean') return false;
  return {};
}

interface EntitiesDoc { entity_count?: number; last_modified?: string; entities: Record<string, unknown>[] }
interface OrgsDoc { org_count?: number; last_modified?: string; organizations: Record<string, unknown>[] }

function refuseFields(field: string, message: string): AddRefusal {
  return { refused: 'fields', field, message };
}

function requiredFields(kind: AddKind, input: AddInput): AddRefusal | undefined {
  const f = input.fields ?? {};
  if (kind === 'entity' && !ENTITY_TYPES.includes(f.entity_type as EntityType)) {
    return refuseFields('entity_type', `entity_type is required, one of ${ENTITY_TYPES.join(', ')}`);
  }
  if (kind === 'organization' && !(ORG_TYPES as readonly string[]).includes(String(f.type))) {
    return refuseFields('type', `type is required, one of ${ORG_TYPES.join(', ')}`);
  }
  if (kind === 'vocabulary' && !['safetyist', 'accelerationist', 'skeptic'].includes(String(f.primary_camp_origin))) {
    return refuseFields('primary_camp_origin', 'primary_camp_origin is required, one of safetyist, accelerationist, skeptic');
  }
  if (!input.origin.debate_id || !input.origin.entry_id || !input.actor) return refuseFields('origin', 'origin.debate_id, origin.entry_id and actor are required');
  const bad = kind === 'organization' ? checkOrgFields(f, input.origin.debate_id) : undefined;
  if (bad) return refuseFields(bad.field, bad.message);
  return kind === 'entity' ? refuseExternalRefs(f.external_refs) : undefined;
}

/** A 'fields' refusal naming every issue of the entity's links, or undefined when they are valid or absent. */
function refuseExternalRefs(refs: unknown): AddRefusal | undefined {
  const issues = validateExternalRefs(refs);
  return issues.length === 0 ? undefined : refuseFields('external_refs', issues.map((i) => i.message).join(' '));
}

/** The links as stored: label and url trimmed (validateExternalRefs accepts surrounding spaces), [] when absent. */
function storedExternalRefs(refs: unknown): { label: string; url: string }[] {
  return Array.isArray(refs) ? refs.map((r: { label: string; url: string }) => ({ label: r.label.trim(), url: r.url.trim() })) : [];
}

/** Every linkable item across the four registries, for the duplicate check. Read inside the lock. */
function loadAllItems(p: LinkPaths): LinkItem[] {
  const items: LinkItem[] = [];
  const root = dataRootOf(p);
  const ents = readJsonFile<EntitiesDoc>(p.entitiesFile, root).data.entities as unknown as Parameters<typeof entityToItem>[0][];
  // Proposed entities still own their name: a duplicate of one would collide when it is approved.
  for (const e of ents) if (!e.merged_into && (e.status === 'approved' || e.status === 'proposed')) items.push({ ...entityToItem({ ...e, status: 'approved' })!, kind: 'entity' });
  for (const o of readJsonFile<OrgsDoc>(p.organizationsFile, root).data.organizations as unknown as Parameters<typeof orgToItem>[0][]) items.push(orgToItem(o));
  for (const t of new DictionaryLoader(path.join(p.dictionaryStandardizedDir, '..')).listStandardized()) items.push(termToItem(t));
  const lineage = readJsonFile<{ mapping: Record<string, unknown> }>(p.lineageFile, root).data.mapping;
  for (const name of Object.keys(lineage)) items.push(lineageToItem(name));
  return items;
}

function findDuplicate(surfaces: string[], items: LinkItem[]): AddRefusal | undefined {
  const index = new Map<string, { item: LinkItem; viaLabel: boolean }>();
  for (const item of items) {
    for (const s of [item.label, ...(item.acronym ? [item.acronym] : [])]) index.set(normalizeName(s), { item, viaLabel: true });
    for (const a of item.aliases) if (!index.has(normalizeName(a))) index.set(normalizeName(a), { item, viaLabel: false });
  }
  for (const [i, surface] of surfaces.entries()) {
    const hit = index.get(normalizeName(surface));
    if (hit) {
      const matchReason: MatchReason = i === 0 && hit.viaLabel ? 'exact' : 'alias';
      return { refused: 'duplicate', surface, existing: { kind: hit.item.kind, id: hit.item.id, label: hit.item.label, matchReason } };
    }
  }
  return undefined;
}

const sameBytes = (file: string, text: string, root: string): boolean => sha256Hex(readBytes(file, root)) === sha256Hex(text);

/**
 * Write the audit line, and when it fails UNDO the write and throw: the create fails, so no entry exists without its audit line
 * (the reverse script needs the line's content hash). `undo` puts back exactly what the write changed and refuses (throws) when a
 * file no longer holds what this write wrote; then the entry is reported by id and hash so an operator can reverse it by hand.
 */
function auditOrUndo(opts: AddOptions, event: AuditEvent, undo: () => void): void {
  if (!opts.audit) return;
  try {
    opts.audit(event);
    return;
  } catch (auditErr) {
    let undoErr: unknown;
    try { undo(); } catch (e) { undoErr = e; }
    const undone = undoErr === undefined;
    const problem = undone
      ? `The audit write failed (${errorMessage(auditErr)}), so ${event.id} was rolled back and NOT created`
      : `The audit write failed (${errorMessage(auditErr)}) and ${event.id} could not be rolled back (${errorMessage(undoErr)}): it EXISTS WITHOUT an audit line (content hash ${event.contentHash})`;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'linkTargets', level: 'error', message: `${problem}`.slice(0, 400) });
    throw new ActionableError({
      goal: `Add ${event.id} to the ${event.kind} registry`,
      problem,
      location: 'lib/linkTargets/addEntry.ts auditOrUndo',
      nextSteps: undone
        ? ['Fix the audit log (disk space, permissions) and save again: nothing was created']
        : [`Reverse it with the reverse CLI: --id ${event.id} --content-hash ${event.contentHash}`, 'Then fix the audit log and save again'],
      innerError: auditErr,
    });
  }
}

const conflictRefusal = (file: string): AddRefusal => ({ refused: 'conflict', message: `${path.basename(file)} changed while it was being written; reload and try again` });

/** Append a block to the coinage log. Returns the new log-entry number text and the previous bytes' version. */
function readCoinageLog(file: string, root: string): { text: string; eol: string; next: string } {
  const text = readText(file, root);
  let max = 0;
  for (const m of text.matchAll(/log-entry-(\d+)/g)) max = Math.max(max, Number(m[1]));
  return { text, eol: text.includes('\r\n') ? '\r\n' : '\n', next: `log-entry-${String(max + 1).padStart(3, '0')}` };
}

function buildEntityRecord(list: Record<string, unknown>[], input: AddInput, createdVia: object, iso: string): Record<string, unknown> {
  const entityType = (input.fields ?? {}).entity_type as EntityType;
  const record = {
    id: nextNumber(list.map((r) => String(r.id)), 'ent'), name: input.term, aliases: input.aliases, entity_type: entityType,
    dolce_category: DOLCE_FOR_TYPE[entityType], description: input.definition, description_provenance: 'human-authored',
    external_refs: storedExternalRefs((input.fields ?? {}).external_refs), source_refs: [], status: 'approved', created_at: iso, last_modified: iso, created_via: createdVia,
  };
  assertEntityRecord(record);
  return record;
}

/** Organization fields a cmdlet computes. A new record omits them (Organization declares them optional). */
const ORG_DERIVED_FIELDS = ['pov_alignment_derived'];

function buildOrgRecord(list: Record<string, unknown>[], input: AddInput, createdVia: object, iso: string): Record<string, unknown> {
  const f = input.fields ?? {};
  const template = list[0];
  const given: Record<string, unknown> = {
    id: nextNumber(list.map((r) => String(r.id)), 'org'), name: input.term, short_name: f.short_name ?? input.term, type: f.type,
    description: input.definition, status: 'active', created_at: iso, last_modified: iso,
    ...(f.url !== undefined ? { url: f.url } : {}), ...(f.headquarters !== undefined ? { headquarters: f.headquarters } : {}),
    ...(f.founded !== undefined ? { founded: f.founded } : {}),
  };
  const record: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(template ?? {})) {
    if (ORG_DERIVED_FIELDS.includes(k)) continue; // computed by a cmdlet; its type needs acc/saf/skp/provenance, so {} would break a reader
    record[k] = k in given ? given[k] : emptyLike(v);
  }
  for (const [k, v] of Object.entries(given)) if (!(k in record)) record[k] = v;
  record.created_via = createdVia;
  assertOrganizationRecord(record, template);
  return record;
}

/** The idempotency, version, name-rule and duplicate steps, in order; a refusal or an existing record ends the add. */
function precheck(kind: 'entity' | 'organization', p: LinkPaths, input: AddInput, opts: AddOptions, key: string, loaded: { version: string }, list: Record<string, unknown>[], file: string):
  AddResult | AddRefusal | { modes: { surface: string; mode: 'insensitive' | 'exact_case' }[] } {
  const prior = list.find((r) => (r.created_via as { key?: string } | undefined)?.key === key);
  if (prior) return { kind, id: String(prior.id), created: false };
  if (opts.expectedVersion !== undefined && opts.expectedVersion !== loaded.version) {
    return { refused: 'conflict', message: `${path.basename(file)} changed since it was read; reload and try again` };
  }
  const names = checkNames([input.term, ...input.aliases]);
  if (!names.ok) return { refused: 'name', surface: names.surface, rule: names.rule, reason: names.reason };
  return findDuplicate([input.term, ...input.aliases], loadAllItems(p)) ?? { modes: names.modes };
}

async function addEntityOrOrg(kind: 'entity' | 'organization', p: LinkPaths, input: AddInput, opts: AddOptions, key: string, now: Date): Promise<AddResult | AddRefusal> {
  const file = kind === 'entity' ? p.entitiesFile : p.organizationsFile;
  const root = dataRootOf(p);
  const loaded = readJsonFile<EntitiesDoc & OrgsDoc>(file, root);
  const list = (kind === 'entity' ? loaded.data.entities : loaded.data.organizations) as Record<string, unknown>[];
  const checked = precheck(kind, p, input, opts, key, loaded, list, file);
  if (!('modes' in checked) || 'kind' in checked) return checked as AddResult | AddRefusal;

  const iso = now.toISOString();
  const createdVia = { key, created_at: iso, created_by: input.actor };
  const record = kind === 'entity' ? buildEntityRecord(list, input, createdVia, iso) : buildOrgRecord(list, input, createdVia, iso);
  list.push(record);
  if (kind === 'entity') loaded.data.entity_count = list.length; else loaded.data.org_count = list.length;
  loaded.data.last_modified = iso;
  const text = loaded.serialize(loaded.data);
  try {
    atomicWrite(file, text, { expectedHash: loaded.version, root }); // re-hash first: the extraction CLIs write this file without our lock
  } catch (e) {
    if (isFileChanged(e)) return conflictRefusal(file);
    throw e;
  }
  const result: AddResult = { kind, id: String(record.id), created: true, modes: checked.modes };
  auditOrUndo(opts, {
    file, op: 'create', kind, id: String(record.id), glossary_entry_id: input.origin.entry_id, debate_ref: debateRefOf(input.origin.debate_id),
    actor: input.actor, contentHash: sha256Hex(JSON.stringify(record)), versionBefore: loaded.version, versionAfter: sha256Hex(text),
  }, () => {
    atomicWrite(file, loaded.text, { expectedHash: sha256Hex(text), root });
  });
  return result;
}

/** Non-identifying actor id on every term file and coinage note (CL t/1620#7 §3). The real actor goes to the audit line only. */
export const COINED_BY = 'desktop-admin';
const COINAGE_SOURCE = 't/1616';
const TERM_CANONICAL = /^[a-z][a-z0-9_]*$/;
const TERM_CANONICAL_MAX = 80;

/** Comp-Linguist's rules for the canonical form (t/1620#7 §2): starts with a letter, at most 80 characters. */
function refuseCanonical(term: string, canonical: string): AddRefusal | undefined {
  const refuse = (reason: string): AddRefusal => ({ refused: 'name', surface: term, rule: 'canonical_form', reason });
  if (!TERM_CANONICAL.test(canonical)) return refuse('the term must start with a letter and use letters, digits and spaces so it can become a dictionary key');
  if (canonical.length > TERM_CANONICAL_MAX) return refuse(`the term is too long to be a dictionary key (at most ${TERM_CANONICAL_MAX} characters)`);
  return undefined;
}

async function addVocabulary(p: LinkPaths, input: AddInput, opts: AddOptions, key: string, now: Date): Promise<AddResult | AddRefusal> {
  const canonical = canonicalFormOf(input.term);
  const badName = refuseCanonical(input.term, canonical);
  if (badName) return badName;
  const termFile = path.join(p.dictionaryStandardizedDir, `${canonical}.json`);
  const root = dataRootOf(p);
  const log = readCoinageLog(p.coinageLogFile, root);
  if (log.text.includes(`key ${key}`) && fileExists(termFile, root)) return { kind: 'vocabulary', id: `term:${canonical}`, created: false };
  const dup = findDuplicate([input.term, ...input.aliases], loadAllItems(p));
  if (dup) return dup;
  if (fileExists(termFile, root)) return { refused: 'duplicate', surface: input.term, existing: { kind: 'vocabulary', id: `term:${canonical}`, label: input.term, matchReason: 'exact' } };
  // A bare colloquial word is a different class (do_not_use_bare): its key may not become a standardized term.
  const colloquial = new DictionaryLoader(path.join(p.dictionaryStandardizedDir, '..')).listColloquial()
    .find((c) => c.colloquial_term.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') === canonical);
  if (colloquial) return { refused: 'name', surface: input.term, rule: 'colloquial', reason: `"${colloquial.colloquial_term}" is a colloquial word in the dictionary, not a standardized term` };

  const eol = log.eol;
  const date = now.toISOString().slice(0, 10);
  const camp = input.fields?.primary_camp_origin;
  const record: Record<string, unknown> = {
    $schema_version: '1.0.0', canonical_form: canonical, display_form: input.term, definition: input.definition,
    coined_for_taxonomy: true, primary_camp_origin: camp,
    rationale_for_coinage: 'Coined from a debate glossary definition by an administrator.',
    characteristic_phrases: [input.term, ...input.aliases], used_by_nodes: [], translates_from_colloquial: [],
    coinage_status: 'provisional', coined_at: date, coined_by: COINED_BY, coinage_log_ref: log.next,
  };
  assertTermRecord(record, termSchemaFile(p), root);
  const termText = JSON.stringify(record, null, 2).replace(/\n/g, eol) + eol;
  const flag = input.fields?.camp_fallback ? "; camp is the first opening speaker's (no debater introduced the term)" : '';
  const heading = `## ${date} New provisional terms (${COINAGE_SOURCE}, coined_by ${COINED_BY})`;
  const bullet =
    `- ${log.next}: **${canonical}** (${input.term}) — provisional, coined_by ${COINED_BY}, camp=${camp}. ` +
    `Added from debate_ref ${debateRefOf(input.origin.debate_id)} by desktop admin; key ${key}${flag}. Colloquial: none.`;
  const trimmed = log.text.replace(/\s+$/, '');
  const lastHeading = trimmed.split(/\r?\n/).filter((l) => l.startsWith('## ')).pop();
  const logText = lastHeading === heading ? `${trimmed}${eol}${bullet}${eol}` : `${trimmed}${eol}${eol}${heading}${eol}${eol}${bullet}${eol}`;
  atomicWrite(termFile, termText, { root });
  try {
    atomicWrite(p.coinageLogFile, logText, { expectedHash: sha256Hex(log.text), root });
  } catch (e) {
    try { removeFile(termFile, root); } catch { /* nothing to undo */ }
    if (isFileChanged(e)) return conflictRefusal(p.coinageLogFile);
    throw e;
  }
  const result: AddResult = { kind: 'vocabulary', id: `term:${canonical}`, created: true };
  auditOrUndo(opts, {
    file: termFile, op: 'create', kind: 'vocabulary', id: result.id, glossary_entry_id: input.origin.entry_id, debate_ref: debateRefOf(input.origin.debate_id),
    actor: input.actor, contentHash: sha256Hex(termText), versionBefore: '', versionAfter: sha256Hex(termText),
  }, () => {
    if (!sameBytes(termFile, termText, root)) throw fileChangedError(termFile); // the log is guarded by atomicWrite's expectedHash below
    atomicWrite(p.coinageLogFile, log.text, { expectedHash: sha256Hex(logText), root });
    removeFile(termFile, root);
  });
  return result;
}

/**
 * Add one term to the `kind` registry, live (D-80). Returns the created (or already-existing) item, or a
 * refusal that blocks the save with nothing written. THROWS an ActionableError on a missing or malformed
 * registry file or on a record the writer built wrongly; nothing is written then either.
 */
export async function addToRegistry(kind: AddKind, p: LinkPaths, input: AddInput, opts: AddOptions = {}): Promise<AddResult | AddRefusal> {
  const missing = requiredFields(kind, input);
  if (missing) return missing;
  const issues = checkGlossaryText({ term: input.term, aliases: input.aliases, definition: input.definition });
  for (const [field, text] of [['term', input.term], ['definition', input.definition], ...input.aliases.map((a, i) => [`aliases[${i}]`, a])] as [string, string][]) {
    if (text.includes(input.origin.debate_id)) issues.push({ field, message: 'must not contain the debate id' });
  }
  if (issues.length > 0) return { refused: 'text', issues };
  const key = glossaryAddKey(input.origin.debate_id, input.origin.entry_id);
  const now = (opts.now ?? (() => new Date()))();
  for (const f of [p.entitiesFile, p.organizationsFile, p.lineageFile, p.coinageLogFile]) {
    if (!fileExists(f, dataRootOf(p))) {
      throw new ActionableError({
        goal: `Add "${input.term}" to the ${kind} registry`,
        problem: `Registry file not found: ${f}`,
        location: 'lib/linkTargets/addEntry.ts addToRegistry',
        nextSteps: ['Check the data root points at a full ai-triad-data checkout', 'Nothing was written'],
      });
    }
  }
  return withLock(p.lockFile, () => (kind === 'vocabulary' ? addVocabulary(p, input, opts, key, now) : addEntityOrOrg(kind, p, input, opts, key, now)));
}

export const addEntity = (p: LinkPaths, i: AddInput, o?: AddOptions) => addToRegistry('entity', p, i, o);
export const addOrganization = (p: LinkPaths, i: AddInput, o?: AddOptions) => addToRegistry('organization', p, i, o);
export const addVocabularyTerm = (p: LinkPaths, i: AddInput, o?: AddOptions) => addToRegistry('vocabulary', p, i, o);

/** Type guard for callers. */
export const isRefusal = (r: AddResult | AddRefusal): r is AddRefusal => 'refused' in r;
