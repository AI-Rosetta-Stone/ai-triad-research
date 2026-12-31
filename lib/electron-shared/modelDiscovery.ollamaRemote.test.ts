// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

// t/3873: an Ollama model can run in Ollama's cloud, so each listed model says whether it is remote (tests of t/3858#2).

import { describe, it, expect } from 'vitest';
import { discoverOllamaModels, listOllamaModels } from './modelDiscovery.js';

type Reply = Record<string, unknown> | 'fails';

/** An Ollama server holding `tags`; `shows` gives each model's /api/show reply, `{}` when it names none. */
function server(tags: Array<Record<string, unknown> & { name: string }>, shows: Record<string, Reply> = {}): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith('/api/tags')) return new Response(JSON.stringify({ models: tags }));
    const show = shows[(JSON.parse(String(init?.body)) as { model: string }).model] ?? {};
    return show === 'fails' ? new Response('no', { status: 500 }) : new Response(JSON.stringify(show));
  }) as typeof fetch;
}

const remoteOf = async (fetchFn: typeof fetch) => Object.fromEntries((await listOllamaModels('http://ollama.test', fetchFn)).map(m => [m.name, m.remote]));

describe('listOllamaModels: which models run in the cloud (t/3873)', () => {
  it('is false only when the server answered and nothing says otherwise', async () => {
    expect(await remoteOf(server([{ name: 'gemma4:12b' }, { name: 'cloudy:latest' }]))).toEqual({ 'gemma4:12b': false, 'cloudy:latest': false });
  });

  it('is true for a name ending :cloud or -cloud, even when /api/show fails', async () => {
    expect(await remoteOf(server([{ name: 'kimi:cloud' }, { name: 'gpt-oss:120b-cloud' }], { 'kimi:cloud': 'fails' })))
      .toEqual({ 'kimi:cloud': true, 'gpt-oss:120b-cloud': true });
  });

  it('is true when /api/tags or /api/show names a remote host or model', async () => {
    const tags = [{ name: 'a', remote_host: 'https://ollama.com' }, { name: 'b', remote_model: 'x' }, { name: 'c' }, { name: 'd' }];
    expect(await remoteOf(server(tags, { a: 'fails', c: { remote_host: 'https://ollama.com' }, d: { remote_model: 'x' } })))
      .toEqual({ a: true, b: true, c: true, d: true });
  });

  it('is null when /api/show fails, and for a model past the cap that is not asked about', async () => {
    const tags = Array.from({ length: 51 }, (_, i) => ({ name: `m${i}` }));
    const remote = await remoteOf(server(tags, { m0: 'fails' }));
    expect([remote.m0, remote.m1, remote.m50]).toEqual([null, false, null]);
  });

  it('reaches the entries the app receives', async () => {
    const entries = await discoverOllamaModels('http://ollama.test', server([{ name: 'kimi:cloud' }, { name: 'local' }]));
    expect(entries.map(e => e.remote)).toEqual([true, false]);
  });
});
