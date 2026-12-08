// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Text and record guards for the registry writers (t/1620; HLD §10.3, §13.5, Security (a)).

import fs from 'node:fs';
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
export function assertTermRecord(r: Record<string, unknown>, schemaFile: string): void {
  let schema: object;
  try {
    schema = JSON.parse(fs.readFileSync(schemaFile, 'utf-8')) as object;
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
