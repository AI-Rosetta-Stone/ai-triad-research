// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Text and record guards for the registry writers (t/1620; HLD §10.3, §13.5, Security (a)).

import { readText } from './linkFiles.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { ActionableError, errorMessage } from '../debate/errors.js';
import { glossaryEntryId, validateDebateGlossary } from '../debate/debateGlossary.js';
import type { EntityType, DolceCategory } from '../entities/types.js';

export interface TextIssue { field: string; message: string }

/**
 * The glossary plain-text validator and its bounds, applied to a new entry's term, aliases and definition
 * (they reach prompts). Reuses validateDebateGlossary on a one-entry glossary instead of copying its rules.
 */
export function checkGlossaryText(input: { term: string; aliases: string[]; definition: string }): TextIssue[] {
  const result = validateDebateGlossary({
    schema_version: 1,
    debate_id: 'link-registry-add',
    entries: [{
      id: glossaryEntryId(input.term), term: input.term, aliases: input.aliases, kind: 'text', definition: input.definition,
      origin: 'admin', source_turns: [], updated_at: new Date().toISOString(),
    }],
  });
  if (result.ok) return [];
  return result.issues.map((i) => ({ field: i.field.replace(/^entries\[0\]\./, ''), message: i.message }));
}

export const ORG_URL_MAX_CHARS = 300;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** A refusal for one optional organization field: the field name and why. */
export interface FieldIssue { field: string; message: string }

/**
 * The optional organization fields reach a live record and short_name is served on the public card (Security t/1626), so
 * they get the glossary plain-text rule (length, control characters, HTML) and, for url, an http/https parse with no
 * credentials. Returns the first problem, or undefined.
 */
export function checkOrgFields(f: {
  short_name?: unknown; url?: unknown; headquarters?: unknown; founded?: unknown; allow_short_name?: unknown;
}, debateId: string): FieldIssue | undefined {
  for (const field of ['short_name', 'headquarters'] as const) {
    const v = f[field];
    if (v === undefined) continue;
    if (typeof v !== 'string') return { field, message: `${field} must be text` };
    const issue = checkGlossaryText({ term: v, aliases: [], definition: 'placeholder' })[0];
    if (issue) return { field, message: `${field} ${issue.message}` };
    if (debateId && v.includes(debateId)) return { field, message: `${field} must not contain the debate id` };
  }
  if (f.url !== undefined) {
    const message = urlProblem(f.url);
    if (message) return { field: 'url', message };
  }
  if (f.allow_short_name !== undefined && typeof f.allow_short_name !== 'boolean') {
    return { field: 'allow_short_name', message: 'allow_short_name must be true or false' };
  }
  if (f.founded !== undefined && (!Number.isInteger(f.founded) || (f.founded as number) < 1000 || (f.founded as number) > 2100)) {
    return { field: 'founded', message: 'founded must be a year between 1000 and 2100' };
  }
  return undefined;
}

function urlProblem(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.trim() === '') return 'url must be text';
  if (v.length > ORG_URL_MAX_CHARS) return `url must be at most ${ORG_URL_MAX_CHARS} characters`;
  if (CONTROL_RE.test(v) || /\s/.test(v)) return 'url must not contain spaces or control characters';
  let u: URL;
  try { u = new URL(v); } catch { return 'url must be a full http or https address'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'url must start with http:// or https://';
  if (u.username !== '' || u.password !== '') return 'url must not contain a user name or password';
  if (u.hostname === '') return 'url must name a host';
  return undefined;
}

export const ENTITY_TYPES: readonly EntityType[] = ['person', 'artifact', 'event', 'legislation', 'institution'];
/** The corpus's 1:1 entity_type -> dolce_category mapping (467 entities, no exception). */
export const DOLCE_FOR_TYPE: Record<EntityType, DolceCategory> = {
  person: 'agentive-physical-object',
  artifact: 'non-agentive-functional-artifact',
  event: 'perdurant',
  legislation: 'normative-description',
  institution: 'non-agentive-social-object',
};
export const ORG_TYPES = [
  'corporate', 'regulatory', 'advocacy', 'civil_society', 'research_lab', 'academic', 'think_tank', 'intergovernmental', 'standards_body',
] as const;

