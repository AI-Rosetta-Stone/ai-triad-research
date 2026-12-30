// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3797 (D-333, t/3778#11): small wording gaps, folded under their part, so they do not bury the problems a critic would fight over.
// Notes never count as opposition.

import type { DraftPart } from '@lib/debate/draftTest/types';
import { draftingNotesOf } from './draftProblemsModel';

export function DraftingNotes({ part, campLabel }: { part: DraftPart; campLabel: (id: string) => string }) {
  const groups = draftingNotesOf(part);
  if (groups.length === 0) return null;
  return (
    <details className="dp-notes">
      <summary>Drafting notes ({groups.reduce((n, g) => n + g.notes.length, 0)})</summary>
      <ul>
        {groups.map(g => (
          <li key={g.key}>
            <blockquote>{g.quote}</blockquote>
            {g.notes.map(n => <p key={n.key}>{n.text} <span className="da-calls">Noted by {n.by.map(campLabel).join(' and ')}.</span></p>)}
          </li>
        ))}
      </ul>
    </details>
  );
}
