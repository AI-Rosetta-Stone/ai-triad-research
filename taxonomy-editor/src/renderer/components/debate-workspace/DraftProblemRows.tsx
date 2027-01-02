// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964, t/3982: one row for each listed problem, the same on the finished overview and the unfinished screen.

import type { TranscriptEntry } from '@lib/debate/types';
import type { numberedProblems } from './draftDebateModel';
import { readerColumns, verdictLine } from './draftProblemScreenModel';

type Numbered = ReturnType<typeof numberedProblems>[number];

/** `rows` keep the numbers of the whole list, which are the ones the problem screen uses. */
export function DraftProblemRows({ rows, transcript, label, onOpen }: { rows: readonly Numbered[]; transcript: readonly TranscriptEntry[]; label: (id: string) => string; onOpen: (problemAt: number) => void }) {
  return (
    <ol className="dr-list">
      {rows.map(row => (
        <li key={`${row.part.id}/${row.problem.id}`}>
          <div>
            <strong>{row.number}. {row.problem.title}</strong>
            <span>{verdictLine(readerColumns(row.part, row.problem, transcript), label)}</span>
          </div>
          <button type="button" className="dp-link" aria-label={`Open problem ${row.number}`} onClick={() => onOpen(row.number - 1)}>Open</button>
        </li>
      ))}
    </ol>
  );
}
