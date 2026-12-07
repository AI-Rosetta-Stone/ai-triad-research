// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import path from 'path';
import { getUserContentBackend, assertSafeId } from '../storage/fileIO.js';
import { log } from '../logger.js';
import { loadCommunityItem, communityDirAndPrefix } from './community.js';
import { projectSessionGlossary, projectGlossaryEntries } from './argumentNetworkProjection.js';

/** t/1534: the public glossary for a community debate: the generated layer (`glossary` in the stored community copy,
 *  already projected) and the admin layer (`debate-<id>-glossary.json` in the community debates dir), both narrowed to
 *  the public entry keys here, so an admin stable id (`approved_by`) is never served whatever the file holds. The reader
 *  merges the layers (suppress and replace key on the normalised term). Null when the debate is not in the community. */
export async function loadCommunityGlossary(id: string): Promise<{ debate_id: string; version: number; generated: unknown[]; admin: unknown[] } | null> {
  assertSafeId(id, 'debate id');
  const item = await loadCommunityItem('debates', id) as Record<string, unknown> | null;
  if (!item) return null;
  const backend = getUserContentBackend();
  const raw = await backend.readFile(path.join(communityDirAndPrefix('debates').dir, `debate-${id}-glossary.json`));
  let file: Record<string, unknown> = {};
  if (raw !== null) {
    try { file = JSON.parse(raw) as Record<string, unknown>; } catch (err) {
      log.server.warn({ err, debateId: id }, 'Community glossary file is not valid JSON; serving the generated layer only (t/1534)');
    }
  }
  return {
    debate_id: id,
    version: typeof file._saveVersion === 'number' ? file._saveVersion : 0,
    generated: projectSessionGlossary(item.glossary)?.entries ?? [],
    admin: projectGlossaryEntries(file.entries) ?? [],
  };
}
