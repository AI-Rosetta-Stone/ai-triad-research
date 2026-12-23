// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { assertSafeId } from '../storage/fileIO.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { readGlossaryFile } from '../storage/debateStore.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { loadCommunityItem, communityDirAndPrefix } from './community.js';
import { communityGlossaryScope } from './communityTopicStore.js';
import type { DebateGlossaryEntry } from '../../../../lib/debate/debateGlossary.js';
import { mergeGlossaryLayers, type GlossaryLayerEntry } from '../../../../lib/debate/glossaryLayers.js';
import { log } from '../logger.js';
import { projectSessionGlossary, projectGlossaryEntries } from './argumentNetworkProjection.js';
import { cardsFor } from '../ai/linkCards.js';
import type { LinkRegistryReaders } from '../ai/linkRegistries.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

/** The admin layer as served: public entries, plus { id, suppressed: true } for each suppressed entry. The marker carries
 *  no term, alias or text: the hidden wording never reaches the public response (Security t/1534). */
function projectAdminLayer(entries: unknown): Record<string, unknown>[] {
  if (!Array.isArray(entries)) return [];
  const markers = entries
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && (e as Record<string, unknown>).suppressed === true && typeof (e as Record<string, unknown>).id === 'string')
    .map(e => ({ id: e.id, suppressed: true }));
  return [...(projectGlossaryEntries(entries) ?? []), ...markers];
}

/** The read backend with the strict read where the backend has one: a transient read failure must throw, not look like
 *  a missing file (which reads as an empty glossary and would publish suppressed entries). */
export function strictReader(backend: StorageBackend): StorageBackend {
  const strict = backend.readFileStrict?.bind(backend);
  if (!strict) {
    log.server.warn('Storage backend has no readFileStrict; the community glossary read falls back to the lenient readFile (t/1534)');
    return backend;
  }
  return Object.assign(Object.create(backend) as StorageBackend, { readFile: strict });
}

function glossaryUnavailable(id: string): ActionableError {
  return Object.assign(new ActionableError({
    goal: 'Serve the community debate glossary',
    problem: `The admin glossary for debate ${id} could not be read, so suppressed terms cannot be applied`,
    location: 'server/community/communityGlossary.ts -> loadCommunityGlossary',
    nextSteps: ['Retry shortly; if it persists, check the community debates directory in storage'],
  }), { statusCode: 503, code: 'glossary_unavailable' });
}

/** t/1534: the public glossary for a community debate: the generated layer (`glossary` in the stored community copy,
 *  already projected) and the admin layer (`debate-<id>-glossary.json` in the community debates dir), both narrowed to
 *  the public entry keys here, so an admin stable id (`approved_by`) is never served whatever the file holds.
 *  Suppress and replace are applied here by lib mergeGlossaryLayers (SO's rule): a generated entry whose term, or whose id,
 *  an admin entry claims is dropped, a claimed alias is stripped from a surviving entry, and a suppressed entry is served as { id, suppressed }.
 *  Fails closed: an unreadable admin file throws a 503 instead of serving the generated layer alone. Null when the debate
 *  is not in the community. With `forAdmin` (the signed-in admin's editor read) both layers come back unmerged and the admin file
 *  as stored, so the editor can show and re-save suppressions; the route must then answer no-store. */
async function loadCommunityGlossaryLayers(id: string, opts: { forAdmin?: boolean }, topic: TopicContext): Promise<CommunityGlossaryBody | null> {
  assertSafeId(id, 'debate id');
  const item = await loadCommunityItem('debates', id, topic) as Record<string, unknown> | null;
  if (!item) return null;
  let file: { entries?: unknown; _saveVersion?: number };
  try {
    // forAdmin: false strips approved_by and updated_by at the store; the projection below narrows again (defence in depth).
    const scope = communityGlossaryScope(topic.id); // t/2176: the topic's own admin file; the default topic's is beside the items, as before
    const dir = scope.isDefault ? communityDirAndPrefix('debates').dir : scope.dir;
    file = await readGlossaryFile(strictReader(scope.backend), dir, id, { forAdmin: opts.forAdmin === true });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'error',
      message: 'Community glossary admin file is unreadable; refusing to serve the generated layer without it (t/1534)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw glossaryUnavailable(id);
  }
  return composeCommunityGlossary(id, item.glossary, file, opts.forAdmin === true);
}

export interface CommunityGlossaryBody { debate_id: string; version: number; generated: unknown[]; admin: unknown[] }

/**
 * The pure core of the community glossary GET: the stored item's generated glossary plus the admin file, merged (public view) or
 * unmerged (admin editor read). No I/O, so the route and the backfill CLI's public-read check run exactly the same merge, suppress
 * and projection code over bytes they fetched their own way (t/1639).
 */
export function composeCommunityGlossary(
  id: string, itemGlossary: unknown, file: { entries?: unknown; _saveVersion?: number }, forAdmin: boolean,
): CommunityGlossaryBody {
  const rawEntries = (Array.isArray(file.entries) ? file.entries : []) as GlossaryLayerEntry[];
  const version = typeof file._saveVersion === 'number' ? file._saveVersion : 0;
  if (forAdmin) {
    // The editor's read (t/1563): both layers unmerged, the admin file exactly as stored (suppressed entries with their terms,
    // approved_by), so a save can send the admin layer back intact. The route sets no-store; never reachable for a non-admin.
    return { debate_id: id, version, generated: projectSessionGlossary(itemGlossary)?.entries ?? [], admin: rawEntries };
  }
  const generatedIn = (projectSessionGlossary(itemGlossary)?.entries ?? []) as unknown as DebateGlossaryEntry[];
  // mergeGlossaryLayers (lib, SO's rule): generated survivors first (a term the admin claims drops the entry; a claimed alias is
  // stripped), then the admin entries that are not suppressed. The survivors are the leading part of the result.
  const merged = mergeGlossaryLayers(generatedIn, rawEntries);
  const adminShown = rawEntries.filter(a => typeof a.term === 'string' && a.term.trim() !== '' && a.suppressed !== true).length;
  const generated = projectGlossaryEntries(merged.slice(0, merged.length - adminShown)) ?? [];
  return { debate_id: id, version, generated, admin: projectAdminLayer(file.entries) };
}

/**
 * t/1624 (t/1616 F, HLD §5, §10.3): the public community glossary GET's body with the resolved link card beside each linked entry.
 * TaxonomyServer's cardsFor is the ONE card path for both GETs: it loads only the registries the served links use, resolves each
 * link with Debate Engine's resolveLinkCard (a positive per-kind field allowlist, never a copy of a registry record), and never
 * throws: a link that does not resolve, or a registry that failed to load, is a found:false card with one WARN per ref per minute.
 * The card is computed per request and never stored in the blob. It is added to both layers and to the admin editor read, so the
 * editor shows what a link resolves to; an entry without a link, and a { id, suppressed } marker, come back unchanged. The merge,
 * suppress and fail-closed rules above are untouched: an unreadable admin file is still the 503. `readers` is the test seam.
 */
export async function loadCommunityGlossary(
  id: string, opts: { forAdmin?: boolean } | undefined, topic: TopicContext, readers?: LinkRegistryReaders,
): Promise<CommunityGlossaryBody | null> {
  const body = await loadCommunityGlossaryLayers(id, opts ?? {}, topic);
  if (!body) return null;
  type Carrier = Parameters<typeof cardsFor>[0][number];
  const [generated, admin] = await Promise.all([
    cardsFor(body.generated as Carrier[], readers),
    cardsFor(body.admin as Carrier[], readers),
  ]);
  return { ...body, generated, admin };
}
