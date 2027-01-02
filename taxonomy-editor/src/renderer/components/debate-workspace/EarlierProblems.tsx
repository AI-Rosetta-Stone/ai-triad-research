// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3807, t/3874: the problems of a part's earlier debates, after an edit or an added round. Folded and read-only, and in no total.
// The author's own answers stay visible. Only an item about text the draft no longer has is marked so (Design, p/14#915).

import type { DraftProblem, DraftTest } from '@lib/debate/draftTest/types';

function answerLine({ answer }: DraftProblem): string | null {
  if (!answer) return null;
  if (answer.kind === 'not_a_problem') return 'You set it aside.';
  if (answer.kind !== 'changed') return `Your prepared reply: ${answer.reply ?? ''}`;
  return answer.text === undefined ? 'You rewrote the passage.' : `You changed the text to: ${answer.text}`;
}

export function EarlierProblems({ draft }: { draft: DraftTest }) {
  // Newest wording first; `earlier` is saved newest last.
  const items = draft.parts.flatMap((part, p) => [...(part.earlier ?? [])].reverse()
    .flatMap((round, r) => round.problems.map(problem => ({ key: `${part.id}/${r}/${problem.id}`, number: p + 1, problem, oldText: round.text !== part.text }))));
  if (items.length === 0) return null;
  return (
    <details className="dp-set-aside">
      <summary>Earlier problems ({items.length})</summary>
      <ul>
        {items.map(({ key, number, problem, oldText }) => (
          <li key={key} className="dp-earlier">
            <strong>Part {number}: {problem.title}</strong>
            {oldText && <span className="dp-note">From the earlier text</span>}
            <blockquote className="dp-quote">{problem.quote}</blockquote>
            <span>{problem.what}</span>
            {answerLine(problem) && <span className="dp-note">{answerLine(problem)}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
