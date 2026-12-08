// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Who approved a glossary entry, stamped by the main process (t/1565, HLD §4a condition 9). The renderer
// is not trusted with it: whatever `approved_by` or `updated_at` it sends for a new or changed entry is
// overwritten here, and an unchanged entry keeps its earlier stamp. Mirrors the server's stampAudit
// (src/server/storage/glossaryFile.ts); main cannot import server code. Pure, so unit-testable.

import type { DebateGlossary, DebateGlossaryEntry } from '../../../lib/debate/debateGlossary.js';

/** Desktop has one local admin and no account id (HLD §3.6: admin is always true on desktop). */
export const DESKTOP_ADMIN_ACTOR = 'desktop-admin';

function sameContent(a: DebateGlossaryEntry, b: DebateGlossaryEntry): boolean {
  const norm = (e: DebateGlossaryEntry): string => {
    const { approved_by: _by, updated_at: _at, ...rest } = e;
    return JSON.stringify(Object.keys(rest).sort().map((k) => [k, (rest as Record<string, unknown>)[k]]));
  };
  return norm(a) === norm(b);
}

export function stampDesktopAudit(
  previous: DebateGlossary | null,
  next: DebateGlossary,
  actor: string,
  nowIso: string,
): DebateGlossary {
  const before = new Map((previous?.entries ?? []).map((e) => [e.id, e]));
  const entries = next.entries.map((e) => {
    const old = before.get(e.id);
    if (old && sameContent(old, e)) {
      const kept: DebateGlossaryEntry = { ...e, updated_at: old.updated_at };
      if (old.approved_by !== undefined) kept.approved_by = old.approved_by;
      else delete kept.approved_by;
      return kept;
    }
    return { ...e, approved_by: actor, updated_at: nowIso };
  });
  return { ...next, entries };
}
