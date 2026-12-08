// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1517: the live-list store: loading, loaded, empty, error, the session cache, and stale answers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import type { OllamaListResult } from '../types/ollama';
import { useOllamaModels } from './ollamaModels';

const BASE = 'http://192.168.1.20:11434';
const model = (n: string) => ({ id: `ollama:aaaaaaaa:${n}`, apiModelId: n, label: n });
let list: ReturnType<typeof vi.fn>;
let getUrl: ReturnType<typeof vi.fn>;

beforeEach(() => {
  useOllamaModels.setState({ status: 'idle', baseUrl: '', models: [], error: null, notOllama: false });
  list = vi.fn();
  getUrl = vi.fn().mockResolvedValue(BASE);
  vi.stubGlobal('window', { electronAPI: { listOllamaModels: list, getOllamaBaseUrl: getUrl } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('useOllamaModels', () => {
  it('goes loading, then loaded with the models', async () => {
    let resolve!: (r: OllamaListResult) => void;
    list.mockReturnValue(new Promise<OllamaListResult>((r) => { resolve = r; }));
    const p = useOllamaModels.getState().refresh();
    expect(useOllamaModels.getState().status).toBe('loading');
    resolve({ baseUrl: BASE, models: [model('qwen3:8b')] });
    await p;
    expect(useOllamaModels.getState()).toMatchObject({ status: 'loaded', baseUrl: BASE, error: null, models: [model('qwen3:8b')] });
  });

  it('the Loading state already names the server, before the list has answered', async () => {
    let resolve!: (r: OllamaListResult) => void;
    list.mockReturnValue(new Promise<OllamaListResult>((r) => { resolve = r; }));
    const p = useOllamaModels.getState().refresh();
    await Promise.resolve(); await Promise.resolve();
    expect(useOllamaModels.getState()).toMatchObject({ status: 'loading', baseUrl: BASE });
    resolve({ baseUrl: BASE, models: [] });
    await p;
  });

  it('an empty list is the empty state, not loaded', async () => {
    list.mockResolvedValue({ baseUrl: BASE, models: [] });
    await useOllamaModels.getState().refresh();
    expect(useOllamaModels.getState()).toMatchObject({ status: 'empty', models: [] });
  });

  it('a server error is the error state, with the message and no models', async () => {
    list.mockResolvedValue({ baseUrl: BASE, models: [], error: `Can't reach Ollama at ${BASE}: connection refused` });
    await useOllamaModels.getState().refresh();
    expect(useOllamaModels.getState()).toMatchObject({ status: 'error', models: [], error: `Can't reach Ollama at ${BASE}: connection refused` });
  });

  it('a server that is not Ollama sets the notOllama flag, and the next listing clears it', async () => {
    list.mockResolvedValueOnce({ baseUrl: BASE, models: [], error: 'x', notOllama: true }).mockResolvedValueOnce({ baseUrl: BASE, models: [model('a')] });
    await useOllamaModels.getState().refresh();
    expect(useOllamaModels.getState()).toMatchObject({ status: 'error', notOllama: true });
    await useOllamaModels.getState().refresh();
    expect(useOllamaModels.getState()).toMatchObject({ status: 'loaded', notOllama: false });
  });

  it('an IPC rejection is the error state too', async () => {
    list.mockRejectedValue(new Error('ipc closed'));
    await useOllamaModels.getState().refresh();
    expect(useOllamaModels.getState()).toMatchObject({ status: 'error', error: 'ipc closed' });
  });

  it('ensureLoaded lists once per session; refresh lists again', async () => {
    list.mockResolvedValue({ baseUrl: BASE, models: [model('a')] });
    await useOllamaModels.getState().ensureLoaded();
    await useOllamaModels.getState().ensureLoaded();
    expect(list).toHaveBeenCalledTimes(1);
    await useOllamaModels.getState().refresh();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('ensureLoaded retries after an error only through refresh (the error is not idle)', async () => {
    list.mockResolvedValueOnce({ baseUrl: BASE, models: [], error: 'down' }).mockResolvedValueOnce({ baseUrl: BASE, models: [model('a')] });
    await useOllamaModels.getState().ensureLoaded();
    await useOllamaModels.getState().ensureLoaded();
    expect(list).toHaveBeenCalledTimes(1);
    await useOllamaModels.getState().refresh();
    expect(useOllamaModels.getState().status).toBe('loaded');
  });

  it('a slow older answer never overwrites a newer one', async () => {
    let resolveOld!: (r: OllamaListResult) => void;
    list.mockReturnValueOnce(new Promise<OllamaListResult>((r) => { resolveOld = r; }))
      .mockResolvedValueOnce({ baseUrl: BASE, models: [model('new')] });
    const first = useOllamaModels.getState().refresh();
    await useOllamaModels.getState().refresh();
    resolveOld({ baseUrl: BASE, models: [model('old')] });
    await first;
    expect(useOllamaModels.getState().models).toEqual([model('new')]);
  });
});
