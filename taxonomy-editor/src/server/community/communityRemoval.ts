// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).

import crypto from 'crypto';
import { assertSafeId } from '../storage/fileIO.js';
import { communityGlossaryScope, communityStoreScope, type CommunityStoreScope } from './communityTopicStore.js';
import { getStorageUserId } from '../security/userContext.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { revokeCommunityOpedShare } from './communityOpedShares.js';
import { communityItemOwnerKey } from './submitterPseudonym.js';
import { deletePublicCommunityOpEd } from '../storage/communityOpedShareStore.js';
import { removeCommunityLeadImages } from './communityLeadImage.js'; // t/2248
import { removePublishedDiagnostics } from './communityDiagnosticsStore.js'; // t/3052
import { isCommunitySidecarId } from './debateItemFile.js';
import type { CommunityType } from './communityTypes.js';
import { assertNeverCommunityType, communityDirAndPrefix } from './communityRead.js';
import { COMMUNITY_INDEX_FILE } from './communityListingIndex.js';


/** Parse a community item's stored JSON, tolerating a malformed file — a removal
 *  must still succeed, so an unparseable body is recorded and treated as empty. */
function parseRemovalItem(raw: string): Record<string, unknown> {
  try { return JSON.parse(raw) as Record<string, unknown>; }
  catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn',
      message: 'Removing community item with unparseable JSON',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return {};
  }
}

/** Best-effort human-readable title for a removal audit record, across all four
 *  community item shapes (chat/debate title, oped/debate topic, inquiry question). */
function removalAuditTitle(item: Record<string, unknown>): string {
  const topic = item.topic as { final?: string; original?: string } | string | undefined;
  const question = (item.request as { question?: unknown } | undefined)?.question;
  return (item.title as string)
    || (typeof topic === 'object' ? (topic.final || topic.original) : topic)
    || (typeof topic === 'string' ? topic : undefined)
    || (typeof question === 'string' ? question : undefined)
    || 'Untitled';
}

/** t/3650: singular audit-type label per plural community type — exhaustive, same guard as
 *  communityDirAndPrefix (used to be a ternary chain whose implicit else defaulted to 'oped'). */
function communityAuditType(type: CommunityType): 'chat' | 'debate' | 'oped' | 'inquiry' {
  switch (type) {
    case 'chats': return 'chat';
    case 'debates': return 'debate';
    case 'opeds': return 'oped';
    case 'inquiries': return 'inquiry';
    default: return assertNeverCommunityType(type);
  }
}

/** Build the audit record captured before a community item is hard-deleted (t/748). */
function buildRemovalAudit(
  id: string,
  type: CommunityType,
  item: Record<string, unknown>,
  removedBy: string,
  reason?: string,
): Record<string, unknown> {
  const meta = (item.community_metadata && typeof item.community_metadata === 'object')
    ? item.community_metadata as Record<string, unknown> : {};
  const auditType = communityAuditType(type);
  return {
    id,
    type: auditType,
    title: removalAuditTitle(item),
    submitted_by: communityItemOwnerKey({ community_metadata: meta }, id),
    removed_by: removedBy,
    removed_at: new Date().toISOString(),
    reason: reason ?? null,
  };
}

/** Drop the cached listing index so a removed item disappears immediately;
 *  best-effort (the count-staleness check self-heals it on the next list). */
export async function invalidateListingIndex(scope: Pick<CommunityStoreScope, 'backend' | 'file'>): Promise<void> {
  try {
    await scope.backend.deleteFile(scope.file(COMMUNITY_INDEX_FILE));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn',
      message: 'Failed to clear community listing index after removal (self-heals on next list)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/** t/4894: revoke the op-ed's public share BEFORE deleting the published file, so an admin-removed op-ed never keeps a live public link. Best-effort with a
 *  WARN, like deleteOpedSet (t/4892): a failed revoke still deletes the file rather than blocking the removal. */
async function revokeShareOfRemovedOpEd(id: string, topicId: string): Promise<void> {
  try {
    const removedShare = await revokeCommunityOpedShare(id, topicId);
    if (removedShare) await deletePublicCommunityOpEd(removedShare.shareId);
  } catch (err) {
    log.server.warn({ err, id }, 'Community op-ed share revoke failed during removal — public link may remain live (t/4894)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn',
      message: 'Community op-ed share revoke failed during removal',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/** t/3071: a non-default topic keeps the admin glossary in its own private kind, so it is deleted there. Best effort: the orphan is unreadable without the item. */
async function removeTopicGlossary(topicId: string, id: string): Promise<void> {
  const glossary = communityGlossaryScope(topicId);
  if (glossary.isDefault) return; // the default topic's removal is unchanged (t/2176: one topic behaves as before)
  try {
    await glossary.backend.deleteFile(`${glossary.dir}/debate-${id}-glossary.json`, { intent: 'user-delete', source: 'removeCommunityItem' });
  } catch (err) {
    log.server.warn({ err, id, topicId }, 'Community debate removed but its admin glossary could not be deleted (t/3071)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn', message: 'Community debate admin glossary delete failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/** What goes with a removed debate: its lead image (t/2248), diagnostics (t/3052) and, for a non-default topic, admin glossary (t/3071). */
async function removeDebateSidecars(scope: CommunityStoreScope, id: string): Promise<void> {
  await removeCommunityLeadImages(scope.backend, scope.dir, id);
  await removePublishedDiagnostics(scope, id);
  await removeTopicGlossary(scope.topicId, id);
}

/**
 * Admin hard-delete of a published community item (t/748). Captures an audit
 * record (community/_removals/rem-{uuid}.json), removes the published file, and
 * clears the cached listing index so the item disappears promptly (the count
 * staleness check would also self-heal it on the next list). The route is the
 * admin gate; callers must already be authorized.
 */
export async function removeCommunityItem(
  type: CommunityType,
  id: string,
  reason: string | undefined,
  topicId: string,
): Promise<void> {
  assertSafeId(id, 'community id'); // block path traversal
  if (isCommunitySidecarId(id)) throw Object.assign(new Error('Community item not found'), { statusCode: 404 }); // t/3052
  const scope = communityStoreScope(topicId, type); // t/2176: the topic's own backend and names; the default topic is today's
  const filePath = scope.file(`${communityDirAndPrefix(type).prefix}${id}.json`);

  const raw = await scope.backend.readFile(filePath);
  if (raw === null) throw Object.assign(new Error('Community item not found'), { statusCode: 404 });

  // Capture metadata for the audit record before deleting. Tolerate a malformed
  // file — removal must still succeed.
  const item = parseRemovalItem(raw);
  const removedBy = getStorageUserId();

  if (type === 'opeds') await revokeShareOfRemovedOpEd(id, topicId);

  // Hard delete the file, then write the audit record (a completed removal), then invalidate the cached listing index.
  await scope.backend.deleteFile(filePath);
  if (type === 'debates') await removeDebateSidecars(scope, id);

  const removals = communityStoreScope(topicId, '_removals');
  await removals.backend.writeFile(
    removals.file(`rem-${crypto.randomUUID()}.json`),
    JSON.stringify(buildRemovalAudit(id, type, item, removedBy, reason), null, 2),
  );

  // Invalidate the listing index so the removed item drops out immediately.
  await invalidateListingIndex(scope);

  log.server.info({ id, type, removedBy }, 'Community item removed');
}
