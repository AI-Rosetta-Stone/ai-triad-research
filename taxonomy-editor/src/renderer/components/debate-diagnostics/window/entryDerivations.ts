// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateSession } from '../../../types/debate';

/** The moderator trace a system entry borrows from the next speaker's turn (moved out of useDiagnosticsState, t/1849,
 *  so the window and the workspace's entry detail derive it the same way). */
export function deriveProxiedModeratorTrace(
  entry: DebateSession['transcript'][number] | null | undefined,
  debate: DebateSession | null | undefined,
): Record<string, unknown> | null {
  const meta = entry?.metadata as Record<string, unknown> | undefined;
  if (!entry || entry.speaker !== 'system' || meta?.moderator_trace) return null;
  if (!debate?.transcript) return null;
  const idx = debate.transcript.findIndex(e => e.id === entry.id);
  if (idx < 0) return null;
  for (let i = idx + 1; i < debate.transcript.length; i++) {
    const next = debate.transcript[i];
    const nextMeta = next.metadata as Record<string, unknown> | undefined;
    if (nextMeta?.moderator_trace) return nextMeta.moderator_trace as Record<string, unknown>;
    if (next.type === 'statement' || next.type === 'opening') break;
  }
  return null;
}
