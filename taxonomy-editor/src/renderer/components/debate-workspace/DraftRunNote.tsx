// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3964#18): wherever a run starts, the same two things: whose keys pay, and how many AI calls. The start screen uses the
// same words. The notes about a company's terms are said once, on the start form (t/4032).

import type { ReactNode } from 'react';
import type { CallCounts } from './callCounts';
import { keyLine, usually, type DraftRecipients } from './draftRunWords';
import './DraftResults.css';

export function DraftRunNote({ recipients, calls, lead, children }: {
  recipients: DraftRecipients;
  calls: CallCounts;
  /** A sentence before the key line. */
  lead?: ReactNode;
  /** The buttons that start the run. */
  children: ReactNode;
}) {
  return (
    <>
      {children}
      <p className="dr-foot">{lead}{keyLine(recipients)} {usually(calls)}</p>
    </>
  );
}
