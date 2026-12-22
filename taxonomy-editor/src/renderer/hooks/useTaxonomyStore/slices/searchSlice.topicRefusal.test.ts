// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2587: under a topic whose embeddings route is refused (403 topic_route_unavailable, default-only until t/2735), Search and Similar say so as a stated limit:
// no error-level record, no key-tier advice, and the loading state ends. A different failure keeps the old path (error record and the mapped message).

import { describe, it, expect, vi } from 'vitest';
import { ActionableError } from '@lib/debate/errors';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
const computeEmbeddings = vi.fn();
vi.mock('@bridge', () => ({ api: { get computeEmbeddings() { return computeEmbeddings; }, computeQueryEmbedding: vi.fn() } }));

const { createSearchSlice, SEARCH_BY_MEANING_UNAVAILABLE } = await import('./searchSlice');

const refusal = () => new ActionableError({ goal: 'g', problem: 'This topic does not offer that part of the site.', location: 'l', nextSteps: [], httpStatus: 403, code: 'topic_route_unavailable' });

function makeSlice() {
  const merged: Record<string, unknown> = {};
  const state = { embeddingCache: new Map(), embeddingDirty: true, aiBackend: 'gemini', geminiModel: 'm', buildEmbeddingTexts: () => ({ ids: ['a'], texts: ['t'] }) };
  const set = (partial: unknown) => { Object.assign(merged, partial as Record<string, unknown>); };
  const get = () => state as never;
  const slice = createSearchSlice(set as never, get, {} as never);
  return { slice, merged };
}

describe('searchSlice: a refused embeddings route (t/2587)', () => {
  it('Search by meaning ends loading with the stated limit and a WARN, not an error', async () => {
    record.mockClear(); computeEmbeddings.mockRejectedValueOnce(refusal());
    const { slice, merged } = makeSlice();
    await slice.runSemanticSearch('fruit', new Set(), new Set());
    expect(merged.embeddingError).toBe(SEARCH_BY_MEANING_UNAVAILABLE);
    expect(merged.embeddingLoading).toBe(false);
    expect(record.mock.calls.map(c => c[0].level)).toEqual(['warn']);
  });

  it('Similar ends loading with the stated limit and a WARN, not an error', async () => {
    record.mockClear(); computeEmbeddings.mockRejectedValueOnce(refusal());
    const { slice, merged } = makeSlice();
    await slice.runSimilarSearch('n1', 'label', 'description');
    expect(merged.similarError).toBe(SEARCH_BY_MEANING_UNAVAILABLE);
    expect(merged.similarLoading).toBe(false);
    expect(record.mock.calls.map(c => c[0].level)).toEqual(['warn']);
  });

  it('any other failure still records an error and keeps the mapped message', async () => {
    record.mockClear(); computeEmbeddings.mockRejectedValueOnce(new Error('boom'));
    const { slice, merged } = makeSlice();
    await slice.runSemanticSearch('fruit', new Set(), new Set());
    expect(String(merged.embeddingError)).toContain('Semantic search failed');
    expect(record.mock.calls.map(c => c[0].level)).toContain('error');
  });
});
