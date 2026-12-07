// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getUserContentBackend, assertSafeId } from '../storage/fileIO.js';
import { readGlossaryFile } from '../storage/debateStore.js';
import { log } from '../logger.js';
import { loadCommunityItem, communityDirAndPrefix } from './community.js';
import { normalizeGlossaryTerm } from '../../../../lib/debate/debateGlossary.js';
import { projectSessionGlossary, projectGlossaryEntries } from './argumentNetworkProjection.js';

/** t/1534: the public glossary for a community debate: the generated layer (`glossary` in the stored community copy,
 *  already projected) and the admin layer (`debate-<id>-glossary.json` in the community debates dir), both narrowed to
 *  the public entry keys here, so an admin stable id (`approved_by`) is never served whatever the file holds. The reader
 *  Suppress and replace are applied here, on the normalised term or alias (SO t/1534): a generated entry whose term or alias an admin entry
 *  also carries is dropped, and a suppressed admin entry is served as a reduced marker { id, term, aliases, suppressed }
 *  (no definition, no entity_ref) so a reader can tell the term was hidden on purpose. Null when the debate is not in the community. */
function normTerm(t: unknown): string {
  return typeof t === 'string' ? normalizeGlossaryTerm(t) : '';
}

/** The admin layer as served: public entries, plus a reduced marker for each suppressed entry. */
function projectAdminLayer(entries: unknown): Record<string, unknown>[] {
  if (!Array.isArray(entries)) return [];
  const markers = entries
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && (e as Record<string, unknown>).suppressed === true)
    .filter(e => typeof e.id === 'string' && typeof e.term === 'string')
    .map(e => ({ id: e.id, term: e.term, aliases: projectGlossaryEntries([{ id: 'x', term: 'x', aliases: e.aliases }])?.[0]?.aliases ?? [], suppressed: true }));
  return [...(projectGlossaryEntries(entries) ?? []), ...markers];
}

export async function loadCommunityGlossary(id: string): Promise<{ debate_id: string; version: number; generated: unknown[]; admin: unknown[] } | null> {
  assertSafeId(id, 'debate id');
  const item = await loadCommunityItem('debates', id) as Record<string, unknown> | null;
  if (!item) return null;
  let file: { entries?: unknown; _saveVersion?: number } = {};
  try {
    // forAdmin: false strips approved_by and updated_by at the store; the projection below narrows again (defence in depth).
    file = await readGlossaryFile(getUserContentBackend(), communityDirAndPrefix('debates').dir, id, { forAdmin: false });
  } catch (err) {
    log.server.warn({ err, debateId: id }, 'Community glossary file is not readable; serving the generated layer only (t/1534)');
  }
  const admin = projectAdminLayer(file.entries);
  const names = (e: Record<string, unknown>): string[] => [e.term, ...(Array.isArray(e.aliases) ? e.aliases : [])].map(normTerm).filter(n => n !== '');
  const claimed = new Set(admin.flatMap(names));
  const generated = (projectSessionGlossary(item.glossary)?.entries ?? []).filter(e => !names(e).some(n => claimed.has(n)));
  return {
    debate_id: id,
    version: typeof file._saveVersion === 'number' ? file._saveVersion : 0,
    generated,
    admin,
  };
}
