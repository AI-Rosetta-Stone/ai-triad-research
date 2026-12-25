// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3397: a fact check that ran no web search neither supports nor disputes its claim.

import { describe, it, expect, vi } from 'vitest';
import { verifyPreciseClaims, NOT_SEARCHED } from './gapAndDrift.js';
import type { ClaimExtractionContext } from './context.js';
import type { ArgumentNetworkNode } from '../types.js';

vi.mock('./helpers.js', async (actual) => ({ ...await actual<typeof import('./helpers.js')>(), runEvidenceQbaf: vi.fn(async () => false) }));

const claim = () => ({ id: 'AN-1', text: 'The toll is $15.', speaker: 'safetyist', bdi_category: 'belief', specificity: 'precise', base_strength: 0.5, scoring_method: 'unscored' }) as unknown as ArgumentNetworkNode;

async function check(search: { searchQueries?: string[]; citations?: { uri: string; title: string }[] }) {
  const node = claim();
  const transcript: { content: string; metadata?: Record<string, unknown> }[] = [];
  const text = JSON.stringify({ verdict: 'verified', evidence: 'The toll is up to $15.', confidence: 'high' });
  const ctx = {
    adapter: { generateTextWithSearch: async () => ({ text, ...search }) },
    config: { model: 'm' }, camps: {}, session: { id: 'd1', transcript }, warn: () => {},
  } as unknown as ClaimExtractionContext;
  await verifyPreciseClaims(ctx, [node]);
  return { node, entry: transcript[0] };
}

describe('verifyPreciseClaims with no web search (t/3397)', () => {
  it('records unverifiable, leaves the strength alone and keeps the answer as the model\'s', async () => {
    const { node, entry } = await check({});
    expect(node).toMatchObject({ verification_status: 'unverifiable', verification_evidence: NOT_SEARCHED, base_strength: 0.5, scoring_method: 'unscored' });
    expect(entry.content).toBe(`Claim AN-1 — unverifiable: ${NOT_SEARCHED}`);
    expect(entry.metadata).toMatchObject({ source: 'auto', verdict: 'unverifiable', web_search_used: false, model_answer: 'The toll is up to $15.', model_verdict: 'verified' });
    expect(entry.metadata).not.toHaveProperty('web_search_evidence');
    expect(entry.metadata).not.toHaveProperty('evidence');
  });

  it('keeps the verdict and scores the claim when a search ran', async () => {
    const { node, entry } = await check({ citations: [{ uri: 'https://example.org', title: 'Toll' }] });
    expect(node).toMatchObject({ verification_status: 'supported', scoring_method: 'fact_check' });
    expect(node.base_strength).not.toBe(0.5);
    expect(entry.metadata).toMatchObject({ verdict: 'supported', web_search_used: true, web_search_evidence: 'The toll is up to $15.' });
  });
});