function invalid(what: string, problem: string): never {
  throw new ActionableError({
    goal: `Add a ${what} to its registry`,
    problem: `The record this write built is not valid: ${problem}`,
    location: 'lib/linkTargets/recordValidation.ts',
    nextSteps: ['This is a bug in the writer, not in your input: nothing was written', 'Report it to Shared Lib with the term you were adding'],
  });
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isStrArray = (v: unknown): boolean => Array.isArray(v) && v.every((s) => typeof s === 'string');

/** Structural check of a new entity record against {@link import('../entities/types.js').Entity}. THROWS on a bug. */
export function assertEntityRecord(r: Record<string, unknown>): void {
  if (!/^ent-\d{3,}$/.test(String(r.id))) invalid('entity', 'id must be ent-NNN');
  if (!isStr(r.name)) invalid('entity', 'name is empty');
  if (!isStrArray(r.aliases)) invalid('entity', 'aliases must be strings');
  if (!ENTITY_TYPES.includes(r.entity_type as EntityType)) invalid('entity', 'entity_type is not in the closed list');
  if (r.dolce_category !== DOLCE_FOR_TYPE[r.entity_type as EntityType]) invalid('entity', 'dolce_category does not match entity_type');
  if (!isStr(r.description)) invalid('entity', 'description is empty');
  if (r.status !== 'approved') invalid('entity', "status must be 'approved'");
  if (!isStr(r.created_at) || !isStr(r.last_modified)) invalid('entity', 'created_at and last_modified are required');
}

const typeTag = (v: unknown): string => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

/**
 * Structural check of a new organization record: the required fields, plus every key the registry's own first
 * record carries with a value of the same kind (the registry has no executable schema).
 */
export function assertOrganizationRecord(r: Record<string, unknown>, template: Record<string, unknown> | undefined): void {
  if (!/^org-\d{3,}$/.test(String(r.id))) invalid('organization', 'id must be org-NNN');
  if (!isStr(r.name) || !isStr(r.short_name)) invalid('organization', 'name and short_name are required');
  if (!(ORG_TYPES as readonly string[]).includes(String(r.type))) invalid('organization', 'type is not in the closed list');
  if (!isStr(r.description)) invalid('organization', 'description is empty');
  if (r.status !== 'active') invalid('organization', "status must be 'active'");
  if (!isStr(r.created_at) || !isStr(r.last_modified)) invalid('organization', 'created_at and last_modified are required');
  assertMatchesTemplate(r, template);
}

function assertMatchesTemplate(r: Record<string, unknown>, template: Record<string, unknown> | undefined): void {
  for (const [k, v] of Object.entries(template ?? {})) {
    if (k === 'pov_alignment_derived') continue; // derived by a cmdlet; a new record omits it
    if (!(k in r)) invalid('organization', `missing field ${k}`);
    // null stands for "unset" and may take its own kind later; only a defined template value pins the kind
    if (v !== null && r[k] !== null && typeTag(r[k]) !== typeTag(v)) invalid('organization', `field ${k} must be ${typeTag(v)}`);
  }
}

/** Validate a vocabulary term file against the dictionary's own JSON schema (dictionary/schema/standardized_term.schema.json). */
export function assertTermRecord(r: Record<string, unknown>, schemaFile: string, root?: string): void {
  let schema: object;
  try {
    schema = JSON.parse(readText(schemaFile, root)) as object;
  } catch (e) {
    throw new ActionableError({
      goal: 'Add a vocabulary term to the dictionary',
      problem: `The dictionary term schema could not be read at ${schemaFile}: ${errorMessage(e)}`,
      innerError: e,
      location: 'lib/linkTargets/recordValidation.ts assertTermRecord',
      nextSteps: ['Check the data root points at a full ai-triad-data checkout', 'Nothing was written'],
    });
  }
  const validate = new Ajv2020({ allErrors: true, strict: false, validateFormats: false }).compile(schema);
  if (!validate(r)) invalid('vocabulary term', (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; '));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.coined_at))) invalid('vocabulary term', 'coined_at must be YYYY-MM-DD');
}
