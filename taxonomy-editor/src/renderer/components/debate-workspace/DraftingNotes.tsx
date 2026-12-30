// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3796 (D-333): small wording gaps in their own folded list, so they do not bury the problems a critic would fight over. One entry per quoted
// passage of a part, however many viewpoints noted it; a note repeated word for word is listed once.

import type { DraftTest } from '@lib/debate/draftTest/types';

export interface NoteEntry { key: string; partNumber: number; quote: string; notes: string[]; by: string[] }

const same = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

export function draftingNotesOf(draft: DraftTest): NoteEntry[] {
  return draft.parts.flatMap((part, i) => {
    const byQuote = new Map<string, NoteEntry>();
    for (const n of part.notes ?? []) {
      const key = same(n.quote);
      const entry = byQuote.get(key) ?? { key: `${part.id}/${key}`, partNumber: i + 1, quote: n.quote, notes: [], by: [] };
      if (!entry.notes.some(x => same(x) === same(n.note))) entry.notes.push(n.note);
      if (!entry.by.includes(n.by)) entry.by.push(n.by);
      byQuote.set(key, entry);
    }
    return [...byQuote.values()];
  });
}

export function DraftingNotes({ draft, campLabel }: { draft: DraftTest; campLabel: (id: string) => string }) {
  const entries = draftingNotesOf(draft);
  if (entries.length === 0) return null;
  return (
    <details className="dp-notes">
      <summary>Drafting notes ({entries.length})</summary>
      <ul>
        {entries.map(e => (
          <li key={e.key}>
            <p className="dp-label">Part {e.partNumber} · Noted by {e.by.map(campLabel).join(' and ')}</p>
            <blockquote className="dp-quote">{e.quote}</blockquote>
            {e.notes.map(n => <p key={n}>{n}</p>)}
          </li>
        ))}
      </ul>
    </details>
  );
}
