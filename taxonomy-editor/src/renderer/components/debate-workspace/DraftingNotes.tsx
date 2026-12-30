// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3797 (D-333, t/3778#10): small wording gaps, folded under their part, so they do not bury the problems a critic would fight over. One entry
// per quoted passage, however many viewpoints noted it. Contradictions and impossible asks are problems (from_wording), so never listed here.
// Notes never count as opposition.

import type { DraftPart } from '@lib/debate/draftTest/types';

export interface NoteEntry { key: string; quote: string; notes: string[]; by: string[] }

const same = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

export function draftingNotesOf(part: DraftPart): NoteEntry[] {
  const byQuote = new Map<string, NoteEntry>();
  for (const n of part.notes ?? []) {
    if (n.kind === 'contradiction' || n.kind === 'impossible') continue;
    const key = same(n.quote);
    const entry = byQuote.get(key) ?? { key, quote: n.quote, notes: [], by: [] };
    if (!entry.notes.some(x => same(x) === same(n.note))) entry.notes.push(n.note);
    if (!entry.by.includes(n.by)) entry.by.push(n.by);
    byQuote.set(key, entry);
  }
  return [...byQuote.values()];
}

export function DraftingNotes({ part, campLabel }: { part: DraftPart; campLabel: (id: string) => string }) {
  const entries = draftingNotesOf(part);
  if (entries.length === 0) return null;
  return (
    <details className="dp-notes">
      <summary>Drafting notes ({entries.length})</summary>
      <ul>
        {entries.map(e => (
          <li key={e.key}>
            <blockquote>{e.quote}</blockquote>
            {e.notes.map(n => <p key={n}>{n}</p>)}
            <p className="da-calls">Noted by {e.by.map(campLabel).join(' and ')}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}
