/**
 * The stored copy of a debate's lead image (t/2248, shape approved on t/2243#4 and #7).
 *
 * The image bytes live NEXT TO the debate file, under a name that matches a fixed pattern. The name (`blob_key`) is the file
 * name only; the directory comes from the caller's own debate path, never from the image record or from user input.
 * Desktop and hosted use the same pattern, so a record means the same thing on both. Writes go through the StorageBackend
 * (filesystem or Azure Blob); the stored object is opaque bytes, and the content type is served from the record, with nosniff.
 *
 * Read: pattern-checked name, 2 MB cap, sha256 verified, content type and signature agree. Write: the same checks before any byte is stored.
 * Nothing here fetches a URL, decodes an image or makes a model call.
 */

import { createHash } from 'node:crypto';
import { ActionableError } from '../../../../lib/debate/errors.js';
import type { StorageBackend } from './storageBackend.js';

export const LEAD_IMAGE_BLOB_KEY = /^debate-[A-Za-z0-9_-]+\.lead\.(jpg|png|webp)$/;
export const LEAD_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const LEAD_IMAGE_MAX_SIDE = 2400;

export type LeadImageContentType = 'image/jpeg' | 'image/png' | 'image/webp';
const EXT_OF: Record<LeadImageContentType, 'jpg' | 'png' | 'webp'> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const SHA256_HEX = /^[0-9a-f]{64}$/;
const DEBATE_ID = /^[A-Za-z0-9_-]+$/;

/** What the reader needs from the stored `lead_image` record (the rest of the record is for the credit line). */
export interface LeadImageRef { blob_key: string; content_type: LeadImageContentType; sha256: string; bytes: number }
export interface LeadImageBytes { bytes: Buffer; contentType: LeadImageContentType; sha256: string }

function fail(code: string, problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal: 'Store or read a debate lead image', problem, location: 'server/storage/leadImageStore.ts', nextSteps, code });
}

export const sha256Hex = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** Does the start of the file match the content type it claims? (jpeg FF D8 FF; png 89 'PNG' CR LF 1A LF; webp 'RIFF' .... 'WEBP'.) */
export function signatureMatches(b: Buffer, ct: LeadImageContentType): boolean {
  if (ct === 'image/jpeg') return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (ct === 'image/png') return b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';
}

/** `debate-<id>.lead.<ext>` for a debate id and a content type. The id must be plain (letters, digits, `_`, `-`). */
export function leadImageBlobKey(debateId: string, contentType: LeadImageContentType): string {
  if (!DEBATE_ID.test(debateId)) fail('LEAD_IMAGE_BAD_ID', 'the debate id is not a plain id (letters, digits, _ and - only)', ['Pass the debate id as stored']);
  const ext = EXT_OF[contentType];
  if (ext === undefined) fail('LEAD_IMAGE_BAD_TYPE', `content type "${String(contentType)}" is not one of image/jpeg, image/png, image/webp`, ['Skip this image']);
  return `debate-${debateId}.lead.${ext}`;
}

/** The path of the image: the caller's debate directory plus the validated file name. */
function pathOf(debateDir: string, blobKey: string): string {
  if (!LEAD_IMAGE_BLOB_KEY.test(blobKey)) fail('LEAD_IMAGE_BAD_KEY', 'the blob_key does not match the lead-image name pattern', ['Refuse the record; do not use it as a path']);
  return `${debateDir.replace(/[\\/]+$/, '')}/${blobKey}`;
}

function assertSize(n: number, what: string): void {
  if (!Number.isInteger(n) || n <= 0) fail('LEAD_IMAGE_EMPTY', `${what} is empty`, ['Skip this image']);
  if (n > LEAD_IMAGE_MAX_BYTES) fail('LEAD_IMAGE_TOO_BIG', `${what} is ${n} bytes, over the ${LEAD_IMAGE_MAX_BYTES}-byte cap`, ['Skip this image: it is not resized']);
}

/** Store the picked image next to the debate. Returns the fields the record carries. Throws before any write on a bad id, type, size, signature or dimension. */
export async function writeLeadImage(
  backend: Pick<StorageBackend, 'writeBinaryFile'>,
  debateDir: string,
  input: { debateId: string; bytes: Buffer; contentType: LeadImageContentType; width: number; height: number },
): Promise<{ blob_key: string; sha256: string; bytes: number }> {
  const blobKey = leadImageBlobKey(input.debateId, input.contentType);
  assertSize(input.bytes.length, 'the image');
  if (!signatureMatches(input.bytes, input.contentType)) fail('LEAD_IMAGE_SIGNATURE', `the bytes do not look like ${input.contentType}`, ['Skip this image']);
  for (const side of [input.width, input.height]) {
    if (!Number.isInteger(side) || side <= 0 || side > LEAD_IMAGE_MAX_SIDE) fail('LEAD_IMAGE_DIMENSIONS', `a side of ${String(side)} px is not within 1..${LEAD_IMAGE_MAX_SIDE}`, ['Skip this image: it is not resized']);
  }
  await backend.writeBinaryFile(pathOf(debateDir, blobKey), input.bytes);
  return { blob_key: blobKey, sha256: sha256Hex(input.bytes), bytes: input.bytes.length };
}

/** Read the stored image for a record. Returns null when the object is missing. Refuses a bad name, an over-cap size, a type/signature mismatch or a sha256 mismatch. */
export async function readLeadImage(
  backend: Pick<StorageBackend, 'readBinaryFile'>,
  debateDir: string,
  ref: LeadImageRef,
): Promise<LeadImageBytes | null> {
  const p = pathOf(debateDir, ref.blob_key); // the name is checked first, so a bad record never reaches the backend
  if (!SHA256_HEX.test(ref.sha256)) fail('LEAD_IMAGE_BAD_SHA', 'the record has no valid sha256', ['Refuse the record']);
  if (ref.blob_key.slice(ref.blob_key.lastIndexOf('.') + 1) !== EXT_OF[ref.content_type]) fail('LEAD_IMAGE_TYPE_MISMATCH', 'the file extension does not match the record\'s content type', ['Refuse the record']);
  const bytes = await backend.readBinaryFile(p);
  if (bytes === null) return null;
  assertSize(bytes.length, 'the stored image');
  if (sha256Hex(bytes) !== ref.sha256) fail('LEAD_IMAGE_SHA_MISMATCH', 'the stored image does not match the record\'s sha256', ['Do not serve it; the copy changed or is damaged']);
  if (!signatureMatches(bytes, ref.content_type)) fail('LEAD_IMAGE_SIGNATURE', `the stored bytes do not look like ${ref.content_type}`, ['Do not serve it']);
  return { bytes, contentType: ref.content_type, sha256: ref.sha256 };
}

/** Delete every stored lead image of a debate (one per possible extension; deleting a missing file is a no-op). Called when the debate is deleted (TL p/50#407). */
export async function deleteLeadImages(backend: Pick<StorageBackend, 'deleteFile'>, debateDir: string, debateId: string): Promise<void> {
  for (const ct of Object.keys(EXT_OF) as LeadImageContentType[]) await backend.deleteFile(pathOf(debateDir, leadImageBlobKey(debateId, ct)));
}
