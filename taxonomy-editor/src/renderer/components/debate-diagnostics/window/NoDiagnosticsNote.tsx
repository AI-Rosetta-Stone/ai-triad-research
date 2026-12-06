// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/1323: one line at the top of the overview when the whole debate has no diagnostics (community copy, or an
 *  anonymous save with none kept). Same wording as the entry pane; shown once, not per section. */

import React from 'react';
import './NoDiagnosticsNote.css';
import { useNoDiagnosticsReason } from './useNoDiagnosticsReason';

export function NoDiagnosticsNote({ debate }: { debate: { id?: string; diagnostics?: { entries?: Record<string, unknown> }; transcript?: ReadonlyArray<unknown> } }) {
  const reason = useNoDiagnosticsReason(debate, true, 'overview');
  if (!reason) return null;
  return <div className="ndn-note" role="note" data-reason={reason.kind}>{reason.text}</div>;
}
