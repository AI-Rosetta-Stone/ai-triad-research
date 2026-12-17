// @vitest-environment node
/** t/2248: the stored copy of a debate's lead image (shape: t/2243#4, #7). A fake backend; no network. The record checks live in lib/debate (readLeadImage). */
import { describe, it, expect, vi } from 'vitest';
import { log } from '../logger.js';
import {
  writeLeadImage, readStoredLeadImage, backendLeadImageStore, deleteLeadImages,
} from '../storage/leadImageStore.js';
import { pngBytes, jpegBytes } from './leadImageFixtures.js';
import { LEAD_IMAGE_MAX_BYTES, LEAD_IMAGE_MAX_PIXELS, LEAD_IMAGE_BLOB_KEY, sha256Hex, type LeadImage } from '../../../../lib/debate/leadImage.js';

const PNG = pngBytes(1200, 800, 100, 7);
const JPG = jpegBytes(900, 500, 100, 3);
const DIR = 'users/u1/debates';

function fake() {
  const files = new Map<string, Buffer>(); const writes: string[] = []; const reads: string[] = [];
  return {
    files, writes, reads,
    writeBinaryFile: async (p: string, c: Buffer) => { files.set(p, c); writes.push(p); },
    readBinaryFile: async (p: string) => { reads.push(p); return files.get(p) ?? null; },
    deleteFile: async (p: string) => { files.delete(p); },
  };
}
export const record = (debateId: string, b: Buffer, ct: LeadImage['content_type'], blobKey?: string): LeadImage => ({
  source: 'openverse', openverse_id: 'ov1', license: 'by', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/',
  landing_url: 'https://example.org/p', query: 'q', matched_terms: ['a', 'b'], alt: 'alt', content_type: ct, bytes: b.length, width: 800, height: 400,
  sha256: sha256Hex(b), blob_key: blobKey ?? `debate-${debateId}.lead.${ct === 'image/png' ? 'png' : ct === 'image/jpeg' ? 'jpg' : 'webp'}`, stored_at: '2026-12-16T00:00:00.000Z',
});

describe('writeLeadImage', () => {
  it('a failed backend write is logged once (counts only) and rethrown unchanged (t/2285 c)', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined);
    const boom = Object.assign(new Error('disk full at users/u1/debates/debate-d1.lead.png'), { name: 'IoError' });
    const f = { ...fake(), writeBinaryFile: async () => { throw boom; } };
    await expect(writeLeadImage(f, DIR, { debateId: 'd1', bytes: PNG, contentType: 'image/png' })).rejects.toBe(boom);
    expect(warn).toHaveBeenCalledTimes(1);
    const [fields] = warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(fields).toEqual({ component: 'lead-image', code: 'LEAD_IMAGE_STORE_WRITE_FAILED', cause: 'IoError' });
    expect(JSON.stringify(warn.mock.calls[0])).not.toMatch(/d1|users\/u1|disk full/);
    warn.mockRestore();
  });
  it('stores the bytes under the validated name next to the debate and returns key, hash and size', async () => {
    const f = fake();
    const r = await writeLeadImage(f, `${DIR}/`, { debateId: 'd1', bytes: PNG, contentType: 'image/png', width: 1200, height: 800 });
    expect(r).toEqual({ blob_key: 'debate-d1.lead.png', sha256: sha256Hex(PNG), bytes: PNG.length });
    expect(f.writes).toEqual([`${DIR}/debate-d1.lead.png`]);
    expect(LEAD_IMAGE_BLOB_KEY.test(r.blob_key)).toBe(true);
  });
  it('refuses, before any write: over 2 MB, empty, wrong signature, a side over 2400 or invalid, an odd id, an unknown type', async () => {
    const f = fake();
    const ok = { debateId: 'd1', bytes: PNG, contentType: 'image/png' as const, width: 1200, height: 800 };
    // The checks are the shared assertStorableLeadImage's (t/2296 item 3): the size comes from the header, the error code is the lib's.
    await expect(writeLeadImage(f, DIR, { ...ok, bytes: Buffer.concat([PNG, Buffer.alloc(LEAD_IMAGE_MAX_BYTES)]) })).rejects.toMatchObject({ code: 'lead_image_size', message: expect.stringContaining('bytes') });
    await expect(writeLeadImage(f, DIR, { ...ok, bytes: Buffer.alloc(0) })).rejects.toMatchObject({ code: 'lead_image_type' });
    await expect(writeLeadImage(f, DIR, { ...ok, contentType: 'image/jpeg' })).rejects.toMatchObject({ code: 'lead_image_type', message: expect.stringContaining('the key says') });
    await expect(writeLeadImage(f, DIR, { ...ok, bytes: pngBytes(LEAD_IMAGE_MAX_PIXELS + 1, 800) })).rejects.toMatchObject({ code: 'lead_image_size', message: expect.stringContaining('pixels') });
    await expect(writeLeadImage(f, DIR, { ...ok, bytes: pngBytes(1200, 0) })).rejects.toMatchObject({ code: 'lead_image_size' });
    await expect(writeLeadImage(f, DIR, { ...ok, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]) })).rejects.toMatchObject({ code: 'lead_image_size' });
    for (const id of ['../evil', 'a/b', '', 'a.b']) await expect(writeLeadImage(f, DIR, { ...ok, debateId: id })).rejects.toThrow(/plain id/);
    await expect(writeLeadImage(f, DIR, { ...ok, contentType: 'image/gif' as never })).rejects.toThrow(/content type/);
    expect(f.writes).toEqual([]);
  });
  it('ignores a size the caller states: the header decides', async () => {
    const f = fake();
    await expect(writeLeadImage(f, DIR, { debateId: 'd1', bytes: PNG, contentType: 'image/png', width: 99999, height: 0 })).resolves.toMatchObject({ blob_key: 'debate-d1.lead.png' });
  });
  it('accepts exactly 2 MB and exactly 2400 px', async () => {
    const f = fake();
    const exact = Buffer.concat([pngBytes(2400, 2400, 0), Buffer.alloc(LEAD_IMAGE_MAX_BYTES - 24)]);
    await expect(writeLeadImage(f, DIR, { debateId: 'd1', bytes: exact, contentType: 'image/png' })).resolves.toMatchObject({ bytes: LEAD_IMAGE_MAX_BYTES });
  });
});

