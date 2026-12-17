// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2463 (PI UX t/2459): Debate Analysis stops saying 'System' for an entry no camp and no person wrote. The one place the diagnostics speaker labels ask
// debateRoleLabel (Design's table, t/2460#2) for the role, so the five local label copies share it.

import { debateRoleLabel } from '@lib/debate/debateRoleLabel';

/**
 * The speaker part of the role label for a debate-written speaker ('system' or 'moderator'), or null for a camp or the user (the caller keeps its own label).
 * A site that has only the speaker and no entry gets Design's generic role for such a speaker (the Moderator); pass the entry's type to get its own role
 * (Rapporteur for a synthesis, Fact-checker for a fact-check).
 */
export function roleSpeakerLabel(speaker: string, entryType = 'system'): string | null {
  return debateRoleLabel({ speaker, type: entryType })?.speaker ?? null;
}
