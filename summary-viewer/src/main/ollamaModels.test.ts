// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1517: the live Ollama list as the renderer receives it, and the real path behind it: a fake Ollama server answers
// lib's listOllamaModels, discoverOllamaModels registers the overlay in THIS process, and resolveModel (what
// callByUsage uses) then turns the overlay id the renderer picked into the wire name and the server's URL.
import { afterEach, describe, expect, it } from 'vitest';
import { ActionableError } from '../../../lib/debate/errors';
import { discoverOllamaModels } from '../../../lib/electron-shared/modelDiscovery.js';
import { clearDynamicModels, resolveModel, type ModelRegistry } from '../../../lib/ai-client/registry';
import type { FetchFn } from '../../../lib/ai-client/types';
import { hostPort, listOllamaForUi, originOf, redactUserinfo } from './ollamaModels';

const REMOTE = 'http://192.168.1.20:11434';
const registry = { models: [] } as unknown as ModelRegistry;
afterEach(() => clearDynamicModels());

function fakeOllama(tags: unknown, urls: string[] = []): FetchFn {
  return async (url) => {
    urls.push(String(url));
    if (String(url).endsWith('/api/tags')) return { ok: true, status: 200, json: async () => tags } as unknown as Response;
    return { ok: false, status: 404, json: async () => ({}) } as unknown as Response; // /api/show: no context length
  };
}

describe('listOllamaForUi: the real path, with a fake server', () => {
  it('lists the server, registers the overlay, and the picked id resolves to the wire name and the server URL', async () => {
    const urls: string[] = [];
    const tags = { models: [
      { name: 'llama3.1:70b', size: 1, details: { family: 'llama', parameter_size: '70B', quantization_level: 'Q4_K_M' } },
      { name: 'qwen3:8b', size: 1, details: { parameter_size: '8B' } },
    ] };
    const result = await listOllamaForUi(`${REMOTE}/`, (b) => discoverOllamaModels(b, fakeOllama(tags, urls)));
    expect(result.error).toBeUndefined();
    expect(result.baseUrl).toBe(REMOTE);
    expect(result.models.map((m) => m.apiModelId)).toEqual(['llama3.1:70b', 'qwen3:8b']);
    expect(result.models[0].label).toBe('llama3.1:70b (70B) Q4_K_M');
    expect(urls[0]).toBe(`${REMOTE}/api/tags`);

    const picked = result.models[1];
    expect(picked.id).toMatch(/^ollama:[0-9a-f]{8}:qwen3:8b$/);
    expect(resolveModel(registry, picked.id)).toEqual({ apiModelId: 'qwen3:8b', backend: 'ollama', baseUrl: REMOTE });
  });

  it('an id that was never listed in this process fails closed (the restart case)', () => {
    expect(() => resolveModel(registry, 'ollama:bd38822b:qwen3:8b')).toThrow(ActionableError);
  });

  it('an unreachable server comes back as an error with no models, not a throw', async () => {
    const down: FetchFn = async () => { throw new Error('connection refused'); };
    const result = await listOllamaForUi(REMOTE, (b) => discoverOllamaModels(b, down));
    expect(result.models).toEqual([]);
    // The one problem sentence, not lib's whole Goal/Error/Location/Resolve block (found by the real-app capture, t/1542).
    expect(result.error).toBe(`Can't reach Ollama at ${REMOTE}: connection refused`);
    expect(result.error).not.toMatch(/Goal:|Location:|Resolve:|\n/);
    expect(result.notOllama).toBeUndefined();
  });

  it('a reply that is not an Ollama model list is flagged notOllama', async () => {
    const html: FetchFn = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response;
    const result = await listOllamaForUi(REMOTE, (b) => discoverOllamaModels(b, html));
    expect(result).toMatchObject({ models: [], notOllama: true });
    expect(result.error).toBe("http://192.168.1.20:11434 answered, but it doesn't look like Ollama (no model list).");
  });

  it('JSON with no models array (another server answering {}) is flagged notOllama, not "connected, no models" (t/1512, lib b6f5d89ac)', async () => {
    const other: FetchFn = async () => ({ ok: true, status: 200, json: async () => ({ hello: 'world' }) }) as unknown as Response;
    const result = await listOllamaForUi(REMOTE, (b) => discoverOllamaModels(b, other));
    expect(result).toMatchObject({ models: [], notOllama: true });
    expect(result.error).toBe("http://192.168.1.20:11434 answered, but it doesn't look like Ollama (no model list).");
  });

  it('an HTTP error status comes back as the lib message', async () => {
    const notFound: FetchFn = async () => ({ ok: false, status: 404, json: async () => ({}) }) as unknown as Response;
    const result = await listOllamaForUi(REMOTE, (b) => discoverOllamaModels(b, notFound));
    expect(result.error).toContain('HTTP 404');
  });

  it('a server with no models is a success with an empty list (the renderer shows the empty state)', async () => {
    const result = await listOllamaForUi(REMOTE, (b) => discoverOllamaModels(b, fakeOllama({ models: [] })));
    expect(result).toEqual({ baseUrl: REMOTE, models: [] });
  });

  it('an unusable URL comes back as an error and the server is never called', async () => {
    let called = false;
    const result = await listOllamaForUi('ftp://nope', async () => { called = true; return []; });
    expect(called).toBe(false);
    expect(result.models).toEqual([]);
    expect(result.error).toBeTruthy();
  });
});

