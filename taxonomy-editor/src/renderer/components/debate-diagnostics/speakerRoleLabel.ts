// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2463 (PI UX t/2459): Debate Analysis stops saying 'System' for an entry no camp and no person wrote. The one place the diagnostics speaker labels ask
// debateRoleLabel (Design's table, t/2460#2) for the role, so the five local label copies share it.

import { debateRoleLabel } from '@lib/debate/debateRoleLabel';

/** Prefix of a transcript filter key that stands for a debate role rather than a stored speaker. */
const ROLE_KEY = 'role:';

/**
 * The transcript filter chip an entry belongs to (Design p/86#45): a debate-written entry follows its ROLE ('role:Rapporteur'), so a chip never claims a name
 * the rows under it do not show; a camp's or the user's entry keeps its stored speaker.
 */
export function speakerFilterKey(entry: { speaker: string; type: string }): string {
  const role = roleSpeakerLabel(entry.speaker, entry.type);
  return role ? `${ROLE_KEY}${role}` : entry.speaker;
}

/** The role a filter key stands for, or null for a stored speaker. */
export function roleOfFilterKey(key: string): string | null {
  return key.startsWith(ROLE_KEY) ? key.slice(ROLE_KEY.length) : null;
}

/**
 * The speaker part of the role label for a debate-written speaker ('system' or 'moderator'), or null for a camp or the user (the caller keeps its own label).
 * A site that has only the speaker and no entry gets Design's generic role for such a speaker (the Moderator); pass the entry's type to get its own role
 * (Rapporteur for a synthesis, Fact-checker for a fact-check).
 */
export function roleSpeakerLabel(speaker: string, entryType = 'system'): string | null {
  return debateRoleLabel({ speaker, type: entryType })?.speaker ?? null;
}
