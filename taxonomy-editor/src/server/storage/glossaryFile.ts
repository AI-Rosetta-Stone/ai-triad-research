// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1528 (t/1524 B): the pure half of the debate glossary admin file `debate-<id>-glossary.json`: the empty file,
 * the audit stamping (who and when, kept server-side), the strip for public reads, and write validation through
 * the ONE validator in lib/debate/debateGlossary.ts (t/1527). The I/O half (versioned reads and writes over a
 * StorageBackend) is in debateStore.ts, which owns the private versioning helpers; both the user-dir functions
 * and Community's community-dir variant (t/1534) call it.
 *
 * The shared type is the glossary itself. The stored file adds three server-side fields to it: `_saveVersion` (a number,
 * like the comments files; a mismatch on write is the 409, condition 8) and the last writer, `updated_by` / `updated_at`.
 * `updated_by` and every entry's `approved_by` are server-side only and are stripped from every non-admin read.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { validateDebateGlossary, type DebateGlossary, type DebateGlossaryEntry } from '../../../../lib/debate/debateGlossary.js';

export type { DebateGlossary, DebateGlossaryEntry };

/** What is stored: the shared glossary plus the server-side version and last-writer fields. */
export interface GlossaryFile extends DebateGlossary {
  _saveVersion?: number;
  updated_by?: string;
  updated_at?: string;
}

export function emptyGlossary(debateId: string): GlossaryFile {
  return { schema_version: 1, debate_id: debateId, entries: [], _saveVersion: 0 };
}

/** The read for anyone who is not an admin: no approved_by on entries, no updated_by on the file. */
export function stripAdminFields(g: GlossaryFile): GlossaryFile {
  const { updated_by: _updatedBy, ...file } = g;
  return { ...file, entries: g.entries.map(({ approved_by: _approvedBy, ...entry }) => entry) };
}

function sameContent(a: DebateGlossaryEntry, b: DebateGlossaryEntry): boolean {
  const norm = (e: DebateGlossaryEntry): string => {
    const { approved_by: _by, updated_at: _at, ...rest } = e;
    return JSON.stringify(Object.keys(rest).sort().map(k => [k, (rest as Record<string, unknown>)[k]]));
  };
  return norm(a) === norm(b);
}

/**
 * The write the server will store: every entry that is new or changed against `previous` is stamped with the
 * actor and the time (whatever the client sent in approved_by/updated_at is overwritten, never trusted); an
 * unchanged entry keeps the earlier stamp. The file records the last writer. Version is set by the caller's store.
 */
export function stampAudit(previous: GlossaryFile | null, next: DebateGlossary, actor: string, nowIso: string): GlossaryFile {
  const before = new Map((previous?.entries ?? []).map(e => [e.id, e]));
  const entries = next.entries.map((e) => {
    const old = before.get(e.id);
    if (old && sameContent(old, e)) {
      const kept: DebateGlossaryEntry = { ...e, updated_at: old.updated_at };
      if (old.approved_by !== undefined) kept.approved_by = old.approved_by; else delete kept.approved_by;
      return kept;
    }
    return { ...e, approved_by: actor, updated_at: nowIso };
  });
  return { ...next, entries, updated_by: actor, updated_at: nowIso };
}

/**
 * Validates a glossary about to be written with the shared validator and returns its known fields only. `updated_at` is
 * server-stamped, so an entry that arrives without one gets the time now before validation (a malformed one is still rejected).
 * `transcriptLength` bounds source_turns when the caller has the debate. `allowNonEntityLinks` is the caller's per-request flag (default off).
 */
export function validateForWrite(
  data: unknown, debateId: string, nowIso: string, opts?: { turnCount?: number; allowNonEntityLinks?: boolean },
): { ok: true; glossary: DebateGlossary } | { ok: false; problems: string[] } {
  const filled = typeof data === 'object' && data !== null && Array.isArray((data as { entries?: unknown }).entries)
    ? { ...data, entries: (data as { entries: unknown[] }).entries.map(e => (typeof e === 'object' && e !== null && (e as { updated_at?: unknown }).updated_at === undefined ? { ...e, updated_at: nowIso } : e)) }
    : data;
  const res = validateDebateGlossary(filled, { transcriptLength: opts?.turnCount, allowNonEntityLinks: opts?.allowNonEntityLinks === true });
  if (!res.ok) return { ok: false, problems: res.issues.map(i => (i.field ? `${i.field}: ${i.message}` : i.message)) };
  if (res.glossary.debate_id !== debateId) return { ok: false, problems: ['debate_id: must match the debate'] };
  return { ok: true, glossary: res.glossary };
}

/** The 400 for an invalid write. Never written; the messages say what to fix. */
export function invalidGlossaryError(debateId: string, problems: string[]): ActionableError {
  return Object.assign(new ActionableError({
    goal: 'Save the debate glossary',
    problem: `The glossary for debate ${debateId} is not valid: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? ` (+${problems.length - 5} more)` : ''}`,
    location: 'server/storage/glossaryFile.ts → validateGlossary',
    nextSteps: ['Fix the listed fields and save again'],
  }), { statusCode: 400, code: 'invalid_glossary', problems });
}
