// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The desktop summary's Share to Community button and, for a Test my draft debate (t/3811), the line saying why it is off:
// a disabled button's title is not read by touch or keyboard users.

import { isDraftDebate, DRAFT_NOT_SHARED } from '../../lib/draftShare';

export function SummaryShare({ debate, status, onShare }: { debate: object; status: string | null; onShare: () => void }) {
  const off = isDraftDebate(debate);
  return (
    <button className="btn" onClick={onShare} disabled={!!status || off} title={off ? DRAFT_NOT_SHARED : undefined}>
      {status || 'Share to Community'}
    </button>
  );
}

export function DraftShareNote({ debate }: { debate: object }) {
  return isDraftDebate(debate) ? <p className="ndd-settings-field-hint">{DRAFT_NOT_SHARED}</p> : null;
}
