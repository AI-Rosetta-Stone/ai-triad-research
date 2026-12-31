// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3873: whether an Ollama model runs in Ollama's cloud survives the renderer's own registration.

import { describe, it, expect, vi } from 'vitest';

const register = vi.hoisted(() => vi.fn());
vi.mock('@lib/ai-client/registry', async importOriginal => ({ ...await importOriginal<typeof import('@lib/ai-client/registry')>(), registerDynamicModels: register }));
vi.mock('@bridge', () => ({
  api: {
    getPreferences: vi.fn().mockResolvedValue({}),
    listOllamaModels: vi.fn().mockResolvedValue({ models: [{ apiModelId: 'far:cloud', remote: true }, { apiModelId: 'near:8b', remote: false }, { apiModelId: 'unknown:1b', remote: null }] }),
  },
}));

const { registerSavedOllamaModels, clearOllamaModelsCache } = await import('./useAvailableModels');

describe('the Ollama cloud flag (t/3873)', () => {
  it('is registered as the server reported it', async () => {
    vi.stubEnv('VITE_TARGET', 'electron');
    clearOllamaModelsCache();
    await registerSavedOllamaModels();
    expect(register.mock.calls[0][1].map((m: { remote: unknown }) => m.remote)).toEqual([true, false, null]);
    vi.unstubAllEnvs();
  });
});
