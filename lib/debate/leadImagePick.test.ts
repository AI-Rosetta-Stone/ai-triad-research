// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2243: pick and store the lead image. Security's fetch checklist (TL t/2243#12) and Second Opinion's two items (t/2243#13) are each pinned here.
import { describe, it, expect, vi } from 'vitest';
import {
  OPENVERSE_HOST, contentTypeFromSignature, imageSizeFromHeader, leadImageQueryTerms, licenseUrlOf, openverseSearchUrl, parseOpenverseResponse, pickAndStoreLeadImage,
  leadImagePickInput, rankCandidates, type LeadImageFetch, type OpenverseResult,
} from './leadImagePick.js';
import { sha256Hex, validateLeadImage } from './leadImage.js';

// ── image bytes with REAL headers ──
function jpeg(width: number, height: number, pad = 64): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  const app0 = [0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...sof, ...Array.from({ length: pad }, (_, i) => i & 255)]);
}
function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(40); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width); new DataView(b.buffer).setUint32(20, height); return b;
}
function webpLossy(width: number, height: number): Uint8Array {
  const b = new Uint8Array(40); b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a]);
  b[26] = width & 255; b[27] = (width >> 8) & 0x3f; b[28] = height & 255; b[29] = (height >> 8) & 0x3f; return b;
}
function webpLossless(width: number, height: number): Uint8Array {
  const b = new Uint8Array(40); b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 0, 0, 0, 0, 0x2f]);
  const bits = (width - 1) | ((height - 1) << 14); new DataView(b.buffer).setUint32(21, bits, true); return b;
}
function webpExt(width: number, height: number): Uint8Array {
  const b = new Uint8Array(40); b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
  const w = width - 1, h = height - 1; b[24] = w & 255; b[25] = (w >> 8) & 255; b[26] = (w >> 16) & 255; b[27] = h & 255; b[28] = (h >> 8) & 255; b[29] = (h >> 16) & 255; return b;
}

const result = (over: Partial<OpenverseResult> = {}): OpenverseResult => ({
  id: 'ov-1', title: 'AI governance policy workshop', creator: 'A. Photographer', creatorUrl: 'https://example.org/u/ap', url: 'https://img.example.org/a.jpg',
  landingUrl: 'https://example.org/photo/1', license: 'by', licenseVersion: '2.0', tags: ['policy', 'workshop'], width: 1600, height: 900, mature: false, ...over,
});
const reply = (...rs: Record<string, unknown>[]) => JSON.stringify({ results: rs });
const raw = (over: Record<string, unknown> = {}) => ({
  id: 'ov-1', title: 'AI governance policy workshop', creator: 'A. Photographer', creator_url: 'https://example.org/u/ap', url: 'https://img.example.org/a.jpg',
  foreign_landing_url: 'https://example.org/photo/1', license: 'by', license_version: '2.0', license_url: 'https://evil.example/not-the-deed', tags: [{ name: 'policy' }],
  width: 1600, height: 900, mature: false, ...over,
});
const enc = (s: string) => new TextEncoder().encode(s);
const TITLE = 'Should AI governance be set by policy';

function fakeFetch(search: string, images: Record<string, Uint8Array | { fail: string }>, searchFinal = `https://${OPENVERSE_HOST}/v1/images/`): { fetch: LeadImageFetch; calls: { url: string; maxBytes: number; timeoutMs: number }[] } {
  const calls: { url: string; maxBytes: number; timeoutMs: number }[] = [];
  const fetch: LeadImageFetch = async (url, opts) => {
    calls.push({ url, ...opts });
    if (new URL(url).hostname === OPENVERSE_HOST) return { ok: true, bytes: enc(search), finalUrl: searchFinal };
    const img = images[url];
    if (!img) return { ok: false, reason: 'http-error' };
    return 'fail' in img ? { ok: false, reason: img.fail } : { ok: true, bytes: img, finalUrl: url };
  };
  return { fetch, calls };
}
const storeSpy = () => { const writes: { key: string; bytes: Uint8Array; meta: unknown }[] = []; return { writes, store: { write: vi.fn(async (key: string, bytes: Uint8Array, meta: unknown) => { writes.push({ key, bytes, meta }); }) } }; };
const NOW = () => new Date('2026-12-16T05:00:00.000Z');

