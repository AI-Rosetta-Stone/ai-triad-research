// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2243 (RefactorerComplex mutation gate at ba4ec67b8, p/396#73): the search-result keys one at a time, a record without title or creator, and the two search
// problem texts. Tests only.
import { describe, it, expect, vi } from 'vitest';
import { OPENVERSE_HOST, parseOpenverseResponse, pickAndStoreLeadImage, type LeadImageFetch } from './leadImagePick.js';

const IMG = 'https://img.example.org/a.jpg';
const NOW = () => new Date('2026-12-16T05:00:00.000Z');
const TITLE = 'Should AI governance be set by policy';
const enc = (s: string) => new TextEncoder().encode(s);

function jpeg(width: number, height: number): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, ...sof, ...Array.from({ length: 64 }, (_, i) => i & 255)]);
}
const raw = (over: Record<string, unknown> = {}) => ({
  id: 'ov-1', title: 'AI governance policy workshop', creator: 'A. Photographer', creator_url: 'https://example.org/u/ap', url: IMG,
  foreign_landing_url: 'https://example.org/photo/1', license: 'by', license_version: '2.0', tags: [{ name: 'policy' }], width: 1600, height: 900, mature: false, ...over,
});
const fetchOf = (record: Record<string, unknown>, searchFinal = `https://${OPENVERSE_HOST}/v1/images/`): LeadImageFetch => async (url) => (
  new URL(url).hostname === OPENVERSE_HOST ? { ok: true, bytes: enc(JSON.stringify({ results: [record] })), finalUrl: searchFinal } : { ok: true, bytes: jpeg(1600, 900), finalUrl: url }
);
const store = { write: vi.fn(async () => undefined) };

describe('parseOpenverseResponse: a result missing any ONE of id, url, landing url or licence is dropped', () => {
  it.each(['id', 'url', 'foreign_landing_url', 'license'])('without %s', (key) => {
    expect(parseOpenverseResponse(JSON.stringify({ results: [raw({ [key]: undefined })] }))).toEqual([]);
    expect(parseOpenverseResponse(JSON.stringify({ results: [raw({ [key]: '' })] }))).toEqual([]);
  });
  it('the complete result is kept', () => { expect(parseOpenverseResponse(JSON.stringify({ results: [raw()] }))).toHaveLength(1); });
});

describe('the stored record of a pick, by what the result carries', () => {
  it('a result with a title and a creator keeps both, and the creator url', async () => {
    const r = await pickAndStoreLeadImage({ fetch: fetchOf(raw()), store, now: NOW }, { debateId: 'd1', title: TITLE });
    expect(r.lead_image).toMatchObject({ title: 'AI governance policy workshop', creator: 'A. Photographer', creator_url: 'https://example.org/u/ap' });
  });
  it('a result with no title is not picked: a match must be in the image title, tags alone do not count (t/2364)', async () => {
    const r = await pickAndStoreLeadImage({ fetch: fetchOf(raw({ title: undefined, tags: [{ name: 'governance' }, { name: 'policy' }] })), store, now: NOW }, { debateId: 'd1', title: TITLE });
    expect(r.attempt.outcome).toBe('no-match');
    expect(r.lead_image).toBeUndefined();
  });
  it('a result with no creator stores no creator and no creator url, even when it gave a creator url', async () => {
    const r = await pickAndStoreLeadImage({ fetch: fetchOf(raw({ creator: undefined })), store, now: NOW }, { debateId: 'd1', title: TITLE });
    expect(r.attempt.outcome).toBe('stored');
    expect('creator' in r.lead_image!).toBe(false);
    expect('creator_url' in r.lead_image!).toBe(false);
  });
  it('a creator url that is not https is not stored', async () => {
    const r = await pickAndStoreLeadImage({ fetch: fetchOf(raw({ creator_url: 'http://example.org/u/ap' })), store, now: NOW }, { debateId: 'd1', title: TITLE });
    expect('creator_url' in r.lead_image!).toBe(false);
  });
});

describe('the warn text of a failed search', () => {
  it('a failed search names the reason, and a redirect off the pinned host names the host', async () => {
    const warn = vi.fn();
    const failing: LeadImageFetch = async () => ({ ok: false, reason: 'ssrf-blocked' });
    await pickAndStoreLeadImage({ fetch: failing, store, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(warn).toHaveBeenLastCalledWith(`Lead image: the search failed (ssrf-blocked, ${OPENVERSE_HOST})`);
    await pickAndStoreLeadImage({ fetch: fetchOf(raw(), 'https://evil.example/v1/images/'), store, now: NOW, warn }, { debateId: 'd1', title: TITLE });
    expect(warn).toHaveBeenLastCalledWith(`Lead image: the search ended on evil.example, not ${OPENVERSE_HOST}`);
  });
});
