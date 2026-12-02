// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/914#18 (Diagnostics p/324#16): one Settings "Test Keys" click calls POST /api/keys/verify-stored once per backend
// (about 7), so a limit of 5 a minute refused the seventh with 'Rate limit exceeded' and broke Verify. Real handler and
// real rate limiter; only the key read and the provider call are stubbed.

import { describe, it, expect, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), getStoredApiKeys: async () => [] }));

import { registerKeysRoutes } from '../routes/keys.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
registerKeysRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never, {} as never);

async function call(ip: string): Promise<number> {
  let status = 200;
  const res = { writeHead: (s: number) => { status = s; }, end: () => undefined, setHeader: () => undefined } as unknown as ServerResponse;
  const req = { headers: { 'x-forwarded-for': ip }, socket: { remoteAddress: ip }, on: vi.fn() } as unknown as IncomingMessage;
  await handlers['POST /api/keys/verify-stored'](req, res, { backend: 'gemini' });
  return status;
}

describe('t/914#18: verify-stored allows a full Test Keys click', () => {
  it('ten calls in a minute from one address all pass', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push(await call('198.51.100.7'));
    expect(codes.every(c => c === 200)).toBe(true);
  });
  it('a runaway loop is still refused with a 429', async () => {
    let last = 200;
    for (let i = 0; i < 40; i++) last = await call('198.51.100.8');
    expect(last).toBe(429);
  });
});