describe('leadImageQueryTerms: only the title leaves, as at most 5 plain terms', () => {
  it('drops stop words, short words, punctuation and duplicates, keeps order, caps at 5', () => {
    expect(leadImageQueryTerms('Should the AI governance of frontier models be set by policy, policy and law?')).toEqual(['governance', 'frontier', 'models', 'set', 'policy']);
  });
  it('a title of only stop words gives no terms', () => { expect(leadImageQueryTerms('What should be done about it')).toEqual(['done']); expect(leadImageQueryTerms('How can the and')).toEqual([]); });
  it('keeps nothing that is not a letter or digit', () => { expect(leadImageQueryTerms('ID: 12345 <script>alert(1)</script> & drop table')).toEqual(['12345', 'script', 'alert', 'drop', 'table']); });
});

describe('openverseSearchUrl: pinned host, https, the closed licence list, no mature content', () => {
  const u = new URL(openverseSearchUrl(['ai', 'policy']));
  it('is https on api.openverse.org only', () => { expect(u.protocol).toBe('https:'); expect(u.hostname).toBe('api.openverse.org'); expect(u.pathname).toBe('/v1/images/'); });
  it('asks for the closed licence list, commercial use, not mature, 20 results, and sends only the terms', () => {
    expect(u.searchParams.get('license')).toBe('cc0,pdm,by,by-sa');
    expect(u.searchParams.get('license_type')).toBe('commercial');
    expect(u.searchParams.get('mature')).toBe('false');
    expect(u.searchParams.get('page_size')).toBe('20');
    expect(u.searchParams.get('q')).toBe('ai policy');
    expect([...u.searchParams.keys()].sort()).toEqual(['license', 'license_type', 'mature', 'page_size', 'q']);
  });
});

describe('parseOpenverseResponse is defensive', () => {
  it('keeps well-formed results and drops the rest, never throws', () => {
    expect(parseOpenverseResponse('not json')).toEqual([]);
    expect(parseOpenverseResponse('{"results":"x"}')).toEqual([]);
    expect(parseOpenverseResponse(reply(raw(), { id: 'no-url' }, raw({ id: 'ov-2', tags: 'x', width: 'big' })))).toHaveLength(2);
    expect(parseOpenverseResponse(reply(raw()))[0]).toMatchObject({ id: 'ov-1', license: 'by', licenseVersion: '2.0', tags: ['policy'], width: 1600 });
  });
});

describe('licenseUrlOf: the deed address is rebuilt from the structured licence', () => {
  it('builds each one and refuses a missing or odd version', () => {
    expect(licenseUrlOf('by', '2.0')).toBe('https://creativecommons.org/licenses/by/2.0/');
    expect(licenseUrlOf('by-sa', '4.0')).toBe('https://creativecommons.org/licenses/by-sa/4.0/');
    expect(licenseUrlOf('cc0', undefined)).toBe('https://creativecommons.org/publicdomain/zero/1.0/');
    expect(licenseUrlOf('pdm', undefined)).toBe('https://creativecommons.org/publicdomain/mark/1.0/');
    expect(licenseUrlOf('by', undefined)).toBeNull();
    expect(licenseUrlOf('by', '4')).toBeNull();
    expect(licenseUrlOf('by', '4.0/../x')).toBeNull();
  });
});

