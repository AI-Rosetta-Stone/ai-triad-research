// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964: while a changed section has no new list, what the readers said about its old wording stays in view.

import type { DraftTest } from '@lib/debate/draftTest/types';
import { lastResult } from '../../hooks/useDebateStore/shared/draftList';
import './DraftResults.css';

/** `running`: a changed section the run has not reached still holds its list, and that list is the old one too. */
export function DraftOldResults({ draft, running }: { draft: DraftTest; running?: boolean }) {
  const old = draft.parts.flatMap((part, i) => {
    const changed = running && part.debated_text !== undefined && part.debated_text !== part.text;
    const before = !part.problems ? lastResult(part)?.problems : changed ? part.problems : undefined;
    return before ? [{ part, number: i + 1, listed: before.filter(p => !p.from_wording) }] : [];
  });
  return old.map(({ part, number, listed }) => (
    <section key={part.id} className="dr-card" aria-label={`Before your change, section ${number}`}>
      <strong>Before your change{draft.parts.length > 1 ? `, section ${number}` : ''}</strong>
      <p className="dr-foot">This is about the old wording. It stays here until the readers have finished the new one.</p>
      {listed.length === 0 ? <p>No problem was listed.</p> : (
        <ul>
          {listed.map(p => <li key={p.id}><strong>{p.title}</strong> “{p.quote}”</li>)}
        </ul>
      )}
    </section>
  ));
}
