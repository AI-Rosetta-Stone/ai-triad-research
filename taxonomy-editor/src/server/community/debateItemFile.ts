// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Which files of `community/debates/` are published debate ITEMS. The admin glossary file `debate-<id>-glossary.json` sits beside them (t/1534) and holds
 * admin-layer data (approved_by, suppressed terms), so it is NOT an item and no bulk walk (listing, cleanup, backfill, copy, export, mirror) may treat it
 * as one or carry it out of the folder (Security's condition (b), t/2161#26). Every such walk of this folder goes through here.
 */

import path from 'path';

/** True for the id part of a sibling file (the admin glossary, the published diagnostics, t/3052): never a community item id, which is a UUID. */
export function isCommunitySidecarId(id: string): boolean {
  return /-(glossary|diagnostics)$/.test(id);
}

/** The community id of a published debate item file (`debate-<id>.json`, any directory prefix), or null for anything else, sibling files included. */
export function communityDebateIdFromFile(file: string): string | null {
  const m = /^debate-(.+)\.json$/.exec(path.basename(file));
  return m && !isCommunitySidecarId(m[1]) ? m[1] : null;
}
