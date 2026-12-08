// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1531 (TL p/10#808, #809; Quality p/8#375): the community debate's public glossary route answers its own shape, not the own-debate one:
// GET /api/community/debates/:id/glossary -> { found: false } (HTTP 200, the debate is not in the community) or
// { found: true, debate_id, version: NUMBER, generated, admin } (server/routes/community.ts, community/communityGlossary.ts loadCommunityGlossary).
// `generated` is the projected generated layer with the admin replacements and suppressions already applied; `admin` carries the admin entries,
// plus termless { id, suppressed: true } markers for hidden terms, passed through untouched for DebateWorkspace and the lib merge.
// The bridge hands back the desktop's LoadedDebateGlossary shape: the admin layer as `glossary`, the version as a string, and, for the community
// only, `generated` (a reader sees the server's layer, not the stored session's, so a hidden term stays hidden).

import type { DebateGlossaryEntry, LoadedDebateGlossary } from './debateGlossaryTypes';

export interface CommunityGlossaryResponse {
  found: boolean;
  debate_id?: string;
  version?: number;
  generated?: unknown[];
  admin?: unknown[];
}

export function fromCommunityGlossaryResponse(debateId: string, res: CommunityGlossaryResponse): LoadedDebateGlossary {
  if (!res.found) return { glossary: { schema_version: 1, debate_id: debateId, entries: [] }, version: '' };
  return {
    glossary: { schema_version: 1, debate_id: res.debate_id ?? debateId, entries: (res.admin ?? []) as DebateGlossaryEntry[] },
    version: String(res.version ?? 0),
    generated: (res.generated ?? []) as DebateGlossaryEntry[],
  };
}
