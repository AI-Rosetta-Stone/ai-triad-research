// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1323: why an entry has no diagnostics, decided from what the window has.
 *
 * Capture is always on (recordDiagnostic writes every turn). A debate is missing diagnostics because the SERVER removed
 * them: hosted anonymous saves (anonDebateLimits stripAnonDiagnostics) and community copies (community.ts). The old note,
 * 'turn was generated before diagnostics was always-on', was false for both, and the window cannot know it for any turn.
 * No policy changes here: both strips stay; this only says the true reason.
 */

import { isPublishedCommunityCopy } from '../../../hooks/useDebateStore/shared/compressionTrigger';

export type NoDiagnosticsReasonKind = 'community' | 'anonymous' | 'missing-entry';

export interface NoDiagnosticsReason {
  kind: NoDiagnosticsReasonKind;
  /** The sentence shown to the reader (Design-approved wording, t/1323). */
  text: string;
}

export const NO_DIAGNOSTICS_TEXT: Record<NoDiagnosticsReasonKind, string> = {
  community: "Diagnostics aren't published with community debates.",
  anonymous: "Diagnostics aren't kept after a debate is saved without signing in. Sign in to keep them.",
  'missing-entry': 'No diagnostics were recorded for this turn.',
};

/** The overview line (Design, t/1323): only when the WHOLE debate has no diagnostics, so an empty-looking overview
 *  explains itself. The 'single missing entry' reason stays in the entry pane. */
export function noDiagnosticsOverviewReason(
  debate: { diagnostics?: { entries?: Record<string, unknown> } },
  anonymous: boolean,
): NoDiagnosticsReason | null {
  if (Object.keys(debate.diagnostics?.entries ?? {}).length > 0) return null;
  const reason = noDiagnosticsReason(debate, anonymous);
  return reason.kind === 'missing-entry' ? null : reason;
}

/** `anonymous` is true only when the auth check has answered and said so (a pending or failed check is not anonymous). */
export function noDiagnosticsReason(
  debate: { diagnostics?: unknown },
  anonymous: boolean,
): NoDiagnosticsReason {
  let kind: NoDiagnosticsReasonKind = 'missing-entry';
  if (isPublishedCommunityCopy(debate)) kind = 'community';
  else if (!debate.diagnostics && anonymous) kind = 'anonymous';
  return { kind, text: NO_DIAGNOSTICS_TEXT[kind] };
}
