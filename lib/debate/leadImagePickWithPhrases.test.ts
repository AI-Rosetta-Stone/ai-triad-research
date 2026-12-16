// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { OPENVERSE_HOST, type LeadImageFetch } from './leadImagePick.js';
import { MAX_SEARCHES_PER_DEBATE, pickLeadImageWithPhrases, type PhraseCallDeps } from './leadImagePickWithPhrases.js';

function jpeg(width: number, height: number): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, ...sof, ...Array.from({ length: 64 }, (_, i) => i & 255)]);
}
const hit = (title: string) => ({ id: 'ov-1', title, creator: 'A', url: 'https://img.example.org/a.jpg', foreign_landing_url: 'https://example.org/p/1', license: 'by', license_version: '2.0', tags: [], width: 1600, height: 900, mature: false });
function fetchFor(answers: Record<string, string>, fail?: string): { fetch: LeadImageFetch; queries: string[] } {
  const queries: string[] = [];
  const fetch: LeadImageFetch = async (url) => {
    if (new URL(url).hostname === OPENVERSE_HOST) {
      if (fail) return { ok: false, reason: fail };
      const q = new URL(url).searchParams.get('q') ?? '';
      queries.push(q);
      return { ok: true, bytes: new TextEncoder().encode(JSON.stringify({ results: answers[q] ? [hit(answers[q])] : [] })), finalUrl: `https://${OPENVERSE_HOST}/v1/images/` };
    }
    return { ok: true, bytes: jpeg(1600, 900), finalUrl: url };
  };
  return { fetch, queries };
}
const store = { write: async () => undefined };
const phrasing = (reply: string | Error): PhraseCallDeps & { generate: ReturnType<typeof vi.fn> } => ({
  model: 'flash-lite', pricing: { inputPer1M: 0.1, outputPer1M: 0.4 }, maxTokens: 256, warn: vi.fn(),
  generate: vi.fn(async () => { if (reply instanceof Error) throw reply; return reply; }),
});
const TITLE = 'Legal limits on AI development';

describe('pickLeadImageWithPhrases', () => {
  it('makes no model call when the title cascade stores a pick', async () => {
    const { fetch } = fetchFor({ 'legal limits development': 'Legal limits on development' });
    const p = phrasing('{"phrases":["courthouse steps"]}');
    const r = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE }, p);
    expect(r.attempt.outcome).toBe('stored');
    expect(r.phraseCall).toBeUndefined();
    expect(p.generate).not.toHaveBeenCalled();
  });
  it('on no-match makes ONE call and searches only the phrases; the phrase pick stores and counts all searches', async () => {
    const { fetch, queries } = fetchFor({ 'courthouse steps': 'Old courthouse steps' });
    const p = phrasing('{"phrases":["courthouse steps","gavel"]}');
    const r = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE }, p);
    expect(p.generate).toHaveBeenCalledTimes(1);
    expect(r.attempt.outcome).toBe('stored');
    expect(r.step).toBe('phrase');
    expect(r.phraseCall).toMatchObject({ outcome: 'ok', phrases: ['courthouse steps', 'gavel'] });
    expect(queries.slice(-1)).toEqual(['courthouse steps']);
    expect(queries.filter(q => q === 'gavel')).toHaveLength(0);   // a one-word phrase is never searched
    expect(r.searches).toBe(queries.length);
  });
  it('when the phrases find nothing the result is no-match (no single-term fallback)', async () => {
    const { fetch, queries } = fetchFor({});
    const r = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE }, phrasing('{"phrases":["server room","dark corridor"]}'));
    expect(r.attempt.outcome).toBe('no-match');
    expect(queries.every(q => q.includes(' '))).toBe(true);
  });
  it('a refused or failed phrase call leaves the title cascade result and still reports the call', async () => {
    const { fetch } = fetchFor({});
    const refused = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE }, { ...phrasing('{}'), model: undefined });
    expect(refused.attempt.outcome).toBe('disabled');   // "we never asked" is not "nothing found"
    expect(refused.phraseCall).toMatchObject({ outcome: 'disabled' });
    const failed = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE }, phrasing(new Error('boom')));
    expect(failed.attempt.outcome).toBe('fetch-failed');   // transient; the code makes a later retry possible, no sweep exists yet
    expect(failed.phraseCall).toMatchObject({ outcome: 'failed', reason: 'call-failed' });
    const empty = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE }, phrasing('nothing useful'));
    expect(empty.attempt.outcome).toBe('no-match');
    expect(empty.phraseCall).toMatchObject({ outcome: 'failed', reason: 'no-usable-phrase' });
  });
  it('a failed search (quota or 5xx) does not spend: no phrase call', async () => {
    const { fetch } = fetchFor({}, 'http-429');
    const p = phrasing('{"phrases":["server room"]}');
    const r = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE }, p);
    expect(r.attempt.outcome).toBe('fetch-failed');
    expect(p.generate).not.toHaveBeenCalled();
  });
  it('the two stages share 6 searches: the phrase stage gets what the title stage left, and no call when none is left', async () => {
    const { fetch, queries } = fetchFor({});
    const p = phrasing('{"phrases":["courthouse steps","server room","data centre"]}');
    const r = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: 'alpha bravo charlie delta echoes foxtrot' }, p);
    expect(r.searches).toBe(queries.length);
    expect(r.searches).toBeLessThanOrEqual(MAX_SEARCHES_PER_DEBATE);
    const one = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE }, p);
    expect(one.searches).toBeLessThanOrEqual(MAX_SEARCHES_PER_DEBATE);
  });
  it('without phrase deps it is the title cascade alone', async () => {
    const { fetch } = fetchFor({});
    const r = await pickLeadImageWithPhrases({ fetch, store }, { debateId: 'd1', title: TITLE });
    expect(r.attempt.outcome).toBe('no-match');
    expect(r.phraseCall).toBeUndefined();
  });
});
