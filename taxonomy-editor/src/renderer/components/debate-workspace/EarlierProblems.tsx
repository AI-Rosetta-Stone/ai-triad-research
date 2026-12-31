// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3807: the problems found on an earlier wording of a part that was debated again. Folded and read-only: they are about text the
// draft no longer has, so they count in no total. The author's own answers stay visible.

import type { DraftProblem, DraftTest } from '@lib/debate/draftTest/types';

function answerLine({ answer }: DraftProblem): string | null {
  if (!answer) return null;
  if (answer.kind === 'not_a_problem') return 'You set it aside.';
  return answer.kind === 'changed' ? `You changed the text to: ${answer.text ?? ''}` : `Your prepared reply: ${answer.reply ?? ''}`;
}

export function EarlierProblems({ draft }: { draft: DraftTest }) {
  // Newest wording first; `earlier` is saved newest last.
  const items = draft.parts.flatMap((part, p) => [...(part.earlier ?? [])].reverse()
    .flatMap((round, r) => round.problems.map(problem => ({ key: `${part.id}/${r}/${problem.id}`, number: p + 1, problem }))));
  if (items.length === 0) return null;
  return (
    <details className="dp-set-aside">
      <summary>From the earlier text ({items.length})</summary>
      <ul>
        {items.map(({ key, number, problem }) => (
          <li key={key} className="dp-earlier">
            <strong>Part {number}: {problem.title}</strong>
            <blockquote className="dp-quote">{problem.quote}</blockquote>
            <span>{problem.what}</span>
            {answerLine(problem) && <span className="dp-note">{answerLine(problem)}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
