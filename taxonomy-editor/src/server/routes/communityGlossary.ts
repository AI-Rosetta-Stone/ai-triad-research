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
import { writeGlossaryFile } from '../storage/debateStore.js';
import { loadCommunityItem, communityDirAndPrefix } from '../community/community.js';
import { validateGlossaryEntries, GLOSSARY_MAX_BODY_BYTES } from './glossaryValidation.js';
import { parseEntityRef } from '../../../../lib/entities/types.js';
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

/** The first entity_ref that does not name an approved registry entity, as a problem, else null. */
async function entityRefProblem(entries: { kind: string; entity_ref?: string }[]): Promise<{ field: string; message: string } | null> {
  const registry = await readEntityRegistry();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.kind !== 'entity') continue;
    const ref = e.entity_ref ?? '';
    const found = parseEntityRef(ref)?.kind === 'entity' ? registry?.get(ref) as { status?: string; merged_into?: unknown } | undefined : undefined;
    const state = !found ? null : found.merged_into ? 'merged' : found.status;
    if (state !== 'approved') return { field: `entries[${i}].entity_ref`, message: state ? `names an entity that is ${state}, not approved` : 'does not name an entity in the registry' };
  }
  return null;
}

function fail(res: ServerResponse, err: unknown): void {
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

async function putCommunityGlossary(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
  if (refuseAnonymous(res)) return;
  if (!requireAdminOrOperator(res)) return;
  let id: string;
  try { id = param(req, 'id', '/api/community/debates/:id/glossary'); } catch (err) {
    log.api.warn({ component: 'community-glossary', reason: 'bad_escape', err: String(err).slice(0, 120) }, 'Community glossary: malformed percent escape in the debate id; 400');
    error(res, 'Invalid debate id', 400);
    return;
  }
  if (!ID_RE.test(id)) { error(res, 'Invalid debate id', 400); return; }
  const payload = readPayload(res, body);
  if (payload === null) return;
  try {
    const item = await loadCommunityItem('debates', id) as { transcript?: unknown[] } | null;
    if (!item) { error(res, 'Debate not found', 404); return; }
    const checked = validateGlossaryEntries(payload.entries, Array.isArray(item.transcript) ? item.transcript.length : 0);
    if (!checked.ok) { fieldError(res, `${checked.problem.field} ${checked.problem.message}`, checked.problem.field); return; }
    const badRef = await entityRefProblem(checked.entries);
    if (badRef) { fieldError(res, `${badRef.field} ${badRef.message}`, badRef.field); return; }
    const turnCount = Array.isArray(item.transcript) ? item.transcript.length : undefined;
    const { newVersion, glossary } = await writeGlossaryFile(
      getUserContentBackend(), communityDirAndPrefix('debates').dir, id,
      { schema_version: 1, debate_id: id, entries: checked.entries },
      { expectedVersion: payload.expectedVersion, actor: getStableId() ?? 'operator', turnCount },
    );
    log.api.info({ component: 'community-glossary', op: 'put', debateId: id.slice(0, 64), entries: glossary.entries.length }, 'Community glossary saved by an admin');
    json(res, { ok: true, version: String(newVersion), glossary });
  } catch (err) {
    log.api.warn({ component: 'community-glossary', op: 'put', err: String(err).slice(0, 200) }, 'Community glossary write failed');
    fail(res, err);
  }
}

export function registerCommunityGlossaryRoutes(r: Router, _ctx: ServerCtx): void {
  const { put } = r;
  put('/api/community/debates/:id/glossary', (req, res, body) => putCommunityGlossary(req, res, body));
}
