// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3513: what an Ollama model's server has loaded, against a stand-in server.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'http';
import os from 'os';
import fs from 'fs';
import path from 'path';
import type { AddressInfo } from 'net';

const h = vi.hoisted(() => ({
  handlers: {} as Record<string, (...args: unknown[]) => unknown>,
  models: [] as { id: string; backend: string; apiModelId: string }[],
  server: '',
}));
vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  ipcMain: { handle: vi.fn((channel: string, cb: (...args: unknown[]) => unknown) => { h.handlers[channel] = cb; }) },
}));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(),
  // Only the stand-in (and the closed port below) is ever reached: a developer's own Ollama must never answer a test.
  electronFetch: (url: string, init?: RequestInit) =>
    (url.startsWith(h.server) || url.startsWith('http://127.0.0.1:1/') ? fetch(url, init) : Promise.reject(new Error(`not the stand-in: ${url}`))),
  resolveRegistry: () => ({ models: h.models }),
}));

import { app } from 'electron';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { registerOllamaHandlers } from '../ipc/ollamaHandlers.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ollama-loaded-'));
const tfs = guardedFs(tmpRoot);
let server: http.Server;
let answer: { status: number; body: string };
const asked: string[] = [];
const ask = (modelId: unknown) => h.handlers['get-ollama-loaded-models']({}, modelId);
const savedUrl = (url: string) => tfs.writeFileSync(path.join(tmpRoot, 'preferences.json'), JSON.stringify({ viewMode: 'simple', ollamaBaseUrl: url }));

beforeAll(async () => {
  registerOllamaHandlers();
  server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.statusCode = answer.status;
    res.end(answer.body);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  h.server = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  await new Promise(r => server.close(r));
  tfs.rmSync(tmpRoot, { recursive: true, force: true });
});
beforeEach(() => {
  vi.mocked(app.getPath).mockReturnValue(tmpRoot);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  asked.length = 0;
  answer = { status: 200, body: JSON.stringify({ models: [{ name: 'qwen4:35b-a3b' }, { name: 'nomic-embed' }] }) };
  h.models = [
    { id: 'mistral-5-nano', backend: 'ollama', apiModelId: 'mistral-nano' },
    { id: 'hosted', backend: 'ollama', apiModelId: 'localhost:5000/team/model' },
    { id: 'gemini-x', backend: 'gemini', apiModelId: 'gemini-x' },
  ];
  savedUrl(h.server);
});

describe('get-ollama-loaded-models (t/3513)', () => {
  it('gives the server\'s name for the model and every loaded name, each with a tag, by one read', async () => {
    expect(await ask('mistral-5-nano')).toEqual({ target: 'mistral-nano:latest', loaded: ['qwen4:35b-a3b', 'nomic-embed:latest'] });
    expect(asked).toEqual(['GET /api/ps']);
    expect(await ask('hosted')).toMatchObject({ target: 'localhost:5000/team/model:latest' });
  });

  it('says nothing is loaded with an empty list', async () => {
    answer.body = JSON.stringify({ models: [] });
    expect(await ask('mistral-5-nano')).toEqual({ target: 'mistral-nano:latest', loaded: [] });
  });

  it('is null for another backend or no model, without asking any server', async () => {
    for (const id of ['gemini-x', 'no-such-model', '', 7]) expect(await ask(id)).toBeNull();
    expect(asked).toEqual([]);
  });

  it.each([[500, '{}'], [200, 'not json'], [200, '{}']])('is null when the server answers %s %s', async (status, body) => {
    answer = { status, body };
    expect(await ask('mistral-5-nano')).toBeNull();
  });

  it('is null when the server cannot be reached', async () => {
    savedUrl('http://127.0.0.1:1');
    expect(await ask('mistral-5-nano')).toBeNull();
  });
});
