// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2243: the stored lead image contract: the validator, the credit line, the public view and the checked read.
import { describe, it, expect, vi } from 'vitest';
import {
  LEAD_IMAGE_MAX_BYTES, bytesMatchContentType, leadImageBlobKey, leadImageCredit, leadImageLicenseName, publicLeadImage, readLeadImage, sha256Hex, validateLeadImage,
  type LeadImage, type LeadImageStore,
} from './leadImage.js';

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 40 }, (_, i) => i)]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 9, 9, 9, 9, 0x57, 0x45, 0x42, 0x50, 1, 2]);

function image(over: Partial<LeadImage> = {}, bytes: Uint8Array = JPEG): LeadImage {
  return {
    source: 'openverse', openverse_id: 'abc-123', title: 'Policy workshop', creator: 'A. Photographer', creator_url: 'https://example.org/u/ap',
    license: 'by-sa', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by-sa/4.0/', landing_url: 'https://example.org/photo/1',
    query: 'artificial intelligence governance', matched_terms: ['governance', 'intelligence'], alt: 'People at a policy workshop',
    content_type: 'image/jpeg', bytes: bytes.length, width: 1600, height: 900, sha256: sha256Hex(bytes), blob_key: leadImageBlobKey('d1', 'image/jpeg'),
    stored_at: '2026-12-16T01:00:00.000Z', ...over,
  };
}
const storeOf = (bytes: Uint8Array | null, spy = vi.fn()): LeadImageStore => ({ read: async (key, max) => { spy(key, max); return bytes; } });

