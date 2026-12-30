// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3817: `localOnly` survives the trip from the window to the embedding handlers' arguments. */

import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ api: {} as Record<string, (...a: unknown[]) => unknown>, invoke: vi.fn() }));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (_name: string, api: typeof h.api) => { h.api = api; } },
  ipcRenderer: { invoke: h.invoke, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}));

import '../preload.cjs';

describe('preload embedding calls (t/3817)', () => {
  it('pass the options through', () => {
    h.api.computeEmbeddings(['a'], undefined, { localOnly: true });
    h.api.computeQueryEmbedding('b', { localOnly: true });
    expect(h.invoke).toHaveBeenCalledWith('compute-embeddings', ['a'], undefined, { localOnly: true });
    expect(h.invoke).toHaveBeenCalledWith('compute-query-embedding', 'b', { localOnly: true });
  });
});
