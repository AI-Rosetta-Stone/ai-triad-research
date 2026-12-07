// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Desktop file IO for the debate glossary's admin layer (t/1530, HLD t1524 §3.1/§3.6).
// `debate-<id>-glossary.json` sits beside `debate-<id>.json` in the debates dir, the same
// pattern as `debate-<id>-comments.json`. No Electron imports, so it is unit-testable; debateIO.ts
// supplies the directory and the transcript length.
//
// The validator below is a STAND-IN for Debate Engine's lib validator (t/1527, HLD §3.2). It
// enforces the same rules, including the §4a condition 2 bounds. Swap to the lib export when it
// lands; the messages name the failing field either way.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { ActionableError, errorMessage } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { renameSyncWithRetry } from '../../../lib/debate/persistence.js';
import { assertSafeId } from '../../../lib/electron-shared/safeId.js';
import { parseEntityRef } from '../../../lib/entities/types.js';
import type { DebateGlossary, DebateGlossaryEntry, LoadedDebateGlossary, SavedDebateGlossary } from './debateGlossaryTypes.js';

export const GLOSSARY_MAX_ENTRIES = 200;
export const GLOSSARY_MAX_FILE_BYTES = 512 * 1024;
export const GLOSSARY_MAX_TERM_CHARS = 80;
export const GLOSSARY_MAX_ALIASES = 10;
export const GLOSSARY_MAX_DEFINITION_WORDS = 60;

const LOCATION = 'debateGlossaryIO';

export function glossaryFileName(debateId: string): string {
  assertSafeId(debateId, 'debate id');
  return `debate-${debateId}-glossary.json`;
}

function refuse(problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal: 'Save the debate glossary', problem, location: LOCATION, nextSteps });
}

function versionOf(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function isPlainText(s: string): boolean {
  // Definitions render as text: no HTML, no Markdown links (HLD §4a condition 6).
  return !/[<>]/.test(s) && !/\]\(/.test(s) && !/\[[^\]]*\]\[/.test(s);
}

function checkString(field: string, value: unknown, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    refuse(`${field} must be a string of 1-${max} characters`, [`Correct ${field} and save again`]);
  }
  return value;
}

function checkTurns(field: string, value: unknown, transcriptLength: number): void {
  if (!Array.isArray(value)) refuse(`${field} must be an array of transcript indexes`, [`Correct ${field} and save again`]);
  for (const n of value as unknown[]) {
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) >= transcriptLength) {
      refuse(`${field} has ${String(n)}, which is not a transcript index in 0-${transcriptLength - 1}`, [`Use only turns that exist in this debate`]);
    }
  }
}

function checkDefinition(at: string, e: DebateGlossaryEntry): void {
  const hasDef = e.definition !== undefined;
  const hasRef = e.entity_ref !== undefined;
  if (e.kind === 'text') {
    if (!hasDef || hasRef) refuse(`${at}: a text entry needs a definition and no entity_ref`, ['Set definition, or change kind to entity']);
    if (typeof e.definition !== 'string') refuse(`${at}.definition must be text`, ['Write a definition']);
    const words = e.definition.trim().split(/\s+/).filter(Boolean).length;
    if (words === 0) refuse(`${at}.definition must be non-empty text`, ['Write a definition']);
    if (words > GLOSSARY_MAX_DEFINITION_WORDS) refuse(`${at}.definition is ${words} words; the limit is ${GLOSSARY_MAX_DEFINITION_WORDS}`, ['Shorten the definition']);
    if (!isPlainText(e.definition as string)) refuse(`${at}.definition must be plain text: no HTML, Markdown links or angle brackets`, ['Remove the markup']);
  } else {
    if (!hasRef || hasDef) refuse(`${at}: an entity entry needs an entity_ref and no definition`, ['Set entity_ref, or change kind to text']);
    if (typeof e.entity_ref !== 'string' || parseEntityRef(e.entity_ref)?.kind !== 'entity') refuse(`${at}.entity_ref must be an entity reference like ent-467`, ['Pick an entity from the suggestions']);
  }
}

