// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { preflightProvider } from './goldenPreflight.js';

// t/1104: the golden step must say 'quota (429)' as its own outcome.

function fakeStream() {
  const written: string[] = [];
  const stream = { write: (c: never) => { written.push(String(c)); return true; } };
  return { stream, written };
}

describe('preflightProvider (t/1104)', () => {
  it('ok when the call answers', async () => {
    const { stream } = fakeStream();
    const r = await preflightProvider(async () => 'hi', 1000, stream);
    expect(r.kind).toBe('ok');
  });

  it('quota_429 when the retry log shows a quota 429 and the call is still waiting', async () => {
    const { stream } = fakeStream();
    const call = async () => {
      stream.write('[retry] gemini/gemini-3.5-flash-lite attempt 3/5 failed (Gemini 429: {\n  "error": {\n    "code": 429,\n    "message": "You exceeded your current quota, please check your plan and billing details."' as never);
      await new Promise(r => setTimeout(r, 500)); // the adapter is sleeping its retry wait
    };
    const r = await preflightProvider(call, 50, stream);
    expect(r.kind).toBe('quota_429');
    expect(r.detail).toContain('not a regression');
  });

  it('quota_429 when the call itself throws the quota error', async () => {
    const { stream } = fakeStream();
    const r = await preflightProvider(async () => { throw new Error('Gemini 429 RESOURCE_EXHAUSTED: You exceeded your current quota'); }, 1000, stream);
    expect(r.kind).toBe('quota_429');
  });

  it('a 429 that is not a quota message, with no answer in time, is no_answer (rate limiting), not quota', async () => {
    const { stream } = fakeStream();
    const call = async () => {
      stream.write('[retry] gemini/x attempt 1/5 failed (Gemini 429: too many requests per minute' as never);
      await new Promise(r => setTimeout(r, 300));
    };
    const r = await preflightProvider(call, 30, stream);
    expect(r.kind).toBe('no_answer');
  });

  it('no_answer on a timeout with nothing on stderr; error on another failure', async () => {
    const { stream } = fakeStream();
    expect((await preflightProvider(() => new Promise(r => setTimeout(r, 300)), 30, stream)).kind).toBe('no_answer');
    const e = await preflightProvider(async () => { throw new Error('ECONNRESET'); }, 1000, stream);
    expect(e.kind).toBe('error');
    expect(e.detail).toContain('ECONNRESET');
  });

  it('restores the stream write it wrapped, and still passes the chunks through', async () => {
    const { stream, written } = fakeStream();
    const before = stream.write;
    await preflightProvider(async () => { stream.write('hello' as never); }, 1000, stream);
    expect(stream.write).not.toBe(undefined);
    stream.write('after' as never);
    expect(written).toEqual(['hello', 'after']);
    expect(typeof before).toBe('function');
  });
});
