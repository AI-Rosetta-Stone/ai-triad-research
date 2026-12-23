// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1323, t/1332: why an entry has no diagnostics, decided from what the window has.
 *
 * Capture is always on (recordDiagnostic writes every turn). A debate is missing diagnostics when the SERVER removed
 * them from a published community copy (community.ts), or when it was saved without them (an anonymous debate saved
 * before t/1331 stopped removing them). The old note, 'turn was generated before diagnostics was always-on', was false,
 * and the window cannot know it for any turn. No policy changes here.
 *
 * D-26 (PI): anonymous hosted saves now KEEP diagnostics (t/1331), so there is no 'anonymous' reason any more; an old
 * anonymous debate falls into the generic 'missing-entry' sentence.
 */

import { isPublishedCommunityCopy } from '../../../hooks/useDebateStore/shared/compressionTrigger';

export type NoDiagnosticsReasonKind = 'community' | 'community-too-large' | 'community-not-loaded' | 'missing-entry';

export interface NoDiagnosticsReason {
  kind: NoDiagnosticsReasonKind;
  /** The sentence shown to the reader (Design-approved wording, t/1323; 'saved' wording per TL p/142#28). */
  text: string;
}

export const NO_DIAGNOSTICS_TEXT: Record<NoDiagnosticsReasonKind, string> = {
  community: "Diagnostics weren't published with this debate.",
  'community-too-large': "This debate's diagnostics were too large to publish.",
  'community-not-loaded': "This debate's diagnostics haven't loaded.",
  'missing-entry': 'No diagnostics were saved for this turn.',
};

/** The overview line (Design, t/1323, t/1332): when the WHOLE debate has no diagnostics (a community copy, or an old
 *  anonymous save), so an empty-looking overview explains itself and the reader isn't left finding it entry by entry.
 *  Same rule for both: no captured entry at all, on a debate that has turns. A debate with some captured entries and one
 *  missing keeps its note in the entry pane only. */
export function noDiagnosticsOverviewReason(
  debate: { diagnostics?: { entries?: Record<string, unknown> }; transcript?: ReadonlyArray<unknown> },
): NoDiagnosticsReason | null {
  if (Object.keys(debate.diagnostics?.entries ?? {}).length > 0) return null;
  if (!debate.transcript || debate.transcript.length === 0) return null;
  return noDiagnosticsReason(debate);
}

/** t/3054: a community copy says, in the server-set `diagnostics_status`, whether diagnostics were published. A copy published
 *  before t/3051 has no status and published none. When they were published, a gap is an ordinary missing entry. */
function reasonKind(debate: object): NoDiagnosticsReasonKind {
  if (!isPublishedCommunityCopy(debate)) return 'missing-entry';
  const status = (debate as { diagnostics_status?: unknown }).diagnostics_status;
  if (status === 'published') {
    const loaded = Object.keys((debate as { diagnostics?: { entries?: object } }).diagnostics?.entries ?? {}).length > 0;
    return loaded ? 'missing-entry' : 'community-not-loaded';
  }
  return status === 'over_cap' ? 'community-too-large' : 'community';
}

export function noDiagnosticsReason(debate: object): NoDiagnosticsReason {
  const kind = reasonKind(debate);
  return { kind, text: NO_DIAGNOSTICS_TEXT[kind] };
}
