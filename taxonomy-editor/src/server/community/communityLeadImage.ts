// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2248 (t/2243): the lead image of a PUBLISHED community debate. The image bytes sit beside the item as
 * community/debates/debate-<communityId>.lead.<ext>; the item's `lead_image` record points at them by `blob_key`.
 *
 *   attachPublishedLeadImage  at approval: validate the SUBMISSION's record (never an admin edit), copy the submitter's checked image under the
 *                             community id (storage/debateLeadImage.ts), and set the item's record. A missing, invalid or changed image never
 *                             blocks a publish: the debate is published without `lead_image` and a WARN names the community id only.
 *   projectLeadImageForRead   what a read serves: the record rebuilt from explicit keys (never a pass-through of the stored object), without
 *                             `blob_key` for the public (publicLeadImage); a STORED re-read of our own blob keeps it.
 *   removeCommunityLeadImages deleting a community debate deletes its image (TL p/50#407), best effort with a WARN.
 */

import { validateLeadImage, publicLeadImage, type LeadImage } from '../../../../lib/debate/leadImage.js';
import { copyLeadImageToCommunity } from '../storage/debateLeadImage.js';
import { deleteLeadImages } from '../storage/leadImageStore.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { log } from '../logger.js';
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

/** At approval: sets `sanitized.lead_image` when the submitter's image can be copied; otherwise leaves it absent and WARNs (community id only). */
export async function attachPublishedLeadImage(sanitized: Rec & { id: string }, submissionData: unknown, submittedBy: string): Promise<void> {
  const data = isRec(submissionData) ? submissionData : {};
  if (data.lead_image === undefined) return;
  const skip = (reason: string, code?: string): void => { log.server.warn({ communityId: sanitized.id, reason, code }, 'Community debate published without its lead image (t/2248)'); };
  if (typeof data.id !== 'string') return skip('no_source_id');
  const checked = validateLeadImage(data.lead_image, data.id);
  if (!checked.ok) return skip('invalid_record');
  const copy = await copyLeadImageToCommunity(submittedBy, data.id, sanitized.id, checked.value);
  if ('skipped' in copy) return skip(copy.skipped, copy.code);
  sanitized.lead_image = pickLeadImage(copy.record as unknown as Rec);
}

/** After a community debate's file is deleted: delete its image files. A failure is logged, never thrown (the removal itself has happened). */
export async function removeCommunityLeadImages(backend: StorageBackend, dir: string, communityId: string): Promise<void> {
  try { await deleteLeadImages(backend, dir, communityId); } catch (err) {
    log.server.warn({ communityId, err: (err as Error)?.name }, 'Community debate removed but its lead image could not be deleted (t/2248)');
  }
}
