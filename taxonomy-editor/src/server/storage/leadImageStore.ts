/**
 * The stored copy of a debate's lead image (t/2248, shape approved on t/2243#4 and #7).
 *
 * The image bytes live NEXT TO the debate file, under a name that matches the fixed pattern (`debate-<id>.lead.<ext>`, defined once in
 * lib/debate/leadImageCredit.ts). The name (`blob_key`) is the file name only; the directory comes from the caller's own debate path, never from
 * the image record or from user input. Desktop and hosted use the same name, so a record means the same on both. Writes and reads go through the
 * StorageBackend (filesystem or Azure Blob); the stored object is opaque bytes, and the route serves the content type from the record, with nosniff.
 *
 * Read: this module is the hosted blob reader behind lib/debate's `readLeadImage` (which owns the record checks: this debate's own key, size, signature,
 * sha256); here the path is built only from a validated name and the object is capped at read time. Write: the same checks before any byte is stored.
 * Nothing here fetches a URL, decodes an image or makes a model call.
 */

import type { DeleteOptions } from './deleteIntent.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import {
  LEAD_IMAGE_BLOB_KEY, LEAD_IMAGE_CONTENT_TYPES,
  leadImageBlobKey, readLeadImage, sha256Hex,
  type LeadImage, type LeadImageBytes, type LeadImageContentType, type LeadImageStore,
} from '../../../../lib/debate/leadImage.js';
import { assertStorableLeadImage } from '../../../../lib/debate/leadImagePick.js';
import type { StorageBackend } from './storageBackend.js';
import { log } from '../logger.js';

function fail(code: string, problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal: 'Store or read a debate lead image', problem, location: 'server/storage/leadImageStore.ts', nextSteps, code });
}

/** The path of the image: the caller's debate directory plus a name that matches the pattern. */
function pathOf(debateDir: string, blobKey: string): string {
  if (!LEAD_IMAGE_BLOB_KEY.test(blobKey)) fail('LEAD_IMAGE_BAD_KEY', 'the blob_key does not match the lead-image name pattern', ['Refuse the record; do not use it as a path']);
  return `${debateDir.replace(/[\\/]+$/, '')}/${blobKey}`;
}

/** The hosted blob reader for lib/debate's `readLeadImage`: `read` returns null when missing and refuses an object over the cap. */
export function backendLeadImageStore(backend: Pick<StorageBackend, 'readBinaryFile' | 'getBinaryFileSize'>, debateDir: string): LeadImageStore {
  return {
    async read(blobKey: string, maxBytes: number): Promise<Uint8Array | null> {
      const p = pathOf(debateDir, blobKey);
      // The size comes from the object's properties BEFORE the download where the backend can say (Azure, filesystem): an oversized object is never fetched.
      const size = backend.getBinaryFileSize ? await backend.getBinaryFileSize(p) : undefined;
      if (size === null) return null;
      if (size !== undefined && size > maxBytes) fail('LEAD_IMAGE_TOO_BIG', `the stored image is ${size} bytes, over the ${maxBytes}-byte cap`, ['Do not serve it']);
      const bytes = await backend.readBinaryFile(p);
      if (bytes === null) return null;
      if (bytes.length > maxBytes) fail('LEAD_IMAGE_TOO_BIG', `the stored image is ${bytes.length} bytes, over the ${maxBytes}-byte cap`, ['Do not serve it']);
      return bytes;
    },
  };
}

/** Read the stored image of a debate and check it (lib/debate's `readLeadImage`). `li` is `session.lead_image` after `validateLeadImage`. Null when the object is missing. */
export function readStoredLeadImage(backend: Pick<StorageBackend, 'readBinaryFile' | 'getBinaryFileSize'>, debateDir: string, debateId: string, li: LeadImage): Promise<LeadImageBytes | null> {
  return readLeadImage(debateId, li, backendLeadImageStore(backend, debateDir));
}

/** Store the picked image next to the debate. Returns the fields the record carries. Throws before any write on a bad id, type, size, signature or dimension. */
export async function writeLeadImage(
  backend: Pick<StorageBackend, 'writeBinaryFile'>,
  debateDir: string,
  /** `width` and `height` are ignored: the size is read from the image header by assertStorableLeadImage (t/2296 item 3), the one check desktop and hosted share. */
  input: { debateId: string; bytes: Uint8Array; contentType: LeadImageContentType; width?: number; height?: number },
): Promise<{ blob_key: string; sha256: string; bytes: number }> {
  if (!LEAD_IMAGE_CONTENT_TYPES.includes(input.contentType)) fail('LEAD_IMAGE_BAD_TYPE', `content type "${String(input.contentType)}" is not one of ${LEAD_IMAGE_CONTENT_TYPES.join(', ')}`, ['Skip this image']);
  if (!/^[A-Za-z0-9_-]+$/.test(input.debateId)) fail('LEAD_IMAGE_BAD_ID', 'the debate id is not a plain id (letters, digits, _ and - only)', ['Pass the debate id as stored']);
  const blobKey = leadImageBlobKey(input.debateId, input.contentType);
  // The shared check (lib/debate/leadImagePick.ts): key pattern, JPEG/PNG/WebP signature, the 2 MB cap, the 2400 px side, and the key's extension against the bytes.
  assertStorableLeadImage(blobKey, input.bytes);
  const buf = Buffer.from(input.bytes);
  try { await backend.writeBinaryFile(pathOf(debateDir, blobKey), buf); } catch (err) {
    // t/2285 (c): the pick's lib cannot see a store failure, so the store owner counts it: one WARN per failed write, no debate id, no path, no bytes.
    log.server.warn({ component: 'lead-image', code: 'LEAD_IMAGE_STORE_WRITE_FAILED', cause: (err as { name?: string })?.name ?? 'Error' }, 'Lead image: the image was fetched but the stored copy could not be written');
    throw err;
  }
  return { blob_key: blobKey, sha256: sha256Hex(buf), bytes: buf.length };
}

/** Delete every stored lead image of a debate (one per possible extension; deleting a missing file is a no-op). Called when the debate is deleted (TL p/50#407). */
export async function deleteLeadImages(backend: Pick<StorageBackend, 'deleteFile'>, debateDir: string, debateId: string, opts?: DeleteOptions): Promise<void> {
  if (!/^[A-Za-z0-9_-]+$/.test(debateId)) fail('LEAD_IMAGE_BAD_ID', 'the debate id is not a plain id (letters, digits, _ and - only)', ['Pass the debate id as stored']);
  for (const ct of LEAD_IMAGE_CONTENT_TYPES) await backend.deleteFile(pathOf(debateDir, leadImageBlobKey(debateId, ct)), opts);
}
