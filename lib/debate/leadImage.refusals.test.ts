// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2243 (RefactorerComplex mutation gate at ba4ec67b8, p/396#73): the refusals of readLeadImage pinned by code AND text, the shared error fields once, and the
// boundaries of the size and the magic-byte checks. Tests only.
import { describe, it, expect } from 'vitest';
import { LEAD_IMAGE_MAX_BYTES, bytesMatchContentType, leadImageBlobKey, readLeadImage, sha256Hex, type LeadImage, type LeadImageStore } from './leadImage.js';

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 40 }, (_, i) => i)]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function image(over: Partial<LeadImage> = {}, bytes: Uint8Array = JPEG): LeadImage {
  return {
    source: 'openverse', openverse_id: 'abc-123', license: 'by-sa', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    landing_url: 'https://example.org/photo/1', query: 'governance', matched_terms: ['governance'], alt: 'alt', content_type: 'image/jpeg', bytes: bytes.length,
    width: 1600, height: 900, sha256: sha256Hex(bytes), blob_key: leadImageBlobKey('d1', 'image/jpeg'), stored_at: '2026-12-16T01:00:00.000Z', ...over,
  } as LeadImage;
}
const storeOf = (bytes: Uint8Array | null): LeadImageStore => ({ read: async () => bytes });

async function refusal(run: Promise<unknown>): Promise<{ code?: string; problem: string; goal: string; location: string; nextSteps: string[] }> {
  try { await run; } catch (e) { return e as never; }
  throw new Error('expected a refusal');
}

