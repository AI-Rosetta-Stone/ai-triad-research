// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Argument-network ids are stored as `AN-<n>` (one counter per debate). The reader sees the camp in
// front: `ACC-AN-1`, `SAF-AN-4`, `SKP-AN-3` (human decision, 2026-11-30). This is a DISPLAY label only:
// the stored id, every edge, the prompts and the parsers keep `AN-<n>`, so saved debates need no
// migration. Anything that is not an `AN-<n>` id of a camp speaker (D-n, user-seed-n, a system node,
// an id that already carries a prefix) is returned unchanged, so the function is safe to apply anywhere
// an id is shown.

/** Camp speaker id -> the 3-letter designator used in the label. `skp` matches the repo's own camp code. */
export const AN_CAMP_PREFIX: Readonly<Record<string, string>> = {
  accelerationist: 'ACC',
  safetyist: 'SAF',
  skeptic: 'SKP',
};

const PLAIN_AN_ID = /^AN-\d+$/;

export function anLabel(id: string, speaker?: string | null): string {
  const prefix = speaker ? AN_CAMP_PREFIX[speaker] : undefined;
  return prefix && PLAIN_AN_ID.test(id) ? `${prefix}-${id}` : id;
}
