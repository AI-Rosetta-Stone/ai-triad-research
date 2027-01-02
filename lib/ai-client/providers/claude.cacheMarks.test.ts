// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4016: a caller can mark the part of the user message to store; the text sent is the same.

import { describe, expect, it } from 'vitest';
import { generateViaClaude } from './claude.js';
import { ActionableError } from '../../debate/errors.js';
import type { FetchFn, GenerateOptions } from '../types.js';

const MARK = { type: 'ephemeral' };

async function sent(prompt: string, extra: Partial<GenerateOptions> = {}): Promise<unknown> {
  let body: { messages: { content: unknown }[] } | undefined;
  const fetchFn: FetchFn = async (_url, init) => {
    body = JSON.parse(String(init?.body));
    const reply = JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
    return { ok: true, status: 200, text: async () => reply, body: null } as unknown as Response;
  };
  await generateViaClaude(fetchFn, prompt, 'claude-x', 'key', { timeoutMs: 5000, ...extra });
  return body!.messages[0].content;
}

const joined = (content: unknown): string => (content as { text: string }[]).map((b) => b.text).join('');

describe('cachePrefixEnds', () => {
  it('sends the plain string without it, or with none', async () => {
    expect(await sent('abcdef')).toBe('abcdef');
    expect(await sent('abcdef', { cachePrefixEnds: [] })).toBe('abcdef');
  });

  it('marks the block that ends at one place', async () => {
    expect(await sent('abcdef', { cachePrefixEnds: [4] })).toEqual([
      { type: 'text', text: 'abcd', cache_control: MARK }, { type: 'text', text: 'ef' },
    ]);
  });

  it('marks two places and keeps the text whole', async () => {
    const content = await sent('abcdef', { cachePrefixEnds: [2, 4] });
    expect(content).toEqual([
      { type: 'text', text: 'ab', cache_control: MARK }, { type: 'text', text: 'cd', cache_control: MARK }, { type: 'text', text: 'ef' },
    ]);
    expect(joined(content)).toBe('abcdef');
  });

  it('splits the text actually sent, including the appended schema', async () => {
    const plain = await sent('abcdef', { responseSchema: { type: 'object' } }) as string;
    const content = await sent('abcdef', { responseSchema: { type: 'object' }, cachePrefixEnds: [6] });
    expect(joined(content)).toBe(plain);
  });

  it('sends no blank block at the end', async () => {
    expect(await sent('abc', { cachePrefixEnds: [3] })).toEqual([{ type: 'text', text: 'abc', cache_control: MARK }]);
    expect(await sent('abc\n\n', { cachePrefixEnds: [3] })).toEqual([{ type: 'text', text: 'abc\n\n', cache_control: MARK }]);
  });

  it.each([
    ['three places', 'abcdef', [1, 2, 3]],
    ['the start', 'abcdef', [0]],
    ['past the end', 'abcdef', [7]],
    ['out of order', 'abcdef', [4, 2]],
    ['a fraction', 'abcdef', [1.5]],
    ['a blank part', 'ab   cd', [2, 4]],
    ['the middle of one character', 'a\u{1F600}b', [2]],
  ])('refuses %s', async (_name, prompt, cachePrefixEnds) => {
    await expect(sent(prompt, { cachePrefixEnds })).rejects.toBeInstanceOf(ActionableError);
  });
});
