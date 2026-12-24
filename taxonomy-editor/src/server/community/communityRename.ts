// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).

import crypto from 'crypto';
import { assertSafeId } from '../storage/fileIO.js';
import { communityStoreScope } from './communityTopicStore.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getCommunityOpedShareEntry } from './communityOpedShares.js';
import { applyRenameField } from './argumentNetworkProjection.js';
import { writePublicCommunityOpEd, type CommunityOpEdItem } from '../storage/communityOpedShareStore.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import type { CommunityType } from './communityTypes.js';
import { readCommunityFileWithVersion, getCommunityOpEd, communityDirAndPrefix, renameFieldFor } from './communityRead.js';
import { invalidateListingIndex } from './communityRemoval.js';


export interface RenameCommunityItemOptions {
  /** Actor's stableId (`github:<id>` / `aad:<tid>-<oid>`), never a display name or email.
   *  Required: t/4894 TL condition — no audit record without an actor. */
  by: string;
  reason?: string;
  /** t/2176: the topic whose item is renamed. */
  topicId: string;
}

/** Bounded CAS retry count for a rename's published-file write (t/4894 TL condition 3) — same
 *  shape as the registry CAS loop in chatShareStore.ts: re-read + retry on a lost race, never
 *  silently drop one of two concurrent writers. */
const RENAME_CAS_MAX_ATTEMPTS = 3;

/**
 * Admin rename of a published community item's display field, with an audit record (t/4894).
 *
 * Ordering is load-bearing (TL t/4894#2 condition 2): the audit record is written BEFORE the
 * published file is touched, so there is never an unaudited admin change. If the audit write
 * fails, the rename is refused outright (file unchanged). If the audit write succeeds but the
 * rename itself doesn't land after CAS retries, a SECOND audit record is written with
 * `outcome: 'failed'` (referencing the first) — the trail never claims a rename that didn't
 * happen, and the original attempt record is left in place rather than mutated.
 *
 * The published-file update uses `baseSha`-conditional writes with a bounded retry (TL
 * condition 3): two concurrent admin renames never silently lose one — the last write wins,
 * and both attempts are audited.
 */
/** Validates and normalizes the rename inputs, throwing ActionableError on either failure.
 *  Split out of renameCommunityItem to keep its complexity under budget. */
function validateRenameInputs(title: string, opts: RenameCommunityItemOptions): { by: string; newTitle: string } {
  const by = opts.by?.trim();
  if (!by) {
    throw new ActionableError({
      goal: 'Rename a community item',
      problem: 'No actor (`by`) was provided — an admin rename must be audited to a stableId',
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Pass the authenticated admin\'s stableId (e.g. github:<id>) as `by`'],
    });
  }
  const newTitle = title.trim();
  if (!newTitle || newTitle.length > 200) {
    throw new ActionableError({
      goal: 'Rename a community item',
      problem: `Title must be 1-200 characters after trimming (got ${newTitle.length} characters)`,
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Provide a non-empty title of at most 200 characters'],
    });
  }
  return { by, newTitle };
}

type RenameAuditRecord = {
  id: string; type: CommunityType; by: string; at: string; from: string | null; to: string; reason: string | null;
};

/** Writes one audit record to community/_edits/. Throws ActionableError on failure — split out
 *  so both the initial (load-bearing) write and the failure follow-up share the same error shape. */
async function writeRenameAuditRecord(
  topicId: string, record: RenameAuditRecord & { outcome?: 'failed'; relatedEdit?: string }, editId: string,
): Promise<void> {
  try {
    const edits = communityStoreScope(topicId, '_edits');
    await edits.backend.writeFile(edits.file(`edit-${editId}.json`), JSON.stringify(record, null, 2));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'error',
      message: 'Community rename audit record write failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw new ActionableError({
      goal: 'Rename a community item',
      problem: `Audit record write failed — refusing to rename without an audit trail: ${String(err)}`,
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Retry the rename', 'Check storage backend health'],
      innerError: err,
    });
  }
}

/** The CAS retry loop for a rename's published-file write (TL condition 3), split out of
 *  renameCommunityItem to keep its complexity under budget. Returns `{ok: true}` once the
 *  write lands, or `{ok: false, lastErr}` once retries are exhausted or a non-conflict error
 *  occurs — the caller decides what to do with a failure (write the follow-up audit record). */
async function casRenameWrite(
  backend: StorageBackend, filePath: string, field: 'title' | 'topic' | 'short_title', newTitle: string,
  initial: { content: string; version: string },
): Promise<{ ok: true } | { ok: false; lastErr: unknown }> {
  let current = initial;
  for (let attempt = 0; attempt < RENAME_CAS_MAX_ATTEMPTS; attempt++) {
    const item = JSON.parse(current.content) as Record<string, unknown>;
    applyRenameField(item, field, newTitle);
    try {
      await backend.writeFile(filePath, JSON.stringify(item, null, 2), { baseSha: current.version });
      return { ok: true };
    } catch (err) {
      if ((err as { code?: string }).code !== 'WRITE_CONFLICT') {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'community', level: 'error',
          message: 'Community rename write failed (not a CAS conflict)',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        return { ok: false, lastErr: err };
      }
      const retry = await readCommunityFileWithVersion(backend, filePath);
      if (!retry) {
        const lastErr = Object.assign(new Error('Community item disappeared during rename retry'), { statusCode: 404 });
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'community', level: 'warn',
          message: 'Community rename retry found the item gone',
          error: { name: lastErr.name, message: lastErr.message, stack: lastErr.stack },
        });
        return { ok: false, lastErr };
      }
      current = retry;
    }
  }
  return { ok: false, lastErr: new Error(`CAS retries exhausted after ${RENAME_CAS_MAX_ATTEMPTS} attempts`) };
}

