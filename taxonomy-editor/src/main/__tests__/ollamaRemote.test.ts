// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1513 (t/1511 B), main side of remote Ollama:
 *  - the ollamaBaseUrl preference round trip (set-preferences, then get-preferences and readOllamaBaseUrl);
 *  - list-ollama-models against a mock Ollama server (a real local HTTP server), registering the overlay in main;
 *  - an unreachable host is an `error` result, not a rejection;
 *  - resolveOllamaTarget gives generation the configured URL (and the overlay's wire name and its own server).
 */

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'http';
import os from 'os';
import fs from 'fs';
import path from 'path';
import type { AddressInfo } from 'net';

type HandlerFn = (...args: unknown[]) => unknown;
const handlers = vi.hoisted(() => ({} as Record<string, HandlerFn>));

vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  ipcMain: { handle: vi.fn((channel: string, cb: HandlerFn) => { handlers[channel] = cb; }) },
}));
// The real electronFetch needs Electron's net module; a plain fetch behaves the same against a local server.
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), electronFetch: (url: string, init?: RequestInit) => fetch(url, init) }));

import { app } from 'electron';
import { registerPrefsHandlers } from '../ipc/prefsHandlers.js';
import { registerOllamaHandlers } from '../ipc/ollamaHandlers.js';
import { readOllamaBaseUrl, resolveOllamaTarget } from '../ollamaSettings.js';
import { clearDynamicModels, getDynamicModels } from '../../../../lib/ai-client/index.js';
import { OLLAMA_DEFAULT_BASE_URL } from '../../../../lib/ai-client/ollamaUrl.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ollama-remote-'));
const ev = {} as Electron.IpcMainInvokeEvent;
let server: http.Server;
let serverUrl: string;

beforeAll(async () => {
  vi.mocked(app.getPath).mockReturnValue(tmpRoot);
  registerPrefsHandlers();
  registerOllamaHandlers();
  server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/tags') {
      res.end(JSON.stringify({ models: [
        { name: 'llama3:8b', size: 1, details: { family: 'llama', parameter_size: '8B', quantization_level: 'Q4_0' } },
        { name: 'qwen2.5:7b', size: 2, details: {} },
      ] }));
    } else if (req.url === '/api/show') {
      res.end(JSON.stringify({ model_info: {} }));
    } else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise(r => server.close(r));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
beforeEach(() => {
  clearDynamicModels();
  fs.rmSync(path.join(tmpRoot, 'preferences.json'), { force: true });
});

describe('ollamaBaseUrl preference (t/1513)', () => {
  it('round-trips through set-preferences and get-preferences, and readOllamaBaseUrl sees it', async () => {
    await handlers['set-preferences'](ev, { viewMode: 'simple', ollamaBaseUrl: 'http://gpu-box:11434/' });
    const prefs = await handlers['get-preferences'](ev) as { ollamaBaseUrl?: string };
    expect(prefs.ollamaBaseUrl).toBe('http://gpu-box:11434'); // the schema normalizes (no trailing slash)
    expect(await readOllamaBaseUrl()).toBe('http://gpu-box:11434');
  });

  it('is the local default when no preferences file exists', async () => {
    expect(await readOllamaBaseUrl()).toBe(OLLAMA_DEFAULT_BASE_URL);
  });
});

describe('list-ollama-models (t/1513)', () => {
  it('lists the mock server, registers the overlay in main, and returns the entries', async () => {
    const res = await handlers['list-ollama-models'](ev, serverUrl) as { models: { id: string; apiModelId: string; baseUrl: string; label: string }[]; error?: string };
    expect(res.error).toBeUndefined();
    expect(res.models.map(m => m.apiModelId)).toEqual(['llama3:8b', 'qwen2.5:7b']);
    expect(res.models[0].label).toBe('llama3:8b (8B) Q4_0');
    expect(res.models.every(m => m.baseUrl === serverUrl && m.id.startsWith('ollama:'))).toBe(true);
    expect(getDynamicModels('ollama').map(m => m.id)).toEqual(res.models.map(m => m.id));
  });

  it('uses the saved preference when no URL is passed', async () => {
    await handlers['set-preferences'](ev, { viewMode: 'simple', ollamaBaseUrl: serverUrl });
    const res = await handlers['list-ollama-models'](ev) as { models: unknown[]; error?: string };
    expect(res.models).toHaveLength(2);
  });

  it('an unreachable host is an error result with no models, not a rejection', async () => {
    const res = await handlers['list-ollama-models'](ev, 'http://127.0.0.1:1') as { models: unknown[]; error?: string };
    expect(res.models).toEqual([]);
    expect(res.error).toContain('127.0.0.1:1');
  });
});

describe('resolveOllamaTarget: what generation uses (t/1513)', () => {
  it('a registry model on the ollama backend gets the saved URL', async () => {
    await handlers['set-preferences'](ev, { viewMode: 'simple', ollamaBaseUrl: 'http://gpu-box:11434' });
    expect(await resolveOllamaTarget('ollama-llama3', 'ollama', 'llama3:latest')).toEqual({ resolvedModel: 'llama3:latest', baseUrl: 'http://gpu-box:11434' });
  });

  it('an overlay id resolves to the Ollama wire name and its own server, not the preference', async () => {
    await handlers['set-preferences'](ev, { viewMode: 'simple', ollamaBaseUrl: 'http://elsewhere:11434' });
    const { models } = await handlers['list-ollama-models'](ev, serverUrl) as { models: { id: string }[] };
    expect(await resolveOllamaTarget(models[0].id, 'ollama', undefined)).toEqual({ resolvedModel: 'llama3:8b', baseUrl: serverUrl });
  });

  it('with no saved URL a registry ollama model gets no base URL (the provider then falls back with a WARN)', async () => {
    expect(await resolveOllamaTarget('ollama-llama3', 'ollama', 'llama3:latest')).toEqual({ resolvedModel: 'llama3:latest', baseUrl: undefined });
  });

  it('another backend gets no base URL and keeps the registry wire name', async () => {
    expect(await resolveOllamaTarget('gemini-x', 'gemini', 'gemini-x-api')).toEqual({ resolvedModel: 'gemini-x-api' });
  });
});
