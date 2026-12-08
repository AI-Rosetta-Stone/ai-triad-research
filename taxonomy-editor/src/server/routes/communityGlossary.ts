// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1563 (t/1524 H follow-up; HLD §3.6, t/1529#3): the admin write of a COMMUNITY debate's glossary layer, so an admin's
// edits reach community readers. PUT /api/community/debates/:id/glossary takes { baseVersion, entries } like the own-debate
// PUT (routes/glossary.ts) and writes community/debates/debate-<id>-glossary.json through ServerStorage's one helper
// (storage/debateStore.ts writeGlossaryFile: validation by t/1527's validator, version check, who/when stamped server-side).
// Admin only; refused for anonymous callers in the handler. The debate must be published in the community. The public
// read is GET /api/community/debates/:id/glossary (community/communityGlossary.ts). Failure bodies are generic, detail is
// logged and recorded only.

import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param } from '../httpKit.js';
import { requireAdminOrOperator } from './adminGate.js';
import { isHostedAnonymousRequest, getStableId } from '../security/userContext.js';
import { getUserContentBackend, readEntityRegistry } from '../storage/fileIO.js';
import { writeGlossaryFile, readGlossaryFile } from '../storage/debateStore.js';
import { loadCommunityItem, communityDirAndPrefix } from '../community/community.js';
import { validateGlossaryEntries, GLOSSARY_MAX_BODY_BYTES } from './glossaryValidation.js';
import { checkGlossaryLinks } from './glossary.js';
import { getConfig } from '../runtimeConfig.js';
import type { LinkRegistryReaders } from '../ai/linkRegistries.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { log } from '../logger.js';

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function refuseAnonymous(res: ServerResponse): boolean {
  if (!isHostedAnonymousRequest()) return false;
  res.writeHead(403, { 'Content-Type': 'application/json', 'X-Auth-Reason': 'anon_route_blocked' });
  res.end(JSON.stringify({ error: 'Sign in required', reason: 'anon_route_blocked', detail: 'The debate glossary editor is for signed-in administrators.' }));
  return true;
}

function fieldError(res: ServerResponse, message: string, field: string, status = 400): null {
  error(res, message, status, undefined, { field });
  return null;
}

type Payload = { expectedVersion: number; entries: unknown };

/** The body as { expectedVersion, entries }, or null after the 4xx has been written. baseVersion is the opaque string of the
 *  store's numeric _saveVersion; null means "I loaded no file" (version 0). */
function readPayload(res: ServerResponse, body: unknown): Payload | null {
  const b = body as { baseVersion?: unknown; entries?: unknown } | null;
  if (typeof b !== 'object' || b === null) return fieldError(res, 'Body must be { baseVersion, entries }', 'body');
  if (Buffer.byteLength(JSON.stringify(b), 'utf8') > GLOSSARY_MAX_BODY_BYTES) return fieldError(res, `The glossary is larger than ${GLOSSARY_MAX_BODY_BYTES} bytes`, 'body', 413);
  if (b.baseVersion !== null && typeof b.baseVersion !== 'string') return fieldError(res, 'baseVersion must be a string or null', 'baseVersion');
  const expectedVersion = b.baseVersion === null ? 0 : Number(b.baseVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) return fieldError(res, 'baseVersion must be the version you loaded', 'baseVersion');
  return { expectedVersion, entries: b.entries };
}

/** The registry state of an entity ref, the lookup checkGlossaryLinks needs (only an approved entity may be linked), or null when it does not exist. */
async function entityState(ref: string): Promise<'approved' | 'proposed' | 'deprecated' | 'merged' | null> {
  const registry = await readEntityRegistry();
  const found = registry?.get(ref) as { status?: string; merged_into?: unknown } | undefined;
  if (!found) return null;
  if (found.merged_into) return 'merged';
  return found.status === 'approved' || found.status === 'proposed' || found.status === 'deprecated' ? found.status : null;
}

/** Test seam: the link registry readers and the flag the shared link check uses. Production leaves both to checkGlossaryLinks. */
export interface CommunityGlossaryPutDeps { readers?: LinkRegistryReaders; linkKindsEnabled?: boolean }

