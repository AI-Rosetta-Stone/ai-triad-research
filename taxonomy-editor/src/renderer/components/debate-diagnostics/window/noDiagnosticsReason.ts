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

export type NoDiagnosticsReasonKind = 'community' | 'missing-entry';

export interface NoDiagnosticsReason {
  kind: NoDiagnosticsReasonKind;
  /** The sentence shown to the reader (Design-approved wording, t/1323; 'saved' wording per TL p/142#28). */
  text: string;
}

export const NO_DIAGNOSTICS_TEXT: Record<NoDiagnosticsReasonKind, string> = {
  community: "Diagnostics aren't published with community debates.",
  'missing-entry': 'No diagnostics were saved for this turn.',
};

/** The overview line (Design, t/1323): only for a community copy that has no diagnostics at all, so an empty-looking
 *  overview explains itself. The generic 'missing-entry' reason stays in the entry pane. */
export function noDiagnosticsOverviewReason(
  debate: { diagnostics?: { entries?: Record<string, unknown> } },
): NoDiagnosticsReason | null {
  if (Object.keys(debate.diagnostics?.entries ?? {}).length > 0) return null;
  const reason = noDiagnosticsReason(debate);
  return reason.kind === 'missing-entry' ? null : reason;
}

export function noDiagnosticsReason(debate: object): NoDiagnosticsReason {
  const kind: NoDiagnosticsReasonKind = isPublishedCommunityCopy(debate) ? 'community' : 'missing-entry';
  return { kind, text: NO_DIAGNOSTICS_TEXT[kind] };
}
