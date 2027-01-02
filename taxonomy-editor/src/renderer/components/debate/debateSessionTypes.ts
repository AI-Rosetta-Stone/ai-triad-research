// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Extracted from the now-deleted DebateTable.tsx (t/3705 cleanup, t/3702#10) — DebateTable was
// superseded by the shared LibraryListPage adoption but this row-shape type is still the
// production contract for a My-tab debate row, consumed by DebateTab.tsx / debateLibraryConfig.tsx.

import type { DebateCamp } from '@lib/debate/debateCamps';
import type { DraftListSummary } from '@lib/debate/draftTest/listSummary';

/** Shape of a My-debate row — matches DebateSessionSummary from main/debateIO.ts. */
export interface SessionRowData {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  phase: string;
  topic_text?: string;
  model?: string;
  turn_count?: number;
  /** True when this row represents a community debate — drives onConfirm to call loadCommunityDebateSession (t/2400). */
  community?: boolean;
  /** t/2467: the community debate this one was copied from; the row offers no Submit. Absent on an index entry that predates the field (the server still refuses the re-share, t/2469). */
  copied_from_community?: string;
  /** t/4678/t/4679: set when this debate came from Ask a Question — mirrors debateIndex.ts's
   *  DebateSessionSummary. Deliberately narrower than the full origin union: the list only needs
   *  to flag inquiry debates for the "Question" badge, not distinguish cli/gui. */
  origin_mode?: 'inquiry';
  inquiry_id?: string;
  /** t/1306: the camps that spoke, in the fixed order acc, saf, skp (DebateSessionSummary.camps). Absent = unknown (stale index entry): no tags. */
  camps?: DebateCamp[];
  /** t/4021: set for a draft test; the row then says where the test stands instead of the phase and turn count. */
  draft?: DraftListSummary;
}