describe('readStoredLeadImage (the hosted blob reader behind lib/debate readLeadImage)', () => {
  it('round-trips what was written', async () => {
    const f = fake();
    const w = await writeLeadImage(f, DIR, { debateId: 'd1', bytes: JPG, contentType: 'image/jpeg', width: 900, height: 500 });
    const r = await readStoredLeadImage(f, DIR, 'd1', { ...record('d1', JPG, 'image/jpeg'), sha256: w.sha256, bytes: w.bytes });
    expect(Buffer.from(r!.bytes).equals(JPG)).toBe(true); expect(r?.contentType).toBe('image/jpeg'); expect(r?.sha256).toBe(w.sha256);
  });
  it('returns null for a missing object', async () => { expect(await readStoredLeadImage(fake(), DIR, 'd1', record('d1', PNG, 'image/png'))).toBeNull(); });
  it('refuses a blob_key that is not this debate\'s own, or not the pattern, BEFORE touching the backend', async () => {
    const f = fake();
    for (const key of ['../secret.json', 'debate-a/../../x.lead.png', 'https://evil/x.png', 'debate-a.lead.gif', 'debate-other.lead.png']) {
      await expect(readStoredLeadImage(f, DIR, 'd1', record('d1', PNG, 'image/png', key))).rejects.toThrow();
    }
    expect(f.reads).toEqual([]);
  });
  it('refuses a sha256 mismatch and a stored object over 2 MB', async () => {
    const f = fake(); f.files.set(`${DIR}/debate-d1.lead.png`, Buffer.concat([PNG, Buffer.from('x')]));
    await expect(readStoredLeadImage(f, DIR, 'd1', record('d1', PNG, 'image/png'))).rejects.toThrow();
    const big = Buffer.concat([PNG, Buffer.alloc(LEAD_IMAGE_MAX_BYTES)]); f.files.set(`${DIR}/debate-d1.lead.png`, big);
    await expect(readStoredLeadImage(f, DIR, 'd1', record('d1', big, 'image/png'))).rejects.toThrow();
  });
  it('the blob reader itself refuses an object over the cap it is given and a bad name', async () => {
    const f = fake(); f.files.set(`${DIR}/debate-d1.lead.png`, PNG);
    await expect(backendLeadImageStore(f, DIR).read('debate-d1.lead.png', 10)).rejects.toThrow(/cap/);
    await expect(backendLeadImageStore(f, DIR).read('../x.png', 1000)).rejects.toThrow(/pattern/);
  });
});

describe('the size is read from the properties BEFORE the download (Security t/2243#10 (3))', () => {
  it('an object over the cap is refused without being downloaded; a missing one is null without a download', async () => {
    const f = fake(); f.files.set(`${DIR}/debate-d1.lead.png`, PNG);
    let downloads = 0;
    const withSize = { readBinaryFile: async (p: string) => { downloads++; return f.readBinaryFile(p); }, getBinaryFileSize: async (p: string) => (f.files.get(p)?.length ?? null) };
    await expect(backendLeadImageStore(withSize, DIR).read('debate-d1.lead.png', 10)).rejects.toThrow(/cap/);
    expect(downloads).toBe(0);
    expect(await backendLeadImageStore(withSize, DIR).read('debate-d9.lead.png', 1000)).toBeNull();
    expect(downloads).toBe(0);
    expect(Buffer.from((await backendLeadImageStore(withSize, DIR).read('debate-d1.lead.png', 1000))!).equals(PNG)).toBe(true);
    expect(downloads).toBe(1);
  });
});

describe('deleteLeadImages', () => {
  it('removes every extension and refuses an odd id', async () => {
    const f = fake(); for (const e of ['jpg', 'png', 'webp']) f.files.set(`${DIR}/debate-d1.lead.${e}`, PNG);
    f.files.set(`${DIR}/debate-d2.lead.png`, PNG);
    await deleteLeadImages(f, DIR, 'd1');
    expect([...f.files.keys()]).toEqual([`${DIR}/debate-d2.lead.png`]);
    await expect(deleteLeadImages(f, DIR, '../x')).rejects.toThrow(/plain id/);
  });
});