/**
 * t/4894 follow-up (TL t/4894#4): after a successful admin rename of a shared community
 * Op-Ed, refresh its EXISTING public share in place, using the same projection as
 * publishing (`writePublicCommunityOpEd`) — so the public copy doesn't keep showing the
 * old topic at the same link. Never mints a share for an item that wasn't already shared
 * (checks the registry first, same as mintAndProjectCommunityOpEd, but without its
 * mint-on-absence branch). Best-effort: a refresh failure is WARN-logged and does not
 * fail the rename — the admin's rename to the published item already succeeded.
 */
async function refreshCommunityOpedShareIfShared(id: string, topicId: string): Promise<void> {
  try {
    const existing = await getCommunityOpedShareEntry(id, topicId);
    if (!existing) return; // never shared — never create one here
    const lookup = await getCommunityOpEd(id, topicId);
    if (!lookup.found) {
      // Defensive: the rename that triggers this just wrote the item, so this "shouldn't"
      // happen — but if it does, the public copy silently goes stale with no trace, which is
      // exactly the bug class this follow-up exists to close. WARN rather than return quietly.
      log.server.warn({ id, reason: lookup.reason }, 'Could not re-read a just-renamed community op-ed to refresh its public share (best-effort)');
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'community', level: 'warn',
        message: `Could not re-read community op-ed ${id} to refresh its public share after rename — the public copy may show the old topic`,
        error: { name: 'Error', message: `getCommunityOpEd: ${lookup.reason}`, stack: undefined },
      });
      return;
    }
    await writePublicCommunityOpEd(lookup.item as unknown as CommunityOpEdItem, existing.shareId);
  } catch (err) {
    log.server.warn({ id, err }, 'Failed to refresh the public share for a renamed community op-ed (best-effort)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn',
      message: `Failed to refresh the public share for renamed community op-ed ${id} — the public copy may show the old topic until the next refresh`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

export async function renameCommunityItem(
  type: CommunityType,
  id: string,
  title: string,
  opts: RenameCommunityItemOptions,
): Promise<void> {
  assertSafeId(id, 'community id'); // block path traversal
  const { by, newTitle } = validateRenameInputs(title, opts);

  const scope = communityStoreScope(opts.topicId, type); // t/2176
  const { backend } = scope;
  const filePath = scope.file(`${communityDirAndPrefix(type).prefix}${id}.json`);
  const field = renameFieldFor(type);

  const initial = await readCommunityFileWithVersion(backend, filePath);
  if (!initial) throw Object.assign(new Error('Community item not found'), { statusCode: 404 });
  const initialItem = JSON.parse(initial.content) as Record<string, unknown>;
  const fromValue = typeof initialItem[field] === 'string' ? initialItem[field] as string : null;

  const editId = crypto.randomUUID();
  const auditRecord: RenameAuditRecord = {
    id, type, by, at: new Date().toISOString(), from: fromValue, to: newTitle, reason: opts.reason ?? null,
  };

  // Audit FIRST — before any mutation of the published file (TL condition 2).
  await writeRenameAuditRecord(opts.topicId, auditRecord, editId);

  const result = await casRenameWrite(backend, filePath, field, newTitle, initial);
  if (result.ok) {
    await invalidateListingIndex(scope);
    log.server.info({ id, type, by }, 'Community item renamed');
    if (type === 'opeds') await refreshCommunityOpedShareIfShared(id, opts.topicId); // t/4894 follow-up
    return;
  }

  // The rename never landed after the audit record was already written. Leave that record in
  // place (it documents the attempt) and write a second one marking the failure, so the trail
  // never implies a rename that didn't happen (TL condition 2, "either is fine, but say which" —
  // this picks the second-record option). Best-effort: a failure here is already WARN-recorded
  // inside writeRenameAuditRecord's own catch and must not mask the real error below.
  await writeRenameAuditRecord(
    opts.topicId, { ...auditRecord, outcome: 'failed', relatedEdit: editId }, crypto.randomUUID(),
  ).catch(() => { /* best-effort follow-up record; the ActionableError below is the one that matters */ });

  throw new ActionableError({
    goal: 'Rename a community item',
    problem: `Rename did not land after ${RENAME_CAS_MAX_ATTEMPTS} attempts: ${String(result.lastErr)}`,
    location: 'community.ts -> renameCommunityItem',
    nextSteps: ['Retry the rename', 'If persistent, check for concurrent writers or storage backend health'],
    innerError: result.lastErr,
  });
}