describe('validateLeadImage', () => {
  it('accepts a complete record, and one with only the required fields', () => {
    expect(validateLeadImage(image(), 'd1')).toEqual({ ok: true, value: image() });
    const min = image({ title: undefined, creator: undefined, creator_url: undefined, license: 'cc0', license_version: undefined, license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' });
    expect(validateLeadImage(min, 'd1').ok).toBe(true);
  });
  it('refuses a license_url that is not the canonical deed for its licence (t/2285)', () => {
    for (const license_url of ['https://creativecommons.org/licenses/by/4.0/', 'https://evil.example/licenses/by-sa/4.0/', 'https://creativecommons.org/licenses/by-sa/4.0']) {
      expect(validateLeadImage(image({ license_url }), 'd1')).toEqual({ ok: false, problem: 'license_url is not the canonical deed address for its licence' });
    }
    expect(validateLeadImage(image({ license: 'by', license_version: '2.0', license_url: 'https://creativecommons.org/licenses/by/2.0/' }), 'd1').ok).toBe(true);
  });
  it.each<[string, Record<string, unknown>]>([
    ['a non-openverse source', { source: 'flickr' }],
    ['an empty openverse_id', { openverse_id: '' }],
    ['an NC licence', { license: 'by-nc' }],
    ['an ND licence', { license: 'by-nd' }],
    ['an http licence url', { license_url: 'http://creativecommons.org/licenses/by/4.0/' }],
    ['a javascript landing url', { landing_url: 'javascript:alert(1)' }],
    ['a data: creator url', { creator_url: 'data:text/html,x' }],
    ['a creator with a control character', { creator: 'Bad\u0000Name' }],
    ['an oversize title', { title: 'x'.repeat(301) }],
    ['a blank alt', { alt: '   ' }],
    ['a licence version that is not N.N', { license_version: 'v4' }],
    ['11 matched terms', { matched_terms: Array.from({ length: 11 }, (_, i) => `t${i}`) }],
    ['a content type outside the list', { content_type: 'image/svg+xml' }],
    ['bytes over the cap', { bytes: LEAD_IMAGE_MAX_BYTES + 1 }],
    ['zero bytes', { bytes: 0 }],
    ['a fractional width', { width: 10.5 }],
    ['a width over 2400', { width: 2401 }],
    ['an uppercase sha256', { sha256: 'A'.repeat(64) }],
    ['a short sha256', { sha256: 'a'.repeat(63) }],
    ['a blob key that is a URL', { blob_key: 'https://evil.example/x.jpg' }],
    ['a blob key with a path', { blob_key: '../debate-d1.lead.jpg' }],
    ['another debate\'s blob key', { blob_key: 'debate-d2.lead.jpg' }],
    ['a blob key whose extension is not the content type\'s', { blob_key: 'debate-d1.lead.png' }],
    ['a stored_at that is not a date', { stored_at: 'yesterday' }],
  ])('refuses %s', (_name, over) => {
    const r = validateLeadImage({ ...image(), ...over }, 'd1');
    expect(r.ok).toBe(false);
  });
  it('refuses a non-object, an array and an id that is not a plain id', () => {
    expect(validateLeadImage(null, 'd1').ok).toBe(false);
    expect(validateLeadImage([], 'd1').ok).toBe(false);
    expect(validateLeadImage('x', 'd1').ok).toBe(false);
    expect(validateLeadImage(image(), '../d1').ok).toBe(false);
  });
  it('names the problem', () => {
    const r = validateLeadImage({ ...image(), license: 'by-nd' }, 'd1');
    expect(r.ok === false && r.problem).toMatch(/license is not one of cc0, pdm, by, by-sa/);
  });
});

describe('blob keys', () => {
  it('are debate-<id>.lead.<ext> by content type', () => {
    expect(leadImageBlobKey('d1', 'image/jpeg')).toBe('debate-d1.lead.jpg');
    expect(leadImageBlobKey('d1', 'image/png')).toBe('debate-d1.lead.png');
    expect(leadImageBlobKey('d1', 'image/webp')).toBe('debate-d1.lead.webp');
  });
});

describe('publicLeadImage', () => {
  it('drops the blob key and keeps everything the credit and the view need', () => {
    const pub = publicLeadImage(image());
    expect('blob_key' in pub).toBe(false);
    expect(pub).toMatchObject({ alt: 'People at a policy workshop', width: 1600, height: 900, sha256: image().sha256, license: 'by-sa' });
    expect(JSON.stringify(pub)).not.toContain('debate-d1.lead');
  });
});

describe('leadImageCredit', () => {
  it('credits title, creator, licence and source, says it is cropped, and every link label is inside the text', () => {
    const c = leadImageCredit(image());
    expect(c.text).toBe('“Policy workshop” by A. Photographer is licensed under CC BY-SA 4.0. Source: Openverse. Cropped for display.');
    expect(c.links).toEqual([
      { label: '“Policy workshop”', url: 'https://example.org/photo/1' },
      { label: 'A. Photographer', url: 'https://example.org/u/ap' },
      { label: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
    ]);
    for (const l of c.links) { expect(c.text).toContain(l.label); expect(l.url.startsWith('https://')).toBe(true); }
  });
  it('an unknown creator and a missing title are said so, and an unknown creator is not a link', () => {
    const c = leadImageCredit(image({ creator: undefined, creator_url: 'https://example.org/u/x', title: undefined }));
    expect(c.text).toBe('“Untitled image” by an unknown creator is licensed under CC BY-SA 4.0. Source: Openverse. Cropped for display.');
    expect(c.links.map(l => l.label)).toEqual(['“Untitled image”', 'CC BY-SA 4.0']);
  });
  it('a public-domain image is marked, not licensed', () => {
    expect(leadImageCredit(image({ license: 'cc0', license_version: undefined })).text).toContain('is marked CC0 1.0.');
    expect(leadImageCredit(image({ license: 'pdm', license_version: undefined })).text).toContain('is marked Public Domain Mark 1.0.');
  });
  it('licence names', () => {
    expect(leadImageLicenseName({ license: 'by', license_version: '2.0' })).toBe('CC BY 2.0');
    expect(leadImageLicenseName({ license: 'by-sa', license_version: undefined })).toBe('CC BY-SA');
  });
  it('is plain text: a title with markup stays text and is never wrapped in markup', () => {
    const c = leadImageCredit(image({ title: '<b>x</b>' }));
    expect(c.text).toContain('<b>x</b>');
    expect(c.text).not.toMatch(/<a |href=/);
  });
});

describe('bytesMatchContentType', () => {
  it('knows the three signatures and refuses others', () => {
    expect(bytesMatchContentType(JPEG, 'image/jpeg')).toBe(true);
    expect(bytesMatchContentType(PNG, 'image/png')).toBe(true);
    expect(bytesMatchContentType(WEBP, 'image/webp')).toBe(true);
    expect(bytesMatchContentType(PNG, 'image/jpeg')).toBe(false);
    expect(bytesMatchContentType(JPEG, 'image/webp')).toBe(false);
    expect(bytesMatchContentType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png')).toBe(false);
    expect(bytesMatchContentType(Uint8Array.from([0xff, 0xd8]), 'image/jpeg')).toBe(false);
    expect(bytesMatchContentType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x51]), 'image/webp')).toBe(false);
  });
});

describe('readLeadImage', () => {
  it('returns the bytes, content type and sha256 of a good copy, and asks the store for exactly the debate\'s key with the cap', async () => {
    const spy = vi.fn();
    const r = await readLeadImage('d1', image(), storeOf(JPEG, spy));
    expect(r).toEqual({ bytes: JPEG, contentType: 'image/jpeg', sha256: image().sha256 });
    expect(spy).toHaveBeenCalledWith('debate-d1.lead.jpg', LEAD_IMAGE_MAX_BYTES);
  });
  it('works for png and webp with their own keys', async () => {
    expect((await readLeadImage('d1', image({ content_type: 'image/png', blob_key: 'debate-d1.lead.png', bytes: PNG.length, sha256: sha256Hex(PNG) }), storeOf(PNG)))?.contentType).toBe('image/png');
    expect((await readLeadImage('d1', image({ content_type: 'image/webp', blob_key: 'debate-d1.lead.webp', bytes: WEBP.length, sha256: sha256Hex(WEBP) }), storeOf(WEBP)))?.contentType).toBe('image/webp');
  });
  it('returns null when the store has no file', async () => {
    expect(await readLeadImage('d1', image(), storeOf(null))).toBeNull();
  });
  it('refuses a bad key BEFORE touching the store', async () => {
    for (const [id, li] of [
      ['d1', image({ blob_key: 'debate-d2.lead.jpg' })], ['d1', image({ blob_key: '../x.jpg' })], ['d1', image({ blob_key: 'https://e.example/a.jpg' })],
      ['d1', image({ blob_key: 'debate-d1.lead.png' })], ['../d1', image()], ['', image()],
    ] as const) {
      const spy = vi.fn();
      await expect(readLeadImage(id, li, storeOf(JPEG, spy))).rejects.toMatchObject({ code: 'lead_image_key' });
      expect(spy).not.toHaveBeenCalled();
    }
  });
  it('refuses bytes over the cap or not the recorded length (lead_image_size)', async () => {
    const big = new Uint8Array(LEAD_IMAGE_MAX_BYTES + 1); big.set(JPEG);
    await expect(readLeadImage('d1', image({ bytes: big.length }), storeOf(big))).rejects.toMatchObject({ code: 'lead_image_size' });
    await expect(readLeadImage('d1', image({ bytes: JPEG.length + 1 }), storeOf(JPEG))).rejects.toMatchObject({ code: 'lead_image_size' });
  });
  it('refuses bytes that are not the stored content type (lead_image_type)', async () => {
    await expect(readLeadImage('d1', image({ bytes: PNG.length, sha256: sha256Hex(PNG) }), storeOf(PNG))).rejects.toMatchObject({ code: 'lead_image_type' });
  });
  it('refuses a SHA-256 that is not the recorded one (lead_image_sha), and a one-byte change is caught', async () => {
    const tampered = JPEG.slice(); tampered[10] ^= 1;
    await expect(readLeadImage('d1', image(), storeOf(tampered))).rejects.toMatchObject({ code: 'lead_image_sha' });
  });
  it('lets the store\'s own refusal through', async () => {
    const store: LeadImageStore = { read: async () => { throw new Error('outside the debates folder'); } };
    await expect(readLeadImage('d1', image(), store)).rejects.toThrow('outside the debates folder');
  });
});