function checkEntry(raw: unknown, i: number, transcriptLength: number, seen: Set<string>): void {
  const at = `entries[${i}]`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) refuse(`${at} must be an object`, ['Correct the entry']);
  const e = raw as DebateGlossaryEntry;
  const id = checkString(`${at}.id`, e.id, 120);
  if (!id.startsWith('g-')) refuse(`${at}.id must start with "g-"`, ['Use g-<slug of term>']);
  if (seen.has(id)) refuse(`${at}.id "${id}" is used twice`, ['Make entry ids unique']);
  seen.add(id);
  checkString(`${at}.term`, e.term, GLOSSARY_MAX_TERM_CHARS);
  if (!Array.isArray(e.aliases) || e.aliases.length > GLOSSARY_MAX_ALIASES) refuse(`${at}.aliases must be an array of at most ${GLOSSARY_MAX_ALIASES}`, ['Remove aliases']);
  e.aliases.forEach((a, j) => checkString(`${at}.aliases[${j}]`, a, GLOSSARY_MAX_TERM_CHARS));
  if (e.kind !== 'text' && e.kind !== 'entity') refuse(`${at}.kind must be "text" or "entity"`, ['Correct kind']);
  if (e.origin !== 'ai' && e.origin !== 'admin') refuse(`${at}.origin must be "ai" or "admin"`, ['Correct origin']);
  checkDefinition(at, e);
  checkTurns(`${at}.source_turns`, e.source_turns, transcriptLength);
  if (e.first_turn !== undefined) checkTurns(`${at}.first_turn`, [e.first_turn], transcriptLength);
  if (typeof e.updated_at !== 'string' || Number.isNaN(Date.parse(e.updated_at))) refuse(`${at}.updated_at must be an ISO date`, ['Set updated_at']);
}

/** Throws ActionableError naming the first invalid field. `transcriptLength` bounds source_turns. */
export function validateDebateGlossary(g: unknown, debateId: string, transcriptLength: number): asserts g is DebateGlossary {
  if (typeof g !== 'object' || g === null) refuse('the glossary must be an object', ['Send {schema_version, debate_id, entries}']);
  const d = g as DebateGlossary;
  if (d.schema_version !== 1) refuse('schema_version must be 1', ['Set schema_version to 1']);
  if (d.debate_id !== debateId) refuse(`debate_id "${String(d.debate_id)}" does not match the debate "${debateId}"`, ['Save the glossary under its own debate']);
  if (!Array.isArray(d.entries)) refuse('entries must be an array', ['Set entries']);
  if (d.entries.length > GLOSSARY_MAX_ENTRIES) refuse(`entries has ${d.entries.length}; the limit is ${GLOSSARY_MAX_ENTRIES}`, ['Remove entries']);
  const seen = new Set<string>();
  d.entries.forEach((e, i) => checkEntry(e, i, transcriptLength, seen));
}

export function emptyDebateGlossary(debateId: string): DebateGlossary {
  return { schema_version: 1, debate_id: debateId, entries: [] };
}

export function loadGlossaryFile(dir: string, debateId: string): LoadedDebateGlossary {
  const filePath = path.join(dir, glossaryFileName(debateId));
  if (!fs.existsSync(filePath)) return { glossary: emptyDebateGlossary(debateId), version: '' };
  const raw = fs.readFileSync(filePath, 'utf-8');
  try {
    return { glossary: JSON.parse(raw.replace(/^﻿/, '')) as DebateGlossary, version: versionOf(raw) };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debateGlossaryIO', level: 'error',
      message: `${path.basename(filePath)} is not valid JSON`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw new ActionableError({
      goal: 'Load the debate glossary',
      problem: `${path.basename(filePath)} is not valid JSON (${errorMessage(err)})`,
      innerError: err,
      location: LOCATION,
      nextSteps: ['Fix or delete the file; the generated glossary in the debate itself is unaffected'],
    });
  }
}

/** Validate, check `baseVersion` against the file on disk, write atomically. A mismatch means
 *  another window saved since this one loaded: refuse so the caller reloads (HLD §4a condition 8). */
export function saveGlossaryFile(
  dir: string,
  debateId: string,
  glossary: unknown,
  baseVersion: string,
  transcriptLength: number,
): SavedDebateGlossary {
  const fileName = glossaryFileName(debateId);
  validateDebateGlossary(glossary, debateId, transcriptLength);
  const text = JSON.stringify(glossary, null, 2);
  if (Buffer.byteLength(text, 'utf8') > GLOSSARY_MAX_FILE_BYTES) {
    refuse(`the glossary file would be over ${GLOSSARY_MAX_FILE_BYTES} bytes`, ['Shorten definitions or remove entries']);
  }
  const filePath = path.join(dir, fileName);
  const current = fs.existsSync(filePath) ? versionOf(fs.readFileSync(filePath, 'utf-8')) : '';
  if (current !== baseVersion) {
    throw new ActionableError({
      goal: 'Save the debate glossary',
      problem: 'The glossary changed since it was loaded (another window saved it)',
      location: LOCATION,
      nextSteps: ['Reload the glossary, reapply your edit and save again'],
    });
  }
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, text, 'utf-8');
  renameSyncWithRetry(tmpPath, filePath);
  return { version: versionOf(text) };
}
