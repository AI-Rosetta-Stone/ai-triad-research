// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Desktop file IO for the debate glossary's admin layer (t/1530, HLD t1524 §3.1/§3.6).
// `debate-<id>-glossary.json` sits beside `debate-<id>.json` in the debates dir, the same
// pattern as `debate-<id>-comments.json`. No Electron imports, so it is unit-testable; debateIO.ts
// supplies the directory and the transcript length.
//
// Validation is Debate Engine's one lib validator (t/1527, lib/debate/debateGlossary.ts), shared with
// the server and the renderer, so the rules and the §4a condition 2 bounds cannot drift.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { ActionableError, errorMessage } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { renameSyncWithRetry } from '../../../lib/debate/persistence.js';
import { assertSafeId } from '../../../lib/electron-shared/safeId.js';
import { validateDebateGlossary } from '../../../lib/debate/debateGlossary.js';
import { DESKTOP_ADMIN_ACTOR, stampDesktopAudit } from './glossaryAudit.js';
import type { DebateGlossary, LoadedDebateGlossary, SavedDebateGlossary } from './debateGlossaryTypes.js';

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

/** Validate through the lib validator. Returns the cleaned glossary (unknown keys dropped); throws an
 *  ActionableError naming every failing field. `transcriptLength` bounds source_turns and first_turn. */
export function checkDebateGlossary(g: unknown, debateId: string, transcriptLength: number, allowNonEntityLinks = false): DebateGlossary {
  const result = validateDebateGlossary(g, { transcriptLength, allowNonEntityLinks });
  if (!result.ok) {
    const list = result.issues.map((i) => (i.field ? `${i.field} ${i.message}` : i.message)).join('; ');
    refuse(`the glossary is invalid: ${list}`, ['Correct the named fields and save again']);
  }
  if (result.glossary.debate_id !== debateId) {
    refuse(`debate_id "${result.glossary.debate_id}" does not match the debate "${debateId}"`, ['Save the glossary under its own debate']);
  }
  return result.glossary;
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

/** An entry the renderer sent without updated_at gets the time now before validation, like the server's PUT:
 *  the stamp is the main process's, so the renderer need not (and cannot usefully) send one. */
export function fillUpdatedAt(g: unknown, nowIso: string): unknown {
  const entries = (g as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return g;
  return {
    ...(g as object),
    entries: entries.map((e) => (typeof e === 'object' && e !== null && (e as { updated_at?: unknown }).updated_at === undefined ? { ...e, updated_at: nowIso } : e)),
  };
}

/** The save's optimistic check (HLD §4a condition 8): another window saved since this one loaded. */
export function assertBaseVersion(current: string, baseVersion: string): void {
  if (current === baseVersion) return;
  throw new ActionableError({
    goal: 'Save the debate glossary',
    problem: 'The glossary changed since it was loaded (another window saved it)',
    location: LOCATION,
    nextSteps: ['Reload the glossary, reapply your edit and save again'],
  });
}

/** The version of the glossary file on disk now ('' when there is none). */
export function currentGlossaryVersion(dir: string, debateId: string): string {
  const filePath = path.join(dir, glossaryFileName(debateId));
  return fs.existsSync(filePath) ? versionOf(fs.readFileSync(filePath, 'utf-8')) : '';
}

export interface SaveGlossaryOptions {
  /** Test seam: the time stamped on new and changed entries (ISO). */
  now?: string;
  /** Test seam: who approved (default: the local desktop admin). */
  actor?: string;
  /** Accept a non-entity link (the GLOSSARY_LINK_KINDS flag, t/1616). Default false. */
  allowNonEntityLinks?: boolean;
}

/** Validate, stamp who and when (main's, never the renderer's), check `baseVersion` against the file on disk,
 *  write atomically. A mismatch means another window saved since this one loaded: refuse so the caller
 *  reloads (HLD §4a condition 8). */
export function saveGlossaryFile(
  dir: string,
  debateId: string,
  glossary: unknown,
  baseVersion: string,
  transcriptLength: number,
  opts: SaveGlossaryOptions = {},
): SavedDebateGlossary {
  const fileName = glossaryFileName(debateId);
  const nowIso = opts.now ?? new Date().toISOString();
  const clean = checkDebateGlossary(fillUpdatedAt(glossary, nowIso), debateId, transcriptLength, opts.allowNonEntityLinks);
  const filePath = path.join(dir, fileName);
  const currentText = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : null;
  assertBaseVersion(currentText === null ? '' : versionOf(currentText), baseVersion);
  const previous = currentText === null ? null : loadGlossaryFile(dir, debateId).glossary;
  const text = JSON.stringify(stampDesktopAudit(previous, clean, opts.actor ?? DESKTOP_ADMIN_ACTOR, nowIso), null, 2);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, text, 'utf-8');
  renameSyncWithRetry(tmpPath, filePath);
  return { version: versionOf(text) };
}
