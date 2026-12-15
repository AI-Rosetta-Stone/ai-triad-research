// @vitest-environment node
/** t/2248: the stored copy of a debate's lead image (shape: t/2243#4, #7). A fake backend; no network. */
import { describe, it, expect } from 'vitest';
import {
  writeLeadImage, readLeadImage, leadImageBlobKey, signatureMatches, sha256Hex,
  LEAD_IMAGE_BLOB_KEY, LEAD_IMAGE_MAX_BYTES, LEAD_IMAGE_MAX_SIDE, type LeadImageRef,
} from '../storage/leadImageStore.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 3)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(50, 1)]);
const DIR = 'users/u1/debates';

function fake() {
  const files = new Map<string, Buffer>(); const writes: string[] = []; const reads: string[] = [];
  return {
    files, writes, reads,
    writeBinaryFile: async (p: string, c: Buffer) => { files.set(p, c); writes.push(p); },
    readBinaryFile: async (p: string) => { reads.push(p); return files.get(p) ?? null; },
  };
}
const ref = (key: string, ct: LeadImageRef['content_type'], b: Buffer): LeadImageRef => ({ blob_key: key, content_type: ct, sha256: sha256Hex(b), bytes: b.length });

describe('blob_key pattern and name', () => {
  it('builds debate-<id>.lead.<ext> for each type and matches the approved pattern', () => {
    expect(leadImageBlobKey('abc-1_x', 'image/jpeg')).toBe('debate-abc-1_x.lead.jpg');
    expect(leadImageBlobKey('abc', 'image/png')).toBe('debate-abc.lead.png');
    expect(leadImageBlobKey('abc', 'image/webp')).toBe('debate-abc.lead.webp');
    for (const k of ['debate-abc.lead.jpg', 'debate-a_b-9.lead.webp']) expect(LEAD_IMAGE_BLOB_KEY.test(k)).toBe(true);
    for (const k of ['../debate-a.lead.jpg', 'debate-a/b.lead.jpg', 'debate-a.lead.gif', 'debate-.lead.jpg', 'x/debate-a.lead.png', 'debate-a.lead.jpg\n', 'debate-a.lead.jpg.exe', 'https://x/debate-a.lead.jpg']) expect(LEAD_IMAGE_BLOB_KEY.test(k)).toBe(false);
  });
  it('refuses an id with a path or odd characters, and an unknown type', () => {
    for (const id of ['../x', 'a/b', 'a.b', '', 'a b']) expect(() => leadImageBlobKey(id, 'image/png')).toThrow(/plain id/);
    expect(() => leadImageBlobKey('a', 'image/gif' as never)).toThrow(/content type/);
  });
});

