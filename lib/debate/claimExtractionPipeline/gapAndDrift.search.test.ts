// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3397: a fact check searches with a plain request, then judges what it found. One that ran no web
// search neither supports nor disputes its claim.

import { describe, it, expect, vi } from 'vitest';
import { verifyPreciseClaims, NOT_SEARCHED } from './gapAndDrift.js';
import type { ClaimExtractionContext } from './context.js';
import { factCheckSearchPrompt, factCheckVerdictPrompt } from '../factCheckSearchPrompt.js';
import type { ArgumentNetworkNode } from '../types.js';

vi.mock('./helpers.js', async (actual) => ({ ...await actual<typeof import('./helpers.js')>(), runEvidenceQbaf: vi.fn(async () => false) }));

const claim = () => ({ id: 'AN-1', text: 'Drivers pay up to fifteen dollars daily.', speaker: 'safetyist', bdi_category: 'belief', specificity: 'precise', base_strength: 0.5, scoring_method: 'unscored' }) as unknown as ArgumentNetworkNode;

// The toll case, from the replies recorded in the t/3397 probe (gemini-3.5-flash-lite, 2026-12-25).
const FOUND = 'While the $15 figure was the original proposal, the implemented toll for passenger vehicles is **$9 daily** during peak hours.';
const VERDICT = JSON.stringify({ verdict: 'disputed', evidence: 'The implemented peak toll is $9 daily, not $15.', confidence: 'high' });
const SOURCES = { searchQueries: ['NYC congestion pricing 15 dollars downtown Manhattan'], citations: [{ uri: 'https://mta.info', title: 'mta.info' }] };

async function check(search: { searchQueries?: string[]; citations?: { uri: string; title: string }[] } | Error, factCheckModel?: (debateModel: string) => string) {
  const node = claim();
  const transcript: { content: string; metadata?: Record<string, unknown> }[] = [];
  const generateText = vi.fn(async () => VERDICT);
  const generateTextWithSearch = vi.fn(async (_prompt: string, model: string) => { if (search instanceof Error) throw search; if (model === 'spent') throw new Error('quota'); return { text: FOUND, ...search }; });
  const ctx = {
    adapter: { generateText, generateTextWithSearch, factCheckModel },
    config: { model: 'm' }, camps: {}, session: { id: 'd1', transcript }, warn: () => {},
  } as unknown as ClaimExtractionContext;
  await verifyPreciseClaims(ctx, [node]);
  return { node, entry: transcript[0], generateText, generateTextWithSearch };
}

const UNTOUCHED = { base_strength: 0.5, scoring_method: 'unscored' };

describe('verifyPreciseClaims: search, then verdict (t/3397)', () => {
  it('asks for sources in plain words, then for a verdict on what came back', async () => {
    const { node, entry, generateText, generateTextWithSearch } = await check(SOURCES);
    expect(generateTextWithSearch).toHaveBeenCalledWith(factCheckSearchPrompt('Drivers pay up to fifteen dollars daily.'), 'm', 'Drivers pay up to fifteen dollars daily.');
    expect(generateText).toHaveBeenCalledWith(factCheckVerdictPrompt('Drivers pay up to fifteen dollars daily.', FOUND), 'm');
    expect(node).toMatchObject({ verification_status: 'disputed', scoring_method: 'fact_check', base_strength: 0.15 });
    expect(entry.metadata).toMatchObject({ verdict: 'disputed', web_search_used: true, web_search_query_count: 1, web_search_evidence: 'The implemented peak toll is $9 daily, not $15.' });
  });

  it('with no search: unverifiable, strength unchanged, the reply kept as the model\'s, no verdict call', async () => {
    const { node, entry, generateText } = await check({});
    expect(node).toMatchObject({ ...UNTOUCHED, verification_status: 'unverifiable', verification_evidence: NOT_SEARCHED });
    expect(entry.content).toBe(`Claim AN-1 — unverifiable: ${NOT_SEARCHED}`);
    expect(entry.metadata).toMatchObject({ source: 'auto', verdict: 'unverifiable', web_search_used: false, web_search_query_count: 0, model_answer: FOUND });
    expect(entry.metadata).not.toHaveProperty('web_search_evidence');
    expect(entry.metadata).not.toHaveProperty('evidence');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('a search that ran but returned no sources counts as searched', async () => {
    const { node, entry } = await check({ searchQueries: ['toll'] });
    expect(node.verification_status).toBe('disputed');
    expect(entry.metadata).toMatchObject({ web_search_used: true, web_search_query_count: 1 });
  });

  it('searches and judges with the adapter\'s fact-check model, not the debate\'s (t/3610)', async () => {
    const { node, generateText, generateTextWithSearch } = await check(SOURCES, () => 'searcher');
    expect(generateTextWithSearch).toHaveBeenCalledWith(expect.any(String), 'searcher', expect.any(String));
    expect(generateText).toHaveBeenCalledWith(expect.any(String), 'searcher');
    expect(node.verification_status).toBe('disputed');
  });

  it('tries the debate\'s model when the fact-check model\'s search fails (t/3621)', async () => {
    const { node, entry, generateText, generateTextWithSearch } = await check(SOURCES, () => 'spent');
    expect(generateTextWithSearch.mock.calls.map(c => c[1])).toEqual(['spent', 'm']);
    expect(generateText).toHaveBeenCalledWith(expect.any(String), 'm');
    expect([node.verification_status, entry.metadata?.web_search_used]).toEqual(['disputed', true]);
  });

  it('a failed search leaves the claim pending and its strength unchanged', async () => {
    const { node, entry, generateText } = await check(new Error('search down'));
    expect(node).toMatchObject({ ...UNTOUCHED, verification_status: 'pending' });
    expect(entry.metadata).toMatchObject({ verdict: 'pending' });
    expect(generateText).not.toHaveBeenCalled();
  });
});
