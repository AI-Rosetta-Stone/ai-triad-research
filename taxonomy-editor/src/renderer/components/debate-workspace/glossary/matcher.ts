// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (HLD t/1524 §3.3, SO condition 3): the glossary matcher and the layer merge. INTERFACE-FIRST: the real
// `findGlossaryMatches` is Debate Engine's (t/1527, lib/debate); this has the same signature so the swap is an import change.
// Built from literals (indexOf), never a compiled user regex, so user text cannot cause backtracking. Longest match first,
// case-insensitive, word boundaries, no overlaps, every occurrence. Ties: admin beats generated, then the longer term,
// then the first id.

import type { DebateGlossaryEntry } from './types';

export interface GlossaryMatch { start: number; end: number; entryId: string }

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const isWordChar = (ch: string | undefined): boolean => ch !== undefined && ch !== '' && WORD_CHAR.test(ch);

/** The surface forms of an entry (term plus aliases), trimmed, lower-cased, non-empty. */
function forms(e: DebateGlossaryEntry): string[] {
  return [e.term, ...e.aliases].map(s => s.trim().toLowerCase()).filter(Boolean);
}

export function findGlossaryMatches(text: string, entries: DebateGlossaryEntry[]): GlossaryMatch[] {
  if (!text || entries.length === 0) return [];
  const lower = text.toLowerCase();
  // toLowerCase can change length for a few characters; fall back to no matching rather than mis-slicing.
  if (lower.length !== text.length) return [];
  type Cand = { start: number; end: number; entryId: string; admin: number; len: number; order: number };
  const cands: Cand[] = [];
  entries.forEach((e, order) => {
    for (const f of forms(e)) {
      let from = 0;
      for (;;) {
        const i = lower.indexOf(f, from);
        if (i === -1) break;
        const end = i + f.length;
        if (!isWordChar(lower[i - 1]) && !isWordChar(lower[end])) {
          cands.push({ start: i, end, entryId: e.id, admin: e.origin === 'admin' ? 1 : 0, len: f.length, order });
        }
        from = i + 1;
      }
    }
  });
  // Longest first; ties: admin, then first entry in the list (ids sort identically for the merged list).
  cands.sort((a, b) => b.len - a.len || b.admin - a.admin || a.order - b.order || a.start - b.start);
  const taken: Cand[] = [];
  for (const c of cands) {
    if (!taken.some(t => c.start < t.end && t.start < c.end)) taken.push(c);
  }
  return taken.sort((a, b) => a.start - b.start).map(({ start, end, entryId }) => ({ start, end, entryId }));
}

/** The normalised key under which an admin entry replaces or suppresses a generated one (SO condition 3, 8). */
export function normTerm(term: string): string {
  return term.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Merge the generated layer (session.glossary) with the admin layer (HLD §3.1): an admin entry replaces the generated entry
 * with the same normalised TERM (never via an admin alias); `suppressed` hides it and is itself never marked.
 */
export function mergeGlossaryLayers(
  generated: readonly DebateGlossaryEntry[] | undefined,
  admin: readonly DebateGlossaryEntry[] | undefined,
): DebateGlossaryEntry[] {
  const adminList = admin ?? [];
  const replaced = new Set(adminList.map(a => normTerm(a.term)));
  const out = (generated ?? []).filter(g => !replaced.has(normTerm(g.term)));
  for (const a of adminList) if (!a.suppressed) out.push(a);
  return out.filter(e => !e.suppressed);
}

/** The turns where an entry's forms occur, for the editor's 'Appears in' line. `texts` is one string per turn index. */
export function turnsMentioning(texts: readonly { turn: number; text: string }[], term: string, aliases: string[]): number[] {
  const probe: DebateGlossaryEntry = {
    id: 'probe', term, aliases, kind: 'text', origin: 'admin', source_turns: [], updated_at: '',
  };
  return texts.filter(t => findGlossaryMatches(t.text, [probe]).length > 0).map(t => t.turn);
}
