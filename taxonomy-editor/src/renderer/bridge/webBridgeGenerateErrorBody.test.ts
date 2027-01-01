// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3977: a 400 or 422 from /api/ai/generate that the bridge has no special message for still shows what the server said.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';
import { aiPacer } from './aiPacer';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => aiPacer.reset());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('web-bridge generateText: an unrecognised error keeps its message (t/3977)', () => {
  it.each([400, 422])('on HTTP %i', async status => {
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => String(url).includes('/api/auth/me')
      ? json({ anonymous: false })
      : json({ error: 'unknown_model', message: 'No such model here.' }, status)));
    await expect(api.generateText('hello', 'made-up-model')).rejects.toThrow(/No such model here/);
  });
});
