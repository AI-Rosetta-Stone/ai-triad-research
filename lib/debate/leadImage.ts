// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Reading a debate's stored lead image back (t/2243). Node only (node:crypto): the main process and the server import this; the views import `leadImageCredit.ts`.
 *
 * `readLeadImage` is the ONE place that decides a stored copy is fit to hand out: the blob key is this debate's own and matches the pattern, the bytes are within the
 * cap and the stored length, they start like the stored content type, and their SHA-256 is the stored one. The store (the desktop file reader, the hosted blob reader)
 * does its own containment; this is the second layer, the same for both.
 */

import { createHash } from 'node:crypto';
import { ActionableError } from './errors.js';
import {
  LEAD_IMAGE_BLOB_KEY, LEAD_IMAGE_DEBATE_ID, LEAD_IMAGE_MAX_BYTES, leadImageBlobKey,
  type LeadImage, type LeadImageContentType,
} from './leadImageCredit.js';

export {
  LEAD_IMAGE_BLOB_KEY, LEAD_IMAGE_CONTENT_TYPES, LEAD_IMAGE_DEBATE_ID, LEAD_IMAGE_LICENSES, LEAD_IMAGE_MAX_BYTES, LEAD_IMAGE_MAX_PIXELS,
  leadImageBlobKey, leadImageCredit, leadImageExtension, leadImageLicenseName, publicLeadImage, validateLeadImage,
  type LeadImage, type LeadImageAttempt, type LeadImageContentType, type LeadImageCredit, type LeadImageLicense, type PublicLeadImage,
} from './leadImageCredit.js';

/** Where the bytes live. `read` returns null when there is no such file, and throws on its own refusals (containment, size). */
export interface LeadImageStore {
  read(blobKey: string, maxBytes: number): Promise<Uint8Array | null>;
}

export interface LeadImageBytes {
  bytes: Uint8Array;
  contentType: LeadImageContentType;
  sha256: string;
}

const CODES = { key: 'lead_image_key', size: 'lead_image_size', type: 'lead_image_type', sha: 'lead_image_sha' } as const;

function refuse(code: typeof CODES[keyof typeof CODES], problem: string): ActionableError {
  return new ActionableError({
    goal: 'Read the lead image of a debate',
    problem,
    location: 'lib/debate/leadImage.ts',
    nextSteps: ['Treat the stored lead image as absent; the debate itself is unaffected.', 'If it keeps happening, the stored copy or its record in the debate was changed: re-pick the image.'],
    code,
  });
}

/** True when the leading bytes are those of `contentType`: JPEG FF D8 FF, PNG 89 50 4E 47 0D 0A 1A 0A, WebP 'RIFF' + 4 bytes + 'WEBP'. */
export function bytesMatchContentType(bytes: Uint8Array, contentType: LeadImageContentType): boolean {
  const at = (i: number) => bytes[i];
  if (contentType === 'image/jpeg') return bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff;
  if (contentType === 'image/png') return bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b);
  return bytes.length >= 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The stored copy of a debate's lead image, checked. `li` is the debate's `lead_image` (run it through `validateLeadImage` first when it comes from storage).
 * Returns null only when the store has no file. Throws an ActionableError, with no partial result, on: a debate id that is not a plain id or a blob key that is not
 * this debate's own (`lead_image_key`); bytes over the cap or not the stored length (`lead_image_size`); leading bytes that are not the stored content type
 * (`lead_image_type`); a SHA-256 that is not the stored one (`lead_image_sha`).
 */
export async function readLeadImage(debateId: string, li: LeadImage, store: LeadImageStore): Promise<LeadImageBytes | null> {
  if (!LEAD_IMAGE_DEBATE_ID.test(debateId)) throw refuse(CODES.key, 'the debate id is not a plain id');
  if (typeof li.blob_key !== 'string' || !LEAD_IMAGE_BLOB_KEY.test(li.blob_key)) throw refuse(CODES.key, 'the blob key does not match the lead image blob key pattern');
  if (li.blob_key !== leadImageBlobKey(debateId, li.content_type)) throw refuse(CODES.key, `the blob key "${li.blob_key.slice(0, 80)}" is not this debate's own key for ${li.content_type}`);
  const bytes = await store.read(li.blob_key, LEAD_IMAGE_MAX_BYTES);
  if (bytes === null) return null;
  if (bytes.length > LEAD_IMAGE_MAX_BYTES) throw refuse(CODES.size, `the stored copy is ${bytes.length} bytes, over the ${LEAD_IMAGE_MAX_BYTES} cap`);
  if (bytes.length !== li.bytes) throw refuse(CODES.size, `the stored copy is ${bytes.length} bytes but the record says ${li.bytes}`);
  if (!bytesMatchContentType(bytes, li.content_type)) throw refuse(CODES.type, `the stored copy does not start like ${li.content_type}`);
  const sha256 = sha256Hex(bytes);
  if (sha256 !== li.sha256) throw refuse(CODES.sha, 'the stored copy does not match its recorded SHA-256');
  return { bytes, contentType: li.content_type, sha256 };
}
