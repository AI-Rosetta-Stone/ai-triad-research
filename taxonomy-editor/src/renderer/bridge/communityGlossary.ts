// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1531 (TL p/10#808, #809; Quality p/8#375): the community debate's public glossary route answers its own shape, not the own-debate one:
// GET /api/community/debates/:id/glossary -> { found: false } (HTTP 200, the debate is not in the community) or
// { found: true, debate_id, version: NUMBER, generated, admin } (server/routes/community.ts, community/communityGlossary.ts loadCommunityGlossary).
// `generated` is the projected generated layer with the admin replacements and suppressions already applied; `admin` carries the admin entries,
// plus termless { id, suppressed: true } markers for hidden terms, passed through untouched for DebateWorkspace and the lib merge.
// The bridge hands back the desktop's LoadedDebateGlossary shape: the admin layer as `glossary`, the version as a string, and, for the community
// only, `generated` (a reader sees the server's layer, not the stored session's, so a hidden term stays hidden).

import type { DebateGlossary, DebateGlossaryEntry, LinkCards, LoadedDebateGlossary, SavedDebateGlossary } from './debateGlossaryTypes';

// An ADMIN reader gets the unmerged answer (Cache-Control: no-store; Community p/239#9): `generated` is the stored generated layer and `admin` the admin file as
// stored, a suppressed entry as a FULL entry (term, suppressed: true, approved_by). The mapping is the same and passes both through untouched; the editor
// sends the whole `admin` array back on save. Non-admins get the merged public view above.

export interface CommunityGlossaryResponse {
  found: boolean;
  debate_id?: string;
  version?: number;
  generated?: unknown[];
  admin?: unknown[];
  /** t/1623: resolved link cards by entry id (HLD §5), when the server sends them. */
  cards?: LinkCards;
}

export function fromCommunityGlossaryResponse(debateId: string, res: CommunityGlossaryResponse): LoadedDebateGlossary {
  if (!res.found) return { glossary: { schema_version: 1, debate_id: debateId, entries: [] }, version: '' };
  return {
    glossary: { schema_version: 1, debate_id: res.debate_id ?? debateId, entries: (res.admin ?? []) as DebateGlossaryEntry[] },
    version: String(res.version ?? 0),
    generated: (res.generated ?? []) as DebateGlossaryEntry[],
    ...(res.cards ? { cards: res.cards } : {}),
  };
}

/** t/1563: the web bridge's glossary save. An own debate saves to PUT /api/debates/:id/glossary; a community debate (the caller says so with { community: true },
 *  DebateWorkspace knows its source) to PUT /api/community/debates/:id/glossary (Community's route). Same body either way: { baseVersion: string | null, entries } with the
 *  ADMIN layer only; approved_by and updated_at are ignored, the server stamps them. The answer carries the stamped file and `version`, the next baseVersion. Errors
 *  (409 version_conflict, 400 naming the field, 403, 404) are `put`'s to raise. */
type Put = <T>(path: string, body?: unknown) => Promise<T>;

export async function saveGlossaryOverWeb(put: Put, debateId: string, glossary: DebateGlossary, baseVersion: string, community: boolean): Promise<SavedDebateGlossary> {
  const path = `/api/${community ? 'community/debates' : 'debates'}/${encodeURIComponent(debateId)}/glossary`;
  const res = await put<SavedDebateGlossary>(path, { baseVersion: baseVersion || null, entries: glossary.entries });
  return { version: res.version, ...(res.created ? { created: res.created } : {}), ...(res.refused ? { refused: res.refused } : {}) };
}