describe('rankCandidates', () => {
  const terms = ['governance', 'policy', 'workshop'];
  it('needs two matched terms (one for a one-term query), counted from the title or the tags', () => {
    expect(rankCandidates(terms, [result({ title: 'policy', tags: [] })])).toHaveLength(0);
    expect(rankCandidates(terms, [result({ title: 'policy', tags: ['workshop'] })])).toHaveLength(1);
    expect(rankCandidates(['policy'], [result({ title: 'a policy', tags: [] })])).toHaveLength(1);
    expect(rankCandidates([], [result()])).toEqual([]);
  });
  it('matches whole words only', () => { expect(rankCandidates(['policy', 'workshop'], [result({ title: 'policymakers workshopping', tags: [] })])).toHaveLength(0); });
  it('refuses a licence outside the list, NC and ND included, and one without a version where it needs one', () => {
    for (const license of ['by-nc', 'by-nd', 'by-nc-sa', 'by-nc-nd', 'sampling+', 'x']) expect(rankCandidates(terms, [result({ license })]), license).toHaveLength(0);
    expect(rankCandidates(terms, [result({ license: 'by', licenseVersion: null })])).toHaveLength(0);
    expect(rankCandidates(terms, [result({ license: 'cc0', licenseVersion: null })])).toHaveLength(1);
  });
  it('refuses mature, non-https and too-small images, and keeps one whose size Openverse does not say', () => {
    expect(rankCandidates(terms, [result({ mature: true })])).toHaveLength(0);
    expect(rankCandidates(terms, [result({ url: 'http://img.example.org/a.jpg' })])).toHaveLength(0);
    expect(rankCandidates(terms, [result({ landingUrl: 'javascript:alert(1)' })])).toHaveLength(0);
    expect(rankCandidates(terms, [result({ width: 799 })])).toHaveLength(0);
    expect(rankCandidates(terms, [result({ height: 399 })])).toHaveLength(0);
    expect(rankCandidates(terms, [result({ width: 800, height: 400 })])).toHaveLength(1);
    expect(rankCandidates(terms, [result({ width: null, height: null })])).toHaveLength(1);
  });
  it('skips a photo of a person unless the query names people', () => {
    expect(rankCandidates(terms, [result({ tags: ['portrait', 'policy'] })])).toHaveLength(0);
    expect(rankCandidates(terms, [result({ title: 'Portrait of a policy workshop speaker', tags: ['governance'] })])).toHaveLength(0);
    expect(rankCandidates(['portrait', 'policy'], [result({ tags: ['portrait', 'policy'] })])).toHaveLength(1);
  });
  it('puts the most matched terms first, then Openverse\'s own order', () => {
    const out = rankCandidates(terms, [result({ id: 'a', title: 'policy workshop', tags: [] }), result({ id: 'b', title: 'governance policy workshop', tags: [] }), result({ id: 'c', title: 'policy workshop', tags: [] })]);
    expect(out.map(c => c.result.id)).toEqual(['b', 'a', 'c']);
    expect(out[0].matched).toEqual(['governance', 'policy', 'workshop']);
  });
});

describe('imageSizeFromHeader reads the header only, for every type', () => {
  it('JPEG (past other segments), PNG, and the three WebP forms', () => {
    expect(imageSizeFromHeader(jpeg(1600, 900), 'image/jpeg')).toEqual({ width: 1600, height: 900 });
    expect(imageSizeFromHeader(png(1280, 720), 'image/png')).toEqual({ width: 1280, height: 720 });
    expect(imageSizeFromHeader(webpLossy(1024, 768), 'image/webp')).toEqual({ width: 1024, height: 768 });
    expect(imageSizeFromHeader(webpLossless(1500, 600), 'image/webp')).toEqual({ width: 1500, height: 600 });
    expect(imageSizeFromHeader(webpExt(2000, 1000), 'image/webp')).toEqual({ width: 2000, height: 1000 });
  });
  it('is null when the header is truncated or not the expected chunk', () => {
    expect(imageSizeFromHeader(Uint8Array.from([0xff, 0xd8, 0xff]), 'image/jpeg')).toBeNull();
    expect(imageSizeFromHeader(png(1, 1).slice(0, 20), 'image/png')).toBeNull();
    expect(imageSizeFromHeader(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x58, 0x58, 0x58, 0x58, ...new Array(20).fill(0)]), 'image/webp')).toBeNull();
  });
  it('contentTypeFromSignature knows the three types and refuses SVG, GIF and HTML', () => {
    expect(contentTypeFromSignature(jpeg(10, 10))).toBe('image/jpeg');
    expect(contentTypeFromSignature(png(10, 10))).toBe('image/png');
    expect(contentTypeFromSignature(webpLossy(10, 10))).toBe('image/webp');
    expect(contentTypeFromSignature(enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(contentTypeFromSignature(enc('GIF89a....'))).toBeNull();
    expect(contentTypeFromSignature(enc('<html>'))).toBeNull();
  });
});

