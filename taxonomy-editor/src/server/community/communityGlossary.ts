// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getUserContentBackend, assertSafeId } from '../storage/fileIO.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { readGlossaryFile } from '../storage/debateStore.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { loadCommunityItem, communityDirAndPrefix } from './community.js';
import { normalizeGlossaryTerm } from '../../../../lib/debate/debateGlossary.js';
import { projectSessionGlossary, projectGlossaryEntries } from './argumentNetworkProjection.js';

function normTerm(t: unknown): string {
  return typeof t === 'string' ? normalizeGlossaryTerm(t) : '';
}

function names(e: unknown): string[] {
  if (!e || typeof e !== 'object') return [];
  const r = e as Record<string, unknown>;
  return [r.term, ...(Array.isArray(r.aliases) ? r.aliases : [])].map(normTerm).filter(n => n !== '');
}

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
function strictReader(backend: StorageBackend): StorageBackend {
  const strict = backend.readFileStrict?.bind(backend);
  return strict ? Object.assign(Object.create(backend) as StorageBackend, { readFile: strict }) : backend;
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
 *  Suppress and replace are applied here, on the normalised term or alias (SO t/1534): a generated entry whose term or
 *  alias any admin entry (suppressed ones included) carries is dropped, and a suppressed entry is served as { id, suppressed }.
 *  Fails closed: an unreadable admin file throws a 503 instead of serving the generated layer alone. Null when the debate
 *  is not in the community. */
export async function loadCommunityGlossary(id: string): Promise<{ debate_id: string; version: number; generated: unknown[]; admin: unknown[] } | null> {
  assertSafeId(id, 'debate id');
  const item = await loadCommunityItem('debates', id) as Record<string, unknown> | null;
  if (!item) return null;
  let file: { entries?: unknown; _saveVersion?: number };
  try {
    // forAdmin: false strips approved_by and updated_by at the store; the projection below narrows again (defence in depth).
    file = await readGlossaryFile(strictReader(getUserContentBackend()), communityDirAndPrefix('debates').dir, id, { forAdmin: false });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'error',
      message: 'Community glossary admin file is unreadable; refusing to serve the generated layer without it (t/1534)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw glossaryUnavailable(id);
  }
  const rawEntries = Array.isArray(file.entries) ? file.entries : [];
  const claimed = new Set(rawEntries.flatMap(names));
  const generated = (projectSessionGlossary(item.glossary)?.entries ?? []).filter(e => !names(e).some(n => claimed.has(n)));
  return {
    debate_id: id,
    version: typeof file._saveVersion === 'number' ? file._saveVersion : 0,
    generated,
    admin: projectAdminLayer(file.entries),
  };
}
