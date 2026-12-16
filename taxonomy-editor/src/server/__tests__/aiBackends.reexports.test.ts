// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2239 (Second Opinion condition, p/383#12): the embeddings section moved to aiBackends.embeddings.ts, and aiBackends.js
// re-exports every name of it. tsc catches a dropped re-export only where something imports that name; a vi.mock factory of
// aiBackends.js would not notice. So the full list is pinned here: each name exists on aiBackends.js and is the very same binding.

import { describe, expect, it } from 'vitest';
import * as backends from '../ai/aiBackends.js';
import * as embeddings from '../ai/aiBackends.embeddings.js';

const MOVED = [
  'prewarmEmbeddingsCache', 'getEmbeddingsCacheStatus', 'EMBEDDINGS_RESOLUTION_CANARY', 'getEmbeddingsResolution',
  '_resetEmbeddingsCacheForTest', '_setPythonAvailableForTest', '_resetPythonAvailableForTest', 'EMBEDDINGS_REQUEST_TIMEOUT_MS',
  'EMBEDDING_COMPUTE_CHUNK', 'resolveEmbeddingsChunked', 'logWorkerPoolShedIfApplicable', 'computeEmbeddings',
  'computeQueryEmbedding', 'updateNodeEmbeddings',
] as const;

describe('aiBackends.js re-exports the embeddings section (t/2239)', () => {
  it.each(MOVED)('%s is exported from aiBackends.js as the same binding', (name) => {
    expect(backends[name]).toBeDefined();
    expect(backends[name]).toBe(embeddings[name]);
  });

  it('every export of aiBackends.embeddings.ts except PYTHON (internal, for NLI) is re-exported, and no more', () => {
    expect(Object.keys(embeddings).filter((k) => k !== 'PYTHON').sort()).toEqual([...MOVED].sort());
  });
});
