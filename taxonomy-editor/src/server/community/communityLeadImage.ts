// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2248 (t/2243): the lead image of a PUBLISHED community debate. The image bytes sit beside the item as
 * community/debates/debate-<communityId>.lead.<ext>; the item's `lead_image` record points at them by `blob_key`.
 *
 *   attachPublishedLeadImage  at approval: take the record from the submitter's STORED debate (never the submission body or an admin edit), copy the submitter's checked image under the
 *                             community id (storage/debateLeadImage.ts), and set the item's record. A missing, invalid or changed image never
 *                             blocks a publish: the debate is published without `lead_image` and a WARN names the community id only.
 *   projectLeadImageForRead   what a read serves: the record rebuilt from explicit keys (never a pass-through of the stored object), without
 *                             `blob_key` for the public (publicLeadImage); a STORED re-read of our own blob keeps it.
 *   removeCommunityLeadImages deleting a community debate deletes its image (TL p/50#407), best effort with a WARN.
 */

import { validateLeadImage, publicLeadImage, type LeadImage } from '../../../../lib/debate/leadImage.js';
import { copyLeadImageToCommunity } from '../storage/debateLeadImage.js';
import { communityStoreScope } from './communityTopicStore.js';
import { debatesScopeOfUser } from '../storage/debateStore.js';
import { assertSafeId } from '../storage/fileIO.js';
import { deleteLeadImages } from '../storage/leadImageStore.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { log, getRequestTopicId } from '../logger.js';
import { STORED, type PublishedOrStored } from './debatePublicAdditions.js';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every key of a LeadImage record. A stored or submitted record is rebuilt from these, so an extra key never reaches a reader. */
const LEAD_IMAGE_KEYS: readonly (keyof LeadImage)[] = [
  'source', 'openverse_id', 'title', 'creator', 'creator_url', 'license', 'license_version', 'license_url', 'landing_url', 'query',
  'matched_terms', 'alt', 'content_type', 'bytes', 'width', 'height', 'sha256', 'blob_key', 'stored_at',
];

export function pickLeadImage(li: Rec): Rec {
  return Object.fromEntries(LEAD_IMAGE_KEYS.filter(k => li[k] !== undefined).map(k => [k, li[k]]));
}

/** The served `lead_image`: undefined when the stored value is not an object. STORED keeps blob_key (our own re-read); anything else drops it. */
export function projectLeadImageForRead(value: unknown, published: PublishedOrStored): Rec | undefined {
  if (!isRec(value)) return undefined;
  const picked = pickLeadImage(value);
  return published === STORED ? picked : publicLeadImage(picked as unknown as LeadImage) as unknown as Rec;
}

/** The lead_image of the SUBMITTER's own stored debate (users/<id>/debates/debate-<id>.json), or undefined when there is none. The submission body is
 *  client-supplied and never trusted for this record (Debate Engine, t/2243 item 3): a forged credit next to a real sha256 would be published. */
async function storedLeadImageOf(submittedBy: string, debateId: string): Promise<unknown> {
  assertSafeId(debateId, 'debate id');
  const scope = debatesScopeOfUser(submittedBy); // t/2961: the request topic's folder and backend, never a default-topic debate with the same id
  const raw = await scope.backend.readFile(scope.join(`debate-${debateId}.json`));
  if (raw === null) return undefined;
  const stored = JSON.parse(raw) as unknown;
  return isRec(stored) ? stored.lead_image : undefined;
}

/** At approval: sets `sanitized.lead_image` from the submitter's STORED debate, re-validated; the submission's own `lead_image` is ignored. Without a
 *  stored record there is nothing to do; a record whose image cannot be copied leaves the item without one and WARNs (community id only). */
export async function attachPublishedLeadImage(sanitized: Rec & { id: string }, submissionData: unknown, submittedBy: string): Promise<void> {
  const data = isRec(submissionData) ? submissionData : {};
  const skip = (reason: string, code?: string): void => { log.server.warn({ communityId: sanitized.id, reason, code }, 'Community debate published without its lead image (t/2248)'); };
  if (typeof data.id !== 'string') return;
  let record: unknown;
  try { record = await storedLeadImageOf(submittedBy, data.id); } catch (err) {
    log.server.warn({ communityId: sanitized.id, err: (err as Error)?.name }, 'Community debate published without its lead image: the stored debate of the submitter could not be read (t/2248)'); // an anonymous submitter or a damaged file
    return;
  }
  if (record === undefined) return;
  const checked = validateLeadImage(record, data.id);
  if (!checked.ok) return skip('invalid_record');
  // t/2961: under a non-default topic the image goes to that topic's community debates store; without it the copy refuses (COMMUNITY_DEST_MISSING).
  const dest = debatesScopeOfUser(submittedBy).otherTopic ? [communityStoreScope(getRequestTopicId(), 'debates')] as const : [] as const;
  const copy = await copyLeadImageToCommunity(submittedBy, data.id, sanitized.id, checked.value, ...dest);
  if ('skipped' in copy) return skip(copy.skipped, copy.code);
  sanitized.lead_image = pickLeadImage(copy.record as unknown as Rec);
}

/** After a community debate's file is deleted: delete its image files. A failure is logged, never thrown (the removal itself has happened). */
export async function removeCommunityLeadImages(backend: StorageBackend, dir: string, communityId: string): Promise<void> {
  try { await deleteLeadImages(backend, dir, communityId); } catch (err) {
    log.server.warn({ communityId, err: (err as Error)?.name }, 'Community debate removed but its lead image could not be deleted (t/2248)');
  }
}
