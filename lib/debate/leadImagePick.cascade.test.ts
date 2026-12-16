// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2364: the query cascade of the lead image pick (all terms, 2 most specific, single terms, node labels). */
import { describe, it, expect } from 'vitest';
import { OPENVERSE_HOST, leadImageQueryCascade, pickAndStoreLeadImage, type LeadImageFetch } from './leadImagePick.js';

function jpeg(width: number, height: number): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, ...sof, ...Array.from({ length: 64 }, (_, i) => i & 255)]);
}
const hit = (title: string) => ({
  id: 'ov-1', title, creator: 'A', url: 'https://img.example.org/a.jpg', foreign_landing_url: 'https://example.org/p/1', license: 'by', license_version: '2.0',
  tags: [], width: 1600, height: 900, mature: false,
});
/** A search that answers only the queries in `answers` (by q text); every other query returns no results. */
function fetchFor(answers: Record<string, string>): { fetch: LeadImageFetch; queries: string[] } {
  const queries: string[] = [];
  const fetch: LeadImageFetch = async (url) => {
    if (new URL(url).hostname === OPENVERSE_HOST) {
      const q = new URL(url).searchParams.get('q') ?? '';
      queries.push(q);
      return { ok: true, bytes: new TextEncoder().encode(JSON.stringify({ results: answers[q] ? [hit(answers[q])] : [] })), finalUrl: `https://${OPENVERSE_HOST}/v1/images/` };
    }
    return { ok: true, bytes: jpeg(1600, 900), finalUrl: url };
  };
  return { fetch, queries };
}
const store = { write: async () => undefined };

describe('leadImageQueryCascade', () => {
  it('orders all terms, the 2 longest, single longest terms (one slot of the cap of 5 kept for labels), then node labels', () => {
    const c = leadImageQueryCascade('Frontier regulation licensing', ['Open weights release']);
    expect(c.map(q => `${q.step}:${q.terms.join('+')}`)).toEqual([
      'all-terms:frontier+regulation+licensing',
      'two-terms:regulation+licensing',
      'single-term:regulation', 'single-term:licensing',
      'node-labels:weights+release',
    ]);
  });
  it('a one-term title is one query; a two-term title has no separate two-terms step', () => {
    expect(leadImageQueryCascade('Alignment').map(q => q.step)).toEqual(['all-terms']);
    expect(leadImageQueryCascade('Alignment tax').map(q => q.step)).toEqual(['all-terms', 'single-term', 'single-term']);
  });
  it('never exceeds 5 searches and keeps a slot for a node label on a 5-term title', () => {
    const c = leadImageQueryCascade('alpha bravo charlie delta echoes', ['zulu yankee']);
    expect(c).toHaveLength(5);
    expect(c.at(-1)?.step).toBe('node-labels');
    expect(leadImageQueryCascade('alpha bravo charlie delta echoes')).toHaveLength(5);
  });
  it('caps node labels at 2 and has nothing for a title with no terms', () => {
    expect(leadImageQueryCascade('Alignment', ['aaa bbb', 'ccc ddd', 'eee fff']).filter(q => q.step === 'node-labels')).toHaveLength(2);
    expect(leadImageQueryCascade('what is it', ['aaa bbb'])).toEqual([]);
  });
});

describe('pickAndStoreLeadImage cascade', () => {
  it('falls through to the 2-term query and reports the winning step', async () => {
    const { fetch, queries } = fetchFor({ 'regulation licensing': 'Regulation and licensing office' });
    const r = await pickAndStoreLeadImage({ fetch, store }, { debateId: 'd1', title: 'Frontier regulation licensing' });
    expect(queries).toEqual(['frontier regulation licensing', 'regulation licensing']);
    expect(r.step).toBe('two-terms');
    expect(r.attempt).toMatchObject({ outcome: 'stored', query: 'regulation licensing' });
    expect(r.lead_image?.query).toBe('regulation licensing');
  });
  it('a single-term step needs that one term in the image title; a later node label can win', async () => {
    const { fetch, queries } = fetchFor({ 'weights release': 'Open weights release party' });
    const r = await pickAndStoreLeadImage({ fetch, store }, { debateId: 'd1', title: 'Alignment tax', nodeLabels: ['Open weights release'] });
    expect(queries.at(-1)).toBe('weights release');
    expect(r.step).toBe('node-labels');
  });
  it('is no-match, recording the first (all-terms) query, when every step is empty', async () => {
    const { fetch, queries } = fetchFor({});
    const r = await pickAndStoreLeadImage({ fetch, store }, { debateId: 'd1', title: 'Frontier regulation licensing' });
    expect(r.attempt).toMatchObject({ outcome: 'no-match', query: 'frontier regulation licensing' });
    expect(r.step).toBeUndefined();
    expect(queries).toHaveLength(5);
    expect(r.searches).toBe(5);
  });
  it('a search failure ends the pick (no further steps)', async () => {
    const queries: string[] = [];
    const fetch: LeadImageFetch = async (url) => { queries.push(url); return { ok: false, reason: 'http-429' }; };
    const r = await pickAndStoreLeadImage({ fetch, store }, { debateId: 'd1', title: 'Frontier regulation licensing' });
    expect(r.attempt.outcome).toBe('fetch-failed');
    expect(queries).toHaveLength(1);
    expect(r.searches).toBe(1);
  });
});
