// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3964#18): wherever a run starts, the same three things: any warning about who receives the draft, whose keys pay, and
// how many AI calls. The start screen uses the same words.

import type { ReactNode } from 'react';
import type { CallCounts } from './callCounts';
import { keyLine, usually, type DraftRecipients } from './draftRunWords';
import './DraftResults.css';

export function DraftRunNote({ recipients, warnings, calls, lead, children }: {
  recipients: DraftRecipients;
  warnings: readonly string[];
  calls: CallCounts;
  /** A sentence before the key line. */
  lead?: ReactNode;
  /** The buttons that start the run: the warnings are read before them (t/3964#31). */
  children: ReactNode;
}) {
  return (
    <>
      {warnings.map(note => <p key={note} className="dr-warning"><span aria-hidden="true">⚠ </span>{note}</p>)}
      {children}
      <p className="dr-foot">{lead}{keyLine(recipients)} {usually(calls)}</p>
    </>
  );
}
