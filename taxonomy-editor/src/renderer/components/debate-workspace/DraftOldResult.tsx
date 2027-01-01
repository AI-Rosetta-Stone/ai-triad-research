// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964: while a changed section has no new list, what the readers said about its old wording stays in view.

import type { DraftTest } from '@lib/debate/draftTest/types';
import { lastResult } from '../../hooks/useDebateStore/shared/draftList';
import './DraftResults.css';

export function DraftOldResults({ draft }: { draft: DraftTest }) {
  const old = draft.parts.flatMap((part, i) => {
    const before = part.problems ? undefined : lastResult(part);
    return before ? [{ part, number: i + 1, before }] : [];
  });
  return old.map(({ part, number, before }) => (
    <section key={part.id} className="dr-card" aria-label={`Before your change, section ${number}`}>
      <strong>Before your change{draft.parts.length > 1 ? `, section ${number}` : ''}</strong>
      <p className="dr-foot">This is about the old wording. It stays here until the readers have finished the new one.</p>
      {before.problems.length === 0 ? <p>No problem was listed.</p> : (
        <ul>
          {before.problems.filter(p => !p.from_wording).map(p => <li key={p.id}><strong>{p.title}</strong> “{p.quote}”</li>)}
        </ul>
      )}
    </section>
  ));
}