describe('readLeadImage: each refusal carries its code and its own problem text', () => {
  it('a debate id that is not a plain id (a key built from it would still match): lead_image_key, before the key checks', async () => {
    const id = 'a b';
    const e = await refusal(readLeadImage(id, image({ blob_key: `debate-${id}.lead.jpg` }), storeOf(JPEG)));
    expect(e.code).toBe('lead_image_key');
    expect(e.problem).toBe('the debate id is not a plain id');
  });
  it('a blob key that is a string but does not match the pattern: lead_image_key with the pattern text', async () => {
    const e = await refusal(readLeadImage('d1', image({ blob_key: 'not-a-key' }), storeOf(JPEG)));
    expect(e.code).toBe('lead_image_key');
    expect(e.problem).toBe('the blob key does not match the lead image blob key pattern');
  });
  it('a blob_key that is not a string (absent, or a number) gets the same pattern refusal', async () => {
    for (const bad of [undefined, 42]) {
      const e = await refusal(readLeadImage('d1', image({ blob_key: bad as unknown as string }), storeOf(JPEG)));
      expect(e.code).toBe('lead_image_key');
      expect(e.problem).toBe('the blob key does not match the lead image blob key pattern');
    }
  });
  it('another debate\'s key, and a key of another content type: the own-key text names the key (cut to 80 characters) and the type', async () => {
    const other = await refusal(readLeadImage('d1', image({ blob_key: 'debate-d2.lead.jpg' }), storeOf(JPEG)));
    expect(other.code).toBe('lead_image_key');
    expect(other.problem).toBe('the blob key "debate-d2.lead.jpg" is not this debate\'s own key for image/jpeg');
    const wrongExt = await refusal(readLeadImage('d1', image({ blob_key: 'debate-d1.lead.png' }), storeOf(JPEG)));
    expect(wrongExt.problem).toBe('the blob key "debate-d1.lead.png" is not this debate\'s own key for image/jpeg');
    const longKey = `debate-${'x'.repeat(100)}.lead.jpg`;
    const cut = await refusal(readLeadImage('d1', image({ blob_key: longKey }), storeOf(JPEG)));
    expect(cut.problem).toBe(`the blob key "${longKey.slice(0, 80)}" is not this debate's own key for image/jpeg`);
  });
  it('a store with no file answers null, not a refusal', async () => {
    expect(await readLeadImage('d1', image(), storeOf(null))).toBeNull();
  });
  it('bytes over the cap: lead_image_size with the length and the cap; exactly the cap is read', async () => {
    const over = new Uint8Array(LEAD_IMAGE_MAX_BYTES + 1);
    const e = await refusal(readLeadImage('d1', image({ bytes: over.length }), storeOf(over)));
    expect(e.code).toBe('lead_image_size');
    expect(e.problem).toBe(`the stored copy is ${LEAD_IMAGE_MAX_BYTES + 1} bytes, over the ${LEAD_IMAGE_MAX_BYTES} cap`);
    const exact = new Uint8Array(LEAD_IMAGE_MAX_BYTES); exact.set(JPEG);
    const ok = await readLeadImage('d1', image({ bytes: exact.length, sha256: sha256Hex(exact) }), storeOf(exact));
    expect(ok?.bytes.length).toBe(LEAD_IMAGE_MAX_BYTES);
  });
  it('a length that is not the recorded one: lead_image_size with both numbers', async () => {
    const e = await refusal(readLeadImage('d1', image({ bytes: JPEG.length + 1 }), storeOf(JPEG)));
    expect(e.code).toBe('lead_image_size');
    expect(e.problem).toBe(`the stored copy is ${JPEG.length} bytes but the record says ${JPEG.length + 1}`);
  });
  it('bytes that do not start like the stored type: lead_image_type naming the type', async () => {
    const e = await refusal(readLeadImage('d1', image({ bytes: PNG.length, sha256: sha256Hex(PNG) }), storeOf(PNG)));
    expect(e.code).toBe('lead_image_type');
    expect(e.problem).toBe('the stored copy does not start like image/jpeg');
  });
  it('a SHA-256 that is not the recorded one: lead_image_sha', async () => {
    const e = await refusal(readLeadImage('d1', image({ sha256: 'a'.repeat(64) }), storeOf(JPEG)));
    expect(e.code).toBe('lead_image_sha');
    expect(e.problem).toBe('the stored copy does not match its recorded SHA-256');
  });
  it('every refusal shares the goal, the location and both next steps', async () => {
    const e = await refusal(readLeadImage('d1', image({ sha256: 'a'.repeat(64) }), storeOf(JPEG)));
    expect(e.goal).toBe('Read the lead image of a debate');
    expect(e.location).toBe('lib/debate/leadImage.ts');
    expect(e.nextSteps).toEqual([
      'Treat the stored lead image as absent; the debate itself is unaffected.',
      'If it keeps happening, the stored copy or its record in the debate was changed: re-pick the image.',
    ]);
  });
});

describe('bytesMatchContentType: the shortest buffer that can match, and one byte less', () => {
  const jpeg = [0xff, 0xd8, 0xff];
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const webp = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
  it.each([['image/jpeg', jpeg], ['image/png', png], ['image/webp', webp]] as const)('%s: exactly the magic length matches, one byte less does not', (type, magic) => {
    expect(bytesMatchContentType(Uint8Array.from(magic), type)).toBe(true);
    expect(bytesMatchContentType(Uint8Array.from(magic.slice(0, -1)), type)).toBe(false);
  });
  it('a JPEG signature with any one of its three bytes wrong is refused', () => {
    for (const bytes of [[0x00, 0xd8, 0xff], [0xff, 0x00, 0xff], [0xff, 0xd8, 0x00]]) expect(bytesMatchContentType(Uint8Array.from(bytes), 'image/jpeg')).toBe(false);
  });
  it('a prefix of the magic with a short buffer is refused even where its leading bytes match', () => {
    expect(bytesMatchContentType(Uint8Array.from([0xff, 0xd8]), 'image/jpeg')).toBe(false);
    expect(bytesMatchContentType(Uint8Array.from([0x52, 0x49, 0x46, 0x46]), 'image/webp')).toBe(false);
    expect(bytesMatchContentType(new Uint8Array(0), 'image/png')).toBe(false);
  });
});
