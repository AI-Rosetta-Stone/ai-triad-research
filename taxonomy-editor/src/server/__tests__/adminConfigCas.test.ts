// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1710: PUT /api/admin/config compare-and-set, at handler level against the real runtime-config file in a temp data root.
// expectedLastModified rides only in the { config, expectedLastModified } body shape: absent = today's behaviour, a match
// writes, a mismatch writes nothing and answers 409 with the file's current lastModified.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ admin: true }));
vi.mock('../community/admin/reviewRegistry.js', async (orig) => ({
  ...(await orig<typeof import('../community/admin/reviewRegistry.js')>()),
  // The real gate answers 403 itself and returns false; the mock keeps that shape so the handler's early return is what is tested.
  requireAdmin: (res: ServerResponse) => {
    if (h.admin) return true;
    res.writeHead(403); res.end(JSON.stringify({ error: 'Admin access required' }));
    return false;
  },
}));

import { createRouter, type Handler } from '../httpKit.js';
import { registerAdminRoutes } from '../routes/admin.js';
import { forceReload, getConfigState } from '../runtimeConfig.js';

const routes: Array<{ method: string; path: string; handler: Handler }> = [];
registerAdminRoutes(createRouter(routes), {
  serverRecorder: { record: () => {} }, ensureSessionBranch: async () => {}, appendServerLogs: () => {},
} as never);
const put = routes.find((r) => r.method === 'PUT' && r.path === '/api/admin/config')!.handler;

async function call(body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const out: { status?: number; text?: string } = {};
  const res = {
    writeHead: (s: number) => { out.status = s; }, end: (t?: string) => { out.text = t; },
    setHeader: () => {}, writableEnded: false, headersSent: false,
  } as unknown as ServerResponse;
  await put({ url: '/api/admin/config', headers: {}, method: 'PUT' } as unknown as IncomingMessage, res, body);
  return { status: out.status ?? 200, json: JSON.parse(out.text ?? '{}') as Record<string, unknown> };
}

let root: string;
let prevEnv: string | undefined;
const file = () => path.join(root, 'admin', 'runtime-config.json');
const threshold = () => (JSON.parse(fs.readFileSync(file(), 'utf-8')) as { resilience: { circuitThreshold: number } }).resilience.circuitThreshold;

beforeEach(() => {
  h.admin = true;
  prevEnv = process.env.AI_TRIAD_DATA_ROOT;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfgcas-'));
  process.env.AI_TRIAD_DATA_ROOT = root;
  forceReload();
});
afterEach(() => {
  if (prevEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = prevEnv;
  fs.rmSync(root, { recursive: true, force: true });
  forceReload();
});

describe('PUT /api/admin/config expectedLastModified (t/1710)', () => {
  it('absent: writes as before, in both body shapes', async () => {
    expect((await call({ resilience: { circuitThreshold: 7 } })).status).toBe(200);
    expect(threshold()).toBe(7);
    expect((await call({ config: { resilience: { circuitThreshold: 8 } } })).status).toBe(200);
    expect(threshold()).toBe(8);
  });

  it('a non-admin caller is refused 403 before anything else: nothing is written, even with a matching expectation', async () => {
    h.admin = false;
    const r = await call({ config: { resilience: { circuitThreshold: 7 } }, expectedLastModified: null });
    expect(r.status).toBe(403);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('a successful PUT returns the new lastModified, and chaining it lets a client save twice in a row', async () => {
    const first = await call({ config: { resilience: { circuitThreshold: 7 } }, expectedLastModified: null });
    expect(first.status).toBe(200);
    expect(first.json.lastModified).toBe(getConfigState().lastModified);
    expect(typeof first.json.lastModified).toBe('string');
    const second = await call({ config: { resilience: { circuitThreshold: 8 } }, expectedLastModified: first.json.lastModified });
    expect(second.status).toBe(200);
    const third = await call({ config: { resilience: { circuitThreshold: 9 } }, expectedLastModified: second.json.lastModified });
    expect(third.status).toBe(200);
    expect(threshold()).toBe(9);
  });

  it('a match writes', async () => {
    await call({ config: { resilience: { circuitThreshold: 7 } } });
    const lm = getConfigState().lastModified;
    const r = await call({ config: { resilience: { circuitThreshold: 9 } }, expectedLastModified: lm });
    expect(r.status).toBe(200);
    expect(threshold()).toBe(9);
  });

  it('a mismatch writes nothing and answers 409 with the current lastModified', async () => {
    await call({ config: { resilience: { circuitThreshold: 7 } } });
    const before = fs.readFileSync(file(), 'utf-8');
    const lm = getConfigState().lastModified;
    const r = await call({ config: { resilience: { circuitThreshold: 9 } }, expectedLastModified: '2020-01-01T00:00:00.000Z' });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('config_conflict');
    expect(r.json.lastModified).toBe(lm);
    expect(fs.readFileSync(file(), 'utf-8')).toBe(before);
  });

  it('null means "no file yet": it writes on a fresh install and conflicts once a file exists', async () => {
    expect((await call({ config: { resilience: { circuitThreshold: 6 } }, expectedLastModified: null })).status).toBe(200);
    const r = await call({ config: { resilience: { circuitThreshold: 7 } }, expectedLastModified: null });
    expect(r.status).toBe(409);
    expect(threshold()).toBe(6);
  });

  it('a mismatch on a missing file answers 409 with lastModified null and creates nothing', async () => {
    const r = await call({ config: { resilience: { circuitThreshold: 7 } }, expectedLastModified: '2020-01-01T00:00:00.000Z' });
    expect(r.status).toBe(409);
    expect(r.json.lastModified).toBeNull();
    expect(fs.existsSync(file())).toBe(false);
  });

  it('a stale expectation is refused before validation (a bad value still 409s, nothing is written)', async () => {
    const r = await call({ config: { quotas: { defaultMaxChats: 99_999 } }, expectedLastModified: '2020-01-01T00:00:00.000Z' });
    expect(r.status).toBe(409);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('a match with an invalid config is still the usual 400', async () => {
    const r = await call({ config: { quotas: { defaultMaxChats: 99_999 } }, expectedLastModified: null });
    expect(r.status).toBe(400);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('a non-string, non-null expectedLastModified is a 400 and writes nothing', async () => {
    for (const bad of [123, true, {}, []]) {
      const r = await call({ config: { resilience: { circuitThreshold: 7 } }, expectedLastModified: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect(fs.existsSync(file())).toBe(false);
  });

  it('a bare config body carries no expectation: a key named expectedLastModified there is not a CAS', async () => {
    await call({ resilience: { circuitThreshold: 7 } });
    const r = await call({ resilience: { circuitThreshold: 8 }, expectedLastModified: '2020-01-01T00:00:00.000Z' });
    expect(r.status).not.toBe(409);
  });
});