function fail(res: ServerResponse, err: unknown): void {
  if ((err as { glossaryUnavailable?: string })?.glossaryUnavailable) {
    res.setHeader('Retry-After', '60');
    error(res, 'The link registry is not available right now', 503, undefined, { code: 'GLOSSARY_UNAVAILABLE' });
    return;
  }
  const status = (err as { statusCode?: number }).statusCode;
  const code = (err as { code?: string }).code;
  if (code === 'version_conflict' || status === 409) { error(res, 'The glossary changed since you loaded it; reload and apply your edit again', 409, undefined, { code: 'version_conflict' }); return; }
  if (code === 'invalid_glossary') { error(res, 'The glossary is not valid', 400, undefined, { code: 'invalid_glossary' }); return; }
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'community', level: 'error', message: 'Community glossary write failed',
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  });
  error(res, 'Could not save the glossary', 500);
}

/** The debate id from the URL, or null after the 400 has been written. */
function debateIdOrRefuse(req: IncomingMessage, res: ServerResponse): string | null {
  let id: string;
  try { id = param(req, 'id', '/api/community/debates/:id/glossary'); } catch (err) {
    log.api.warn({ component: 'community-glossary', reason: 'bad_escape', err: String(err).slice(0, 120) }, 'Community glossary: malformed percent escape in the debate id; 400');
    error(res, 'Invalid debate id', 400);
    return null;
  }
  if (!ID_RE.test(id)) { error(res, 'Invalid debate id', 400); return null; }
  return id;
}

/**
 * The entries that passed the shared validator and TaxonomyServer's ONE link check (t/1621: GLOSSARY_LINK_KINDS read per request,
 * per-kind existence, added_to_registry only unchanged from the stored entry, fail closed: a registry that will not load throws and
 * fail() answers 503), or null after the 400 has been written.
 */
async function validatedEntries(
  res: ServerResponse, id: string, payload: Payload, transcriptLength: number, deps: CommunityGlossaryPutDeps, linkKindsEnabled: boolean,
): Promise<Parameters<typeof checkGlossaryLinks>[0] | null> {
  const checked = validateGlossaryEntries(payload.entries, transcriptLength);
  if (!checked.ok) return fieldError(res, `${checked.problem.field} ${checked.problem.message}`, checked.problem.field);
  const stored = await readGlossaryFile(getUserContentBackend(), communityDirAndPrefix('debates').dir, id, { forAdmin: true });
  const badLink = await checkGlossaryLinks(checked.entries, {
    entityState, previous: stored.entries as never,
    ...(deps.readers ? { readers: deps.readers } : {}),
    linkKindsEnabled,
  });
  if (badLink) {
    error(res, `${badLink.field} ${badLink.message}`, 400, undefined, { field: badLink.field, ...(badLink.code ? { code: badLink.code } : {}) });
    return null;
  }
  return checked.entries;
}

async function putCommunityGlossary(req: IncomingMessage, res: ServerResponse, body: unknown, deps: CommunityGlossaryPutDeps = {}): Promise<void> {
  if (refuseAnonymous(res)) return;
  if (!requireAdminOrOperator(res)) return;
  const id = debateIdOrRefuse(req, res);
  const payload = id === null ? null : readPayload(res, body);
  if (id === null || payload === null) return;
  try {
    const item = await loadCommunityItem('debates', id) as { transcript?: unknown[] } | null;
    if (!item) { error(res, 'Debate not found', 404); return; }
    const turnCount = Array.isArray(item.transcript) ? item.transcript.length : undefined;
    // GLOSSARY_LINK_KINDS is read ONCE per request: the same value gates the link check and tells the store whether it may accept a non-entity link.
    const linkKindsEnabled = deps.linkKindsEnabled ?? getConfig().glossary.linkKinds;
    const entries = await validatedEntries(res, id, payload, turnCount ?? 0, deps, linkKindsEnabled);
    if (entries === null) return;
    const { newVersion, glossary } = await writeGlossaryFile(
      getUserContentBackend(), communityDirAndPrefix('debates').dir, id,
      { schema_version: 1, debate_id: id, entries },
      { expectedVersion: payload.expectedVersion, actor: getStableId() ?? 'operator', turnCount, allowNonEntityLinks: linkKindsEnabled },
    );
    log.api.info({ component: 'community-glossary', op: 'put', debateId: id.slice(0, 64), entries: glossary.entries.length }, 'Community glossary saved by an admin');
    json(res, { ok: true, version: String(newVersion), glossary });
  } catch (err) {
    log.api.warn({ component: 'community-glossary', op: 'put', err: String(err).slice(0, 200) }, 'Community glossary write failed');
    fail(res, err);
  }
}

export function registerCommunityGlossaryRoutes(r: Router, _ctx: ServerCtx, deps: CommunityGlossaryPutDeps = {}): void {
  const { put } = r;
  put('/api/community/debates/:id/glossary', (req, res, body) => putCommunityGlossary(req, res, body, deps));
}
