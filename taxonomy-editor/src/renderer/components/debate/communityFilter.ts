// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { CommunityDebate } from '../../hooks/useCommunityStore';
import { matchesDebateId } from './debateIdMatch';

/**
 * Filter community debates by a keyword, matching on title (the debate topic) and
 * the submitter's display name (participant), or on a pasted id, id prefix (8+ characters) or debate URL (t/2053). An empty/whitespace query returns the
 * list unchanged. Pure + side-effect-free so it's unit-testable in isolation (t/951).
 */
export function filterCommunityDebates(debates: CommunityDebate[], query: string): CommunityDebate[] {
  const q = query.trim().toLowerCase();
  if (!q) return debates;
  return debates.filter(cd =>
    (cd.title ?? '').toLowerCase().includes(q)
    || matchesDebateId([cd.id, cd.community_metadata?.original_id], query)
  );
}
