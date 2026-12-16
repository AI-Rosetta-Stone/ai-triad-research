// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The server-owned fields of a debate (t/2243, t/2247, t/2252): lead_image, lead_image_attempt, round_titles, round_titles_attempt. The list and the
 * rules (the carry-over of the stored values, the delta filter incl. `meta`) are ONE definition in lib/debate/serverOwnedFields.ts, which every writer of a
 * whole debate shares (TL review of #7492); this file only re-exports it for the server's routes and tests.
 */

export {
  SERVER_OWNED_DEBATE_FIELDS, DELTA_META_KEYS, keepStoredServerOwnedFields, dropServerOwnedFromDelta, withoutServerOwnedFields,
} from '../../../lib/debate/serverOwnedFields.js';
