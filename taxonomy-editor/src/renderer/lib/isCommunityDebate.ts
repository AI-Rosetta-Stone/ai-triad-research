// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2467 (t/2466): the one predicate for "this debate came from the community": it IS a published community debate (`community_metadata`), or it is a copy
// of one (`copied_from_community`, set when the viewer copies it into My Debates). Neither is published again: the server refuses it (409 already_published,
// t/2469), so the UI offers no publish for either. DebateWorkspace's t/2468 imports this too.

/** True for a published community debate and for a copy of one; false for the viewer's own debate, however it was started. */
export function isCommunityDebate(debate: object | null | undefined): boolean {
  if (!debate) return false;
  const d = debate as { community_metadata?: unknown; copied_from_community?: unknown }; // a DebateSession type does not declare these two fields
  return !!d.community_metadata || !!d.copied_from_community;
}

/** The server's two codes for a refused re-share (`already-community-item` from the submit path, `already_published` from t/2469); both read the same. */
export const ALREADY_COMMUNITY_MESSAGE = 'This debate is already in the community.';
export function isAlreadyCommunityError(err: unknown): boolean {
  return /already[-_ ](?:community[-_ ]item|published|submitted)/i.test(String((err as { message?: unknown } | null)?.message ?? err));
}
