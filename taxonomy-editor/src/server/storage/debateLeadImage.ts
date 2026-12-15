/**
 * Debate-level reads and writes of the stored lead image (t/2248, t/2247). The ROUTE never builds a directory: it calls one of these.
 * Where the image lives follows the debate file: the owner's debates directory, or `community/debates` for a published debate.
 * `li` is the debate's `lead_image`, already through lib/debate's `validateLeadImage` (a closed licence list, https-only URLs, this debate's own key).
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import type { LeadImage, LeadImageBytes, LeadImageContentType } from '../../../../lib/debate/leadImage.js';
import { resolveDataPath } from '../config.js';
import { isAnonymousUser } from '../security/userContext.js';
import { getUserContentBackend, assertSafeId } from './fileIO.js';
import { getDebatesDir, debatesDirOfUser } from './debateStore.js';
import { readStoredLeadImage, writeLeadImage } from './leadImageStore.js';

const communityDebatesDir = (): string => resolveDataPath('community/debates');

/**
 * (1) The signed-in caller's own debate. An ANONYMOUS session never has a stored image (the anonymous store keeps no binary items, and the pick is
 * not made for it: see `storeOwnDebateLeadImage`), so it reads null: answer 404. Throws the LEAD_IMAGE_* / lead_image_* errors on a bad record or copy.
 */
export async function loadOwnDebateLeadImage(debateId: string, li: LeadImage): Promise<LeadImageBytes | null> {
  assertSafeId(debateId, 'debate id');
  if (isAnonymousUser()) return null;
  return readStoredLeadImage(getUserContentBackend(), getDebatesDir(), debateId, li);
}

/** (2) The image of a debate owned by `storageUserId`, for the PUBLIC SHARE read (the share record holds the owner's id; the caller is not the owner and may be anonymous). */
export async function loadDebateLeadImageOfUser(storageUserId: string, debateId: string, li: LeadImage): Promise<LeadImageBytes | null> {
  assertSafeId(debateId, 'debate id');
  return readStoredLeadImage(getUserContentBackend(), debatesDirOfUser(storageUserId), debateId, li);
}

/** (3) The image of a PUBLISHED (community) debate: stored next to `community/debates/debate-<id>.json`. */
export async function loadCommunityDebateLeadImage(debateId: string, li: LeadImage): Promise<LeadImageBytes | null> {
  assertSafeId(debateId, 'debate id');
  return readStoredLeadImage(getUserContentBackend(), communityDebatesDir(), debateId, li);
}

/**
 * The synthesis phase on hosted: store the picked image next to the signed-in user's debate and return the record fields. Refuses an anonymous session
 * (code LEAD_IMAGE_ANON): the caller records `lead_image_attempt.outcome = 'disabled'` and goes on.
 */
export async function storeOwnDebateLeadImage(
  debateId: string, input: { bytes: Uint8Array; contentType: LeadImageContentType; width: number; height: number },
): Promise<{ blob_key: string; sha256: string; bytes: number }> {
  assertSafeId(debateId, 'debate id');
  if (isAnonymousUser()) {
    throw new ActionableError({ goal: 'Store a debate lead image', problem: 'an anonymous session does not get a stored lead image', location: 'server/storage/debateLeadImage.ts', nextSteps: ['Skip the pick for this session'], code: 'LEAD_IMAGE_ANON' });
  }
  return writeLeadImage(getUserContentBackend(), getDebatesDir(), { debateId, ...input });
}

/**
 * Publishing: copy the signed-in owner's checked image beside the published debate. Reads through the full check (so a damaged copy is never published), then
 * writes the same bytes under the same name. Returns false when the owner has no stored copy (publish without an image); throws on a bad copy. Community calls
 * this in its publish path, with the same `lead_image` it publishes (minus blob_key in any public projection).
 */
export async function copyOwnLeadImageToCommunity(debateId: string, li: LeadImage): Promise<boolean> {
  const own = await loadOwnDebateLeadImage(debateId, li);
  if (own === null) return false;
  await getUserContentBackend().writeBinaryFile(`${communityDebatesDir()}/${li.blob_key}`, Buffer.from(own.bytes));
  return true;
}
