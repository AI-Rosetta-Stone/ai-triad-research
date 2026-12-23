/**
 * Debate-level reads and writes of the stored lead image (t/2248, t/2247). The ROUTE never builds a directory: it calls one of these.
 * Where the image lives follows the debate file: the owner's debates directory, or `community/debates` for a published debate.
 * `li` is the debate's `lead_image`, already through lib/debate's `validateLeadImage` (a closed licence list, https-only URLs, this debate's own key).
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { leadImageBlobKey, type LeadImage, type LeadImageBytes, type LeadImageContentType } from '../../../../lib/debate/leadImage.js';
import { resolveDataPath } from '../config.js';
import { isAnonymousUser } from '../security/userContext.js';
import { getUserContentBackend, assertSafeId } from './fileIO.js';
import { debatesScope, debatesScopeOfUser } from './debateStore.js';
import { readStoredLeadImage, writeLeadImage } from './leadImageStore.js';

const communityDebatesDir = (): string => resolveDataPath('community/debates');

/**
 * (1) The signed-in caller's own debate. An ANONYMOUS session never has a stored image (the anonymous store keeps no binary items, and the pick is
 * not made for it: see `storeOwnDebateLeadImage`), so it reads null: answer 404. Throws the LEAD_IMAGE_* / lead_image_* errors on a bad record or copy.
 */
export async function loadOwnDebateLeadImage(debateId: string, li: LeadImage): Promise<LeadImageBytes | null> {
  assertSafeId(debateId, 'debate id');
  if (isAnonymousUser()) return null;
  const { backend, dir } = debatesScope();
  return readStoredLeadImage(backend, dir, debateId, li);
}

/** (2) The image of a debate owned by `storageUserId`, for the PUBLIC SHARE read (the share record holds the owner's id; the caller is not the owner and may be anonymous). */
export async function loadDebateLeadImageOfUser(storageUserId: string, debateId: string, li: LeadImage): Promise<LeadImageBytes | null> {
  assertSafeId(debateId, 'debate id');
  const { backend, dir } = debatesScopeOfUser(storageUserId);
  return readStoredLeadImage(backend, dir, debateId, li);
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
  const { backend, dir } = debatesScope();
  return writeLeadImage(backend, dir, { debateId, ...input });
}

/** What publishing a lead image gives back: the record to store with the community debate, or why there is none (the debate is published WITHOUT an image). */
export type PublishedLeadImage = { record: LeadImage } | { skipped: 'missing' | 'invalid'; code?: string };

/**
 * Publishing (t/2248, Community p/79#14): copy the SUBMITTER's image beside the published debate. The community debate has its OWN id, so the copy is written
 * under `debate-<communityId>.lead.<ext>` and the returned record carries that blob_key (sha256, bytes and the rest unchanged); the owner's key never reaches
 * community. The read is of the submitter's directory (`ownerUserId`), not the caller's: approval is usually done by an admin, later than the submit.
 * It never blocks a publish: a missing image gives `{skipped:'missing'}`; an image that fails the checks (replaced or damaged since the submit: sha256, size,
 * signature, key) gives `{skipped:'invalid', code}` and nothing is written. The caller publishes without `lead_image` and logs a WARN with the community id only.
 * Any other error (the storage backend itself failing) is thrown.
 */
export async function copyLeadImageToCommunity(ownerUserId: string, ownerDebateId: string, communityId: string, li: LeadImage): Promise<PublishedLeadImage> {
  assertSafeId(ownerDebateId, 'debate id');
  assertSafeId(communityId, 'community debate id');
  let own: LeadImageBytes | null;
  try {
    const { backend, dir } = debatesScopeOfUser(ownerUserId);
    own = await readStoredLeadImage(backend, dir, ownerDebateId, li);
  } catch (err) { // telemetry — silent by design: an invalid owner image is returned as skipped; the caller logs the WARN with the community id
    const code = err instanceof ActionableError ? err.code : undefined;
    if (code !== undefined && (code.startsWith('LEAD_IMAGE_') || code.startsWith('lead_image_'))) return { skipped: 'invalid', code };
    throw err;
  }
  if (own === null) return { skipped: 'missing' };
  const blobKey = leadImageBlobKey(communityId, li.content_type);
  await getUserContentBackend().writeBinaryFile(`${communityDebatesDir()}/${blobKey}`, Buffer.from(own.bytes));
  return { record: { ...li, blob_key: blobKey } };
}
