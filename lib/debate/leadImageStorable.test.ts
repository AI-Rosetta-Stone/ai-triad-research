// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2296 item 3: assertStorableLeadImage, the one write-side check the desktop writer and the hosted store share. Each refusal is its own case.
import { describe, it, expect } from 'vitest';
import { assertStorableLeadImage, checkImageBytes } from './leadImagePick.js';
import { LEAD_IMAGE_MAX_BYTES, LEAD_IMAGE_MAX_PIXELS } from './leadImageCredit.js';

function jpeg(width: number, height: number, pad = 64): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, ...sof, ...Array.from({ length: pad }, (_, i) => i & 255)]);
}
function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(40); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width); new DataView(b.buffer).setUint32(20, height); return b;
}
const code = (fn: () => unknown): string | undefined => { try { fn(); } catch (e) { return (e as { code?: string }).code; } return undefined; };

describe('assertStorableLeadImage', () => {
  it('accepts a JPEG and a PNG under their own keys and answers type and header size', () => {
    expect(assertStorableLeadImage('debate-d1.lead.jpg', jpeg(1600, 900))).toEqual({ contentType: 'image/jpeg', width: 1600, height: 900 });
    expect(assertStorableLeadImage('debate-d1.lead.png', png(1200, 800))).toEqual({ contentType: 'image/png', width: 1200, height: 800 });
  });
  it('accepts the exact limits: 2400 pixels and a 2 MB file', () => {
    expect(assertStorableLeadImage('debate-d1.lead.jpg', jpeg(LEAD_IMAGE_MAX_PIXELS, LEAD_IMAGE_MAX_PIXELS)).width).toBe(LEAD_IMAGE_MAX_PIXELS);
    const atCap = jpeg(1600, 900, LEAD_IMAGE_MAX_BYTES - jpeg(1600, 900, 0).length);
    expect(atCap.length).toBe(LEAD_IMAGE_MAX_BYTES);
    expect(code(() => assertStorableLeadImage('debate-d1.lead.jpg', atCap))).toBeUndefined();
  });
  it.each(['debate-d1.lead.gif', 'debate-d1.jpg', '../debate-d1.lead.jpg', 'debate-.lead.jpg', 'debate-d1.lead.jpg.tmp', ''])('refuses the key %j', (key) => {
    expect(code(() => assertStorableLeadImage(key, jpeg(1600, 900)))).toBe('lead_image_key');
  });
  it('refuses a key that is not a string', () => {
    expect(code(() => assertStorableLeadImage(undefined as unknown as string, jpeg(1600, 900)))).toBe('lead_image_key');
  });
  it('refuses bytes that are not an image, empty bytes, and SVG', () => {
    expect(code(() => assertStorableLeadImage('debate-d1.lead.jpg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')))).toBe('lead_image_type');
    expect(code(() => assertStorableLeadImage('debate-d1.lead.jpg', new Uint8Array(0)))).toBe('lead_image_type');
  });
  it('refuses a file one byte over 2 MB', () => {
    const over = jpeg(1600, 900, LEAD_IMAGE_MAX_BYTES - jpeg(1600, 900, 0).length + 1);
    expect(code(() => assertStorableLeadImage('debate-d1.lead.jpg', over))).toBe('lead_image_size');
  });
  it('refuses a header over 2400 pixels, a zero size and a header that gives no size', () => {
    expect(code(() => assertStorableLeadImage('debate-d1.lead.jpg', jpeg(LEAD_IMAGE_MAX_PIXELS + 1, 900)))).toBe('lead_image_size');
    expect(code(() => assertStorableLeadImage('debate-d1.lead.jpg', jpeg(900, LEAD_IMAGE_MAX_PIXELS + 1)))).toBe('lead_image_size');
    expect(code(() => assertStorableLeadImage('debate-d1.lead.png', png(0, 900)))).toBe('lead_image_size');
    expect(code(() => assertStorableLeadImage('debate-d1.lead.jpg', Uint8Array.from([0xff, 0xd8, 0xff])))).toBe('lead_image_size');
  });
  it('refuses a PNG stored under a .jpg key, and the reverse', () => {
    expect(code(() => assertStorableLeadImage('debate-d1.lead.jpg', png(1600, 900)))).toBe('lead_image_type');
    expect(code(() => assertStorableLeadImage('debate-d1.lead.png', jpeg(1600, 900)))).toBe('lead_image_type');
  });
});

describe('checkImageBytes', () => {
  it('names the reason in words', () => {
    const r = checkImageBytes(jpeg(5000, 900));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toContain('5000x900');
  });
});