describe('signatureMatches', () => {
  it('accepts each real header and refuses a mismatch', () => {
    expect(signatureMatches(PNG, 'image/png')).toBe(true); expect(signatureMatches(JPG, 'image/jpeg')).toBe(true); expect(signatureMatches(WEBP, 'image/webp')).toBe(true);
    expect(signatureMatches(PNG, 'image/jpeg')).toBe(false); expect(signatureMatches(JPG, 'image/webp')).toBe(false);
    expect(signatureMatches(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/png')).toBe(false);
  });
});

describe('writeLeadImage', () => {
  it('stores the bytes under the validated name next to the debate and returns key, hash and size', async () => {
    const f = fake();
    const r = await writeLeadImage(f, `${DIR}/`, { debateId: 'd1', bytes: PNG, contentType: 'image/png', width: 1200, height: 800 });
    expect(r).toEqual({ blob_key: 'debate-d1.lead.png', sha256: sha256Hex(PNG), bytes: PNG.length });
    expect(f.writes).toEqual([`${DIR}/debate-d1.lead.png`]);
    expect(f.files.get(`${DIR}/debate-d1.lead.png`)).toBe(PNG);
  });
  it('refuses, before any write: over 2 MB, empty, wrong signature, a side over 2400 or invalid, a bad id', async () => {
    const f = fake();
    const ok = { debateId: 'd1', bytes: PNG, contentType: 'image/png' as const, width: 1200, height: 800 };
    await expect(writeLeadImage(f, DIR, { ...ok, bytes: Buffer.concat([PNG, Buffer.alloc(LEAD_IMAGE_MAX_BYTES)]) })).rejects.toThrow(/cap/);
    await expect(writeLeadImage(f, DIR, { ...ok, bytes: Buffer.alloc(0) })).rejects.toThrow(/empty/);
    await expect(writeLeadImage(f, DIR, { ...ok, contentType: 'image/jpeg' })).rejects.toThrow(/look like/);
    await expect(writeLeadImage(f, DIR, { ...ok, width: LEAD_IMAGE_MAX_SIDE + 1 })).rejects.toThrow(/px/);
    await expect(writeLeadImage(f, DIR, { ...ok, height: 0 })).rejects.toThrow(/px/);
    await expect(writeLeadImage(f, DIR, { ...ok, width: 12.5 })).rejects.toThrow(/px/);
    await expect(writeLeadImage(f, DIR, { ...ok, debateId: '../evil' })).rejects.toThrow(/plain id/);
    expect(f.writes).toEqual([]);
  });
  it('accepts exactly 2 MB and exactly 2400 px', async () => {
    const f = fake();
    const exact = Buffer.concat([PNG, Buffer.alloc(LEAD_IMAGE_MAX_BYTES - PNG.length)]);
    expect(exact.length).toBe(LEAD_IMAGE_MAX_BYTES);
    await expect(writeLeadImage(f, DIR, { debateId: 'd1', bytes: exact, contentType: 'image/png', width: 2400, height: 2400 })).resolves.toMatchObject({ bytes: LEAD_IMAGE_MAX_BYTES });
  });
});

describe('readLeadImage', () => {
  it('round-trips what was written', async () => {
    const f = fake();
    const w = await writeLeadImage(f, DIR, { debateId: 'd1', bytes: JPG, contentType: 'image/jpeg', width: 900, height: 500 });
    const r = await readLeadImage(f, DIR, { blob_key: w.blob_key, content_type: 'image/jpeg', sha256: w.sha256, bytes: w.bytes });
    expect(r?.bytes.equals(JPG)).toBe(true); expect(r?.contentType).toBe('image/jpeg'); expect(r?.sha256).toBe(w.sha256);
  });
  it('returns null for a missing object', async () => {
    expect(await readLeadImage(fake(), DIR, ref('debate-d1.lead.png', 'image/png', PNG))).toBeNull();
  });
  it('refuses a bad blob_key BEFORE touching the backend (no path from a record)', async () => {
    const f = fake();
    for (const key of ['../secret.json', 'debate-a/../../x.lead.png', 'https://evil/x.png', 'debate-a.lead.gif']) {
      await expect(readLeadImage(f, DIR, { ...ref('debate-d1.lead.png', 'image/png', PNG), blob_key: key })).rejects.toThrow(/pattern/);
    }
    expect(f.reads).toEqual([]);
  });
  it('refuses a sha256 mismatch (the copy changed), and does not serve it', async () => {
    const f = fake(); f.files.set(`${DIR}/debate-d1.lead.png`, Buffer.concat([PNG, Buffer.from('x')]));
    await expect(readLeadImage(f, DIR, ref('debate-d1.lead.png', 'image/png', PNG))).rejects.toThrow(/sha256/);
  });
  it('refuses a stored object over 2 MB', async () => {
    const f = fake(); const big = Buffer.concat([PNG, Buffer.alloc(LEAD_IMAGE_MAX_BYTES)]); f.files.set(`${DIR}/debate-d1.lead.png`, big);
    await expect(readLeadImage(f, DIR, ref('debate-d1.lead.png', 'image/png', big))).rejects.toThrow(/cap/);
  });
  it('refuses a record whose extension disagrees with its content type, an invalid sha, and bytes of another type', async () => {
    const f = fake(); f.files.set(`${DIR}/debate-d1.lead.png`, PNG);
    await expect(readLeadImage(f, DIR, ref('debate-d1.lead.png', 'image/jpeg', PNG))).rejects.toThrow(/extension/);
    await expect(readLeadImage(f, DIR, { ...ref('debate-d1.lead.png', 'image/png', PNG), sha256: 'ABC' })).rejects.toThrow(/sha256/);
    f.files.set(`${DIR}/debate-d2.lead.jpg`, PNG);
    await expect(readLeadImage(f, DIR, ref('debate-d2.lead.jpg', 'image/jpeg', PNG))).rejects.toThrow(/look like/);
  });
});
