// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (Design t/1518 §2): a saved Ollama model that is not on the server blocks Start in the owning dialog.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { listMock, prefsMock } = vi.hoisted(() => ({ listMock: vi.fn(), prefsMock: vi.fn() }));
vi.mock('@bridge', () => ({ api: { listOllamaModels: listMock, getPreferences: prefsMock } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('./useTaxonomyStore/slices/settingsSlice', () => ({ MODELS_BY_BACKEND: {} }));

const { useSelectedModelMissing, clearOllamaModelsCache } = await import('./useAvailableModels');

const entry = (name: string) => ({ id: `ollama:abc123:${name}`, apiModelId: name, backend: 'ollama' as const, baseUrl: 'http://192.168.1.20:11434', label: name, supportsTools: false as const, contextWindow: 8192 });

beforeEach(() => {
  clearOllamaModelsCache();
  listMock.mockReset();
  prefsMock.mockReset().mockResolvedValue({ ollamaBaseUrl: 'http://192.168.1.20:11434' });
});

describe('useSelectedModelMissing', () => {
  it('is missing when the list is answered and does not contain the model, with Design\'s line', async () => {
    listMock.mockResolvedValue({ models: [entry('llama3.1:70b')] });
    const { result } = renderHook(() => useSelectedModelMissing('ollama:abc123:gone'));
    await waitFor(() => expect(result.current.missing).toBe(true));
    expect(result.current.line).toBe("That model isn't on 192.168.1.20:11434. Pick another.");
  });

  it('is not missing when the model is on the server', async () => {
    listMock.mockResolvedValue({ models: [entry('llama3.1:70b')] });
    const { result } = renderHook(() => useSelectedModelMissing('ollama:abc123:llama3.1:70b'));
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.missing).toBe(false);
  });

  it('is missing when the server answers with no models at all', async () => {
    listMock.mockResolvedValue({ models: [] });
    const { result } = renderHook(() => useSelectedModelMissing('ollama:abc123:x'));
    await waitFor(() => expect(result.current.missing).toBe(true));
  });

  it('claims nothing while loading or when the server is unreachable (the run reports that itself)', async () => {
    listMock.mockResolvedValue({ models: [], error: "Can't reach Ollama at http://192.168.1.20:11434: connection refused" });
    const { result } = renderHook(() => useSelectedModelMissing('ollama:abc123:x'));
    expect(result.current.missing).toBe(false); // loading
    await waitFor(() => expect(listMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.missing).toBe(false); // error
  });

  it('never applies to another family and never lists for one', async () => {
    const { result } = renderHook(() => useSelectedModelMissing('claude-sonnet-5'));
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.missing).toBe(false);
    expect(listMock).not.toHaveBeenCalled();
  });
});
