// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3746: a Claude call's [usage] line says what it read from and wrote to the provider's cache, zeros included.

import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createCLIAdapter } from './aiAdapter.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function usageLine(usage: Record<string, number>): Promise<Record<string, unknown>> {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const lines: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { lines.push(String(chunk)); return true; });
  await createCLIAdapter(REPO, 'stub-key-not-real').generateText('hello', 'claude-sonnet-5-6');
  return JSON.parse(lines.find(l => l.startsWith('[usage] '))!.slice('[usage] '.length)) as Record<string, unknown>;
}

describe('[usage] lines for Claude', () => {
  it('records cached reads and cache writes', async () => {
    expect(await usageLine({ input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 }))
      .toMatchObject({ promptTokens: 100, cachedTokens: 40, cacheWriteTokens: 10 });
  });

  it('says 0 when the call touched no cache', async () => {
    expect(await usageLine({ input_tokens: 100, output_tokens: 5 })).toMatchObject({ cachedTokens: 0, cacheWriteTokens: 0 });
  });
});
