// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133: JSON Schema validation at the stage boundaries (Candidate, Proposal, Replay result) and the finding id.
// A small validator for the draft-07 subset the three schemas use (type, enum, const, required, properties, additionalProperties,
// items, minItems, maxItems, uniqueItems, minimum, maximum, minLength, maxLength, pattern): the repo has no JSON Schema library
// among the cohesion dependencies and model output is untrusted, so the checker stays small enough to read in one sitting.

import fs from 'node:fs';
import path from 'node:path';
import { TOOL_DIR, actionableError, readJson, sha256 } from './util.mjs';

const SCHEMA_DIR = path.join(TOOL_DIR, 'config', 'schemas');
export const SCHEMA_NAMES = Object.freeze({ candidate: 'candidate.schema.json', proposal: 'proposal.schema.json', 'replay-result': 'replay-result.schema.json' });

const cache = new Map();
export function loadSchema(name) {
  if (!SCHEMA_NAMES[name]) throw actionableError({ goal: 'Load a cohesion schema', problem: `unknown schema "${name}"`, location: SCHEMA_DIR, nextSteps: [`Use one of: ${Object.keys(SCHEMA_NAMES).join(', ')}`] });
  if (!cache.has(name)) cache.set(name, readJson(path.join(SCHEMA_DIR, SCHEMA_NAMES[name]), `Load the ${name} schema`));
  return cache.get(name);
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) => (t === 'number' ? typeof v === 'number' && Number.isFinite(v) : t === 'integer' ? Number.isInteger(v) : typeOf(v) === t);

/** Validates `value` against `schema`; returns a list of "path: problem" strings (empty when valid). */
export function validate(schema, value, at = '$') {
  const errs = [];
  const types = schema.type === undefined ? null : [].concat(schema.type);
  if (types && !types.some((t) => isType(value, t))) return [`${at}: expected ${types.join(' or ')}, got ${typeOf(value)}`];
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errs.push(`${at}: must be one of ${JSON.stringify(schema.enum)}`);
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) errs.push(`${at}: must equal ${JSON.stringify(schema.const)}`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${at}: ${value} is below the minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${at}: ${value} is above the maximum ${schema.maximum}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${at}: longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) errs.push(`${at}: does not match ${schema.pattern}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${at}: more than ${schema.maxItems} items`);
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) errs.push(`${at}: items are not unique`);
    if (schema.items) value.forEach((v, i) => errs.push(...validate(schema.items, v, `${at}[${i}]`)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const k of schema.required ?? []) if (!(k in value)) errs.push(`${at}: missing required property "${k}"`);
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) errs.push(...validate(props[k], v, `${at}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${at}: unexpected property "${k}"`);
    }
  }
  return errs;
}

/** Validates against a named schema; throws an ActionableError listing up to 8 problems. Returns the value. */
export function assertValid(name, value, location) {
  const errs = validate(loadSchema(name), value);
  if (errs.length) {
    throw actionableError({
      goal: `Validate a ${name} record at a stage boundary`,
      problem: `${errs.length} schema problem(s): ${errs.slice(0, 8).join('; ')}`,
      location,
      nextSteps: [`Fix the producer so the record matches config/schemas/${SCHEMA_NAMES[name]}`, 'A proposal that fails once is re-asked once, then dropped with a WARN'],
    });
  }
  return value;
}

/** Reads a candidate file and validates it (the Nominate-to-Judge boundary, read side). */
export function readCandidate(file) {
  return assertValid('candidate', JSON.parse(fs.readFileSync(file, 'utf8')), file);
}

/**
 * A finding's id: a hash of kind, sorted file paths and sorted symbol names (spec, Identity). No line numbers, so an unrelated edit above a
 * function does not create a new finding. 12 hex characters. Symbols in multi-file findings are written `<path>#<name>`.
 */
export function findingId({ kind, paths, symbols = [] }) {
  const uniq = (xs) => [...new Set(xs)].sort();
  return sha256(`${kind}\n${uniq(paths).join('\n')}\n${uniq(symbols).join('\n')}`).slice(0, 12);
}