describe('redaction', () => {
  it('drops credentials from any URL in a message', () => {
    expect(redactUserinfo('Can\'t reach Ollama at http://user:pw@10.0.0.5:11434: refused')).toBe("Can't reach Ollama at http://10.0.0.5:11434: refused");
    expect(redactUserinfo('no url here')).toBe('no url here');
  });
  it('a URL that does not parse never echoes its credentials from hostPort or originOf, even a password with a slash (t/1612)', () => {
    for (const url of ['http://user:pa/ss@host.example:99999999/x', 'http://user:secret@host.example:99999999']) {
      expect(hostPort(url)).toBe('host.example:99999999');
      expect(originOf(url)).toBe('host.example:99999999');
    }
    expect(originOf('http://user:pw@10.0.0.5:11434/x')).toBe('http://10.0.0.5:11434');
  });
  it('the unparsed fallback keeps only host:port: last @, query, fragment, other schemes (t/1612)', () => {
    const cases: Array<[string, string]> = [
      ['http://user:p@ss@host.example:99999999/x', 'host.example:99999999'],            // a password containing @
      ['http://user:pw@host.example:99999999?token=abc', 'host.example:99999999'],       // query dropped
      ['http://user:pw@host.example:99999999#frag', 'host.example:99999999'],            // fragment dropped
      ['http://user:pw@host.example:99999999/a/b?x=1#y', 'host.example:99999999'],       // path, query and fragment
      ['ftp://user:pw@host.example:99999999/f', 'host.example:99999999'],                // another special scheme
      ['custom+scheme://user:pw@host.example:99999999', 'host.example:99999999'],        // a non-http scheme
      ['ftp://host.example:99999999/x', 'host.example:99999999'],                        // a non-http scheme, no credentials (the scheme strip is not limited to http)
      ['http://host.example:99999999', 'host.example:99999999'],                         // http, no credentials
      ['http://user:pw#x?y@host.example:99999999', 'host.example:99999999'],             // a password containing # and ?
      ['http://user:p@s:s@host.example:99999999/a?b', 'host.example:99999999'],          // several @ in the credentials
    ];
    for (const [url, want] of cases) {
      expect(hostPort(url), url).toBe(want);
      expect(originOf(url), url).toBe(want);
    }
  });
  it('an unusable URL carrying credentials never echoes them in the error', async () => {
    const result = await listOllamaForUi('http://user:secret@10.0.0.5:11434', async () => []);
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain('secret');
    expect(hostPort('http://user:secret@10.0.0.5:11434/x')).toBe('10.0.0.5:11434');
  });
});
