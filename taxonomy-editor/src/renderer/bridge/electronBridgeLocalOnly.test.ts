// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3817: `localOnly` must reach the main process on every path, or a draft's text can be embedded through Gemini.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { local } = vi.hoisted(() => ({ local: { ready: false, fails: false } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));
vi.mock('../utils/localEmbedding', async orig => ({
  ...await orig<object>(),
  isLocalEmbeddingReady: () => local.ready,
  localComputeEmbeddings: async () => { throw new Error('in-window model failed'); },
  localComputeEmbedding: async () => { throw new Error('in-window model failed'); },
}));

import { api } from './electron-bridge';

const computeEmbeddings = vi.fn().mockResolvedValue({ vectors: [] });
const computeQueryEmbedding = vi.fn().mockResolvedValue({ vector: [] });
const options = { localOnly: true };

beforeEach(() => {
  computeEmbeddings.mockClear();
  computeQueryEmbedding.mockClear();
  (window as unknown as { electronAPI: object }).electronAPI = { computeEmbeddings, computeQueryEmbedding };
});

describe.each([['the in-window model is not ready', false], ['the in-window model failed', true]])('the desktop bridge when %s (t/3817)', (_case, ready) => {
  beforeEach(() => { local.ready = ready; });

  it('passes localOnly on for a batch', async () => {
    await api.computeEmbeddings(['draft'], undefined, options);
    expect(computeEmbeddings).toHaveBeenCalledWith(['draft'], undefined, options);
  });

  it('passes localOnly on for a query', async () => {
    await api.computeQueryEmbedding('draft', options);
    expect(computeQueryEmbedding).toHaveBeenCalledWith('draft', options);
  });
});
