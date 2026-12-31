// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// When to auto-compress older transcript into a context summary (Phase 8). Shared by the two
// triggers so their thresholds can't drift (t/3917):
//   - during an automatic run, the run-lease holder's loop compresses between rounds. The
//     owner window may not have DebateWorkspace mounted at all; under Option A a popped-out
//     debate is driven by the main window, which shows only a placeholder.
//   - outside a run, DebateWorkspace's effect compresses as before.

interface CompressibleDebate {
  transcript: ReadonlyArray<{ id: string }>;
  /** Optional: a community debate is projected through an allowlist that drops it (t/196, t/917). */
  context_summaries?: ReadonlyArray<{ up_to_entry_id: string }>;
}

/** t/925: a published community copy (the server sets `community_metadata` on it; a personal copy made
 *  from it carries `copied_from_community` instead and is the user's own). Someone else's debate is never
 *  compressed: the save would be skipped and the AI call would be billed to the viewer. This holds whatever
 *  `communityReadOnly` says, because a phone open path can load a community blob through the personal loader. */
export function isPublishedCommunityCopy(debate: object): boolean {
  const d = debate as { community_metadata?: unknown; copied_from_community?: unknown };
  return !!d.community_metadata && !d.copied_from_community;
}

const MIN_TRANSCRIPT = 16;
const MIN_UNCOMPRESSED = 8;
const KEEP_RECENT = 8;

export function isCompressionDue(debate: CompressibleDebate): boolean {
  if (isPublishedCommunityCopy(debate)) return false;
  // t/3818: a draft debate's text goes only where the author was told; no summary is made of it on the side.
  if ((debate as { use?: string }).use === 'test_draft') return false;
  if (debate.transcript.length < MIN_TRANSCRIPT) return false;
  const summaries = debate.context_summaries ?? [];
  const last = summaries[summaries.length - 1];
  const lastSummaryIdx = last ? debate.transcript.findIndex(e => e.id === last.up_to_entry_id) : -1;
  return debate.transcript.length - (lastSummaryIdx + 1) - KEEP_RECENT >= MIN_UNCOMPRESSED;
}