describe('pickAndStoreLeadImage', () => {
  it('stores the best candidate and returns a lead_image that VALIDATES for this debate, with our own licence URL and the header size', async () => {
    const bytes = jpeg(1600, 900);
    const { fetch, calls } = fakeFetch(reply(raw()), { 'https://img.example.org/a.jpg': bytes });
    const { store, writes } = storeSpy();
    const r = await pickAndStoreLeadImage({ fetch, store, now: NOW }, { debateId: 'd1', title: TITLE });
    expect(r.attempt).toEqual({ at: '2026-12-16T05:00:00.000Z', outcome: 'stored', query: 'governance set policy' });
    expect(r.lead_image).toBeDefined();
    const li = r.lead_image!;
    expect(validateLeadImage(li, 'd1')).toEqual({ ok: true, value: li });
    expect(li).toMatchObject({ source: 'openverse', openverse_id: 'ov-1', license: 'by', license_version: '2.0', width: 1600, height: 900, content_type: 'image/jpeg', blob_key: 'debate-d1.lead.jpg', bytes: bytes.length, sha256: sha256Hex(bytes) });
    expect(li.license_url).toBe('https://creativecommons.org/licenses/by/2.0/');     // ours, not 'https://evil.example/not-the-deed'
    expect(JSON.stringify(li)).not.toContain('evil.example');
    expect(li.matched_terms).toEqual(['governance', 'policy']);
    expect(writes).toHaveLength(1);
    expect(writes[0].key).toBe('debate-d1.lead.jpg');
    expect(writes[0].meta).toEqual({ contentType: 'image/jpeg', width: 1600, height: 900 });
    // the checklist, on the calls: the search is on the pinned host with a timeout and a byte cap; the image has the 2 MB cap and a timeout
    expect(calls[0].url.startsWith(`https://${OPENVERSE_HOST}/v1/images/?`)).toBe(true);
    expect(calls[0]).toMatchObject({ maxBytes: 256 * 1024, timeoutMs: 5000, httpsOnly: true, allowedPorts: [443], maxRedirects: 0 });
    expect(calls[1]).toMatchObject({ url: 'https://img.example.org/a.jpg', maxBytes: 2 * 1024 * 1024, timeoutMs: 10000, httpsOnly: true, allowedPorts: [443], maxRedirects: 3 });
  });

  it('the size comes from the HEADER, not from what Openverse said', async () => {
    const { fetch } = fakeFetch(reply(raw({ width: 5000, height: 5000 })), { 'https://img.example.org/a.jpg': png(1000, 700) });
    const { store } = storeSpy();
    const r = await pickAndStoreLeadImage({ fetch, store, now: NOW }, { debateId: 'd1', title: TITLE });
    // Openverse said 5000x5000 (accepted: not too small); the header says 1000x700, and that is what is stored
    expect(r.lead_image).toMatchObject({ width: 1000, height: 700, content_type: 'image/png', blob_key: 'debate-d1.lead.png' });
  });

  it.each([
    ['a width over 2400 in the header', jpeg(2401, 900)],
    ['a height over 2400 in the header', jpeg(1600, 2401)],
    ['an image under 800 wide in the header', jpeg(799, 900)],
    ['an image under 400 high in the header', jpeg(1600, 399)],
    ['an SVG', enc('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"></svg>')],
    ['a GIF', enc('GIF89a' + 'x'.repeat(50))],
    ['an image with no readable size', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46])],
  ])('refuses %s: nothing is stored, the outcome is fetch-failed with one WARN', async (_name, bytes) => {
    const { fetch } = fakeFetch(reply(raw()), { 'https://img.example.org/a.jpg': bytes });
    const { store, writes } = storeSpy(); const warn = vi.fn();
    const r = await pickAndStoreLeadImage({ fetch, store, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(r.lead_image).toBeUndefined();
    expect(r.attempt.outcome).toBe('fetch-failed');
    expect(writes).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['799x900', jpeg(799, 900), 'the image is 799x900, under 800x400'],
    ['1600x399', jpeg(1600, 399), 'the image is 1600x399, under 800x400'],
    ['1x1', png(1, 1), 'the image is 1x1, under 800x400'],
  ])('a %s image: the WARN says it is under the minimum, and nothing is stored (not a swallowed throw)', async (_n, bytes, text) => {
    const { fetch } = fakeFetch(reply(raw()), { 'https://img.example.org/a.jpg': bytes });
    const { store, writes } = storeSpy(); const warn = vi.fn();
    const r = await pickAndStoreLeadImage({ fetch, store, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(r.attempt.outcome).toBe('fetch-failed');
    expect(writes).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(text));
  });

  it('exactly 800x400 is stored (the minimum is inclusive)', async () => {
    const { fetch } = fakeFetch(reply(raw()), { 'https://img.example.org/a.jpg': jpeg(800, 400) });
    const { store, writes } = storeSpy();
    const r = await pickAndStoreLeadImage({ fetch, store, now: NOW }, { debateId: 'd1', title: TITLE });
    expect(r.attempt.outcome).toBe('stored');
    expect(r.lead_image).toMatchObject({ width: 800, height: 400 });
    expect(writes).toHaveLength(1);
  });

  it('a download over the byte cap that the guarded fetch reports as too-large leaves no image', async () => {
    const { fetch } = fakeFetch(reply(raw()), { 'https://img.example.org/a.jpg': { fail: 'too-large' } });
    const { store, writes } = storeSpy(); const warn = vi.fn();
    const r = await pickAndStoreLeadImage({ fetch, store, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(r.attempt.outcome).toBe('fetch-failed');
    expect(warn.mock.calls[0][0]).toContain('too-large');
    expect(writes).toHaveLength(0);
  });

  it('bytes over 2 MB are refused even if the fetch let them through', async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1); big.set(jpeg(1600, 900));
    const { fetch } = fakeFetch(reply(raw()), { 'https://img.example.org/a.jpg': big });
    const { store, writes } = storeSpy();
    expect((await pickAndStoreLeadImage({ fetch, store, now: NOW }, { debateId: 'd1', title: TITLE })).lead_image).toBeUndefined();
    expect(writes).toHaveLength(0);
  });

  it('tries the next candidate when the first cannot be used, at most three', async () => {
    const results = [1, 2, 3, 4].map(n => raw({ id: `ov-${n}`, url: `https://img.example.org/${n}.jpg`, title: 'AI governance policy' }));
    const { fetch, calls } = fakeFetch(reply(...results), { 'https://img.example.org/1.jpg': enc('<svg/>'), 'https://img.example.org/2.jpg': { fail: 'timeout' }, 'https://img.example.org/3.jpg': jpeg(1600, 900), 'https://img.example.org/4.jpg': jpeg(1600, 900) });
    const { store } = storeSpy();
    const r = await pickAndStoreLeadImage({ fetch, store, now: NOW }, { debateId: 'd1', title: TITLE });
    expect(r.lead_image?.openverse_id).toBe('ov-3');
    expect(calls.map(c => c.url).filter(u => u.endsWith('.jpg'))).toEqual(['https://img.example.org/1.jpg', 'https://img.example.org/2.jpg', 'https://img.example.org/3.jpg']);
    const none = fakeFetch(reply(...results), {}); const { store: s2, writes } = storeSpy();
    const r2 = await pickAndStoreLeadImage({ fetch: none.fetch, store: s2, now: NOW }, { debateId: 'd1', title: TITLE });
    expect(r2.attempt.outcome).toBe('fetch-failed');
    expect(none.calls.filter(c => c.url.endsWith('.jpg'))).toHaveLength(3);
    expect(writes).toHaveLength(0);
  });

  it('no usable candidate is no-match with the query recorded; an empty title makes no call at all', async () => {
    const { fetch, calls } = fakeFetch(reply(raw({ license: 'by-nd' })), {});
    const { store } = storeSpy();
    expect((await pickAndStoreLeadImage({ fetch, store, now: NOW }, { debateId: 'd1', title: TITLE })).attempt).toEqual({ at: '2026-12-16T05:00:00.000Z', outcome: 'no-match', query: 'governance set policy' });
    const none = fakeFetch('', {});
    expect((await pickAndStoreLeadImage({ fetch: none.fetch, store, now: NOW }, { debateId: 'd1', title: 'How can the and' })).attempt.outcome).toBe('no-match');
    expect(none.calls).toHaveLength(0);
    expect(calls).toHaveLength(5);   // t/2364: all terms, the 2 longest, then 3 single terms; none ranks
  });

  it('a search that fails, or that ends on another host after redirects, is fetch-failed and no image URL is fetched', async () => {
    const failing: LeadImageFetch = async () => ({ ok: false, reason: 'ssrf-blocked' });
    const { store } = storeSpy(); const warn = vi.fn();
    const r = await pickAndStoreLeadImage({ fetch: failing, store, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(r.attempt.outcome).toBe('fetch-failed');
    expect(warn.mock.calls[0][0]).toContain('ssrf-blocked');
    const redirected = fakeFetch(reply(raw()), { 'https://img.example.org/a.jpg': jpeg(1600, 900) }, 'https://evil.example/v1/images/');
    const r2 = await pickAndStoreLeadImage({ fetch: redirected.fetch, store, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(r2.attempt.outcome).toBe('fetch-failed');
    expect(redirected.calls).toHaveLength(1);
  });

  it('never throws: a throwing fetch and a throwing store are outcomes', async () => {
    const boom: LeadImageFetch = async () => { throw new Error('socket hang up'); };
    const { store } = storeSpy(); const warn = vi.fn();
    const r = await pickAndStoreLeadImage({ fetch: boom, store, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(r.attempt.outcome).toBe('fetch-failed');
    expect(warn.mock.calls[0][0]).toContain('socket hang up');
    const { fetch } = fakeFetch(reply(raw()), { 'https://img.example.org/a.jpg': jpeg(1600, 900) });
    const badStore = { write: async () => { throw new Error('disk full'); } };
    const r2 = await pickAndStoreLeadImage({ fetch, store: badStore, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(r2.lead_image).toBeUndefined();
    expect(r2.attempt.outcome).toBe('fetch-failed');
  });

  it('plain-text fields: a creator and title with control characters and markup become plain text within the caps, and the record still validates', async () => {
    const { fetch } = fakeFetch(reply(raw({ creator: 'Bad\u0000 <b>Name</b>\n', title: 'AI governance policy\t' + 'x'.repeat(400) })), { 'https://img.example.org/a.jpg': jpeg(1600, 900) });
    const { store } = storeSpy();
    const r = await pickAndStoreLeadImage({ fetch, store, now: NOW }, { debateId: 'd1', title: TITLE });
    expect(r.lead_image).toBeDefined();
    expect(validateLeadImage(r.lead_image, 'd1').ok).toBe(true);
    expect(r.lead_image!.creator).toBe('Bad <b>Name</b>');   // plain text (a view renders it as text, never as HTML)
  });
});

describe('leadImagePickInput: one pick, after a synthesis, from the stored debate\'s own title', () => {
  const synth = [{ metadata: { synthesis: { areas_of_agreement: [] } } }];
  it('is due once there is a synthesis and neither a lead_image nor an attempt', () => {
    expect(leadImagePickInput({ id: 'd1', title: 'The debate', transcript: synth })).toEqual({ debateId: 'd1', title: 'The debate' });
  });
  it('is not due without a synthesis, with a lead_image, or with an attempt of any outcome', () => {
    expect(leadImagePickInput({ id: 'd1', title: 'T', transcript: [{ metadata: {} }, { metadata: null }, {}] })).toBeNull();
    expect(leadImagePickInput({ id: 'd1', title: 'T', transcript: [{ metadata: { synthesis: null } }] })).toBeNull();
    expect(leadImagePickInput({ id: 'd1', title: 'T' })).toBeNull();
    expect(leadImagePickInput({ id: 'd1', title: 'T', transcript: synth, lead_image: {} })).toBeNull();
    for (const outcome of ['stored', 'no-match', 'fetch-failed', 'disabled']) expect(leadImagePickInput({ id: 'd1', title: 'T', transcript: synth, lead_image_attempt: { outcome } })).toBeNull();
  });
  it('takes the drafted topic title first, then the debate title, then the topic text, and none when all are blank', () => {
    expect(leadImagePickInput({ id: 'd1', title: 'Debate title', topic: { title: 'Drafted title', final: 'https://x.example/a' }, transcript: synth })?.title).toBe('Drafted title');
    expect(leadImagePickInput({ id: 'd1', title: 'Debate title', topic: { final: 'topic text' }, transcript: synth })?.title).toBe('Debate title');
    expect(leadImagePickInput({ id: 'd1', title: '  ', topic: { final: 'topic text' }, transcript: synth })?.title).toBe('topic text');
    expect(leadImagePickInput({ id: 'd1', title: ' ', topic: { title: '', final: '' }, transcript: synth })).toBeNull();
  });
  it('caps the title at 300 characters', () => {
    expect(leadImagePickInput({ id: 'd1', title: 'x'.repeat(500), transcript: synth })?.title).toHaveLength(300);
  });
});
