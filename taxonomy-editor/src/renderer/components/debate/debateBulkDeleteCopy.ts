// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/920 part 2 (Design p/25#351; Security p/246#24): what the bulk-delete dialog says happens to the
// session files. The two profiles differ in fact, so they differ in words:
//  - web: cloud storage soft-deletes (30 d) and expires versions (30 d later), so a copy is recoverable by
//    us for at most about 60 days. 'up to' because the lifecycle policy runs once a day. Never 'permanently'.
//  - desktop: the files are local and debateIO.deleteDebateSession unlinks them, so the delete is permanent.
const HARVESTED = 'Harvested items (conflicts, steelman refinements, debate refs) are preserved.';

export const BULK_DELETE_NOTE_WEB =
  `Session files will be removed now. A backup copy is kept for up to 60 days, then it is gone for good. ${HARVESTED}`;

export const BULK_DELETE_NOTE_DESKTOP = `Session files will be permanently deleted. ${HARVESTED}`;

export function bulkDeleteNote(isWeb: boolean): string {
  return isWeb ? BULK_DELETE_NOTE_WEB : BULK_DELETE_NOTE_DESKTOP;
}
