// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3172 (t/3148#4): saving a node on the site keeps the node's `origin`, a value this build does not know included. The real authorship stamp runs here.
import { describe, it, expect, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ written: [] as Array<{ nodes: Array<{ id: string; label: string; origin?: unknown }> }> }));
vi.mock('../storage/fileIO.js', () => ({
  readTaxonomyFileWithVersion: async () => ({ data: { nodes: [{ id: 'saf-beliefs-001', label: 'Old', origin: 'seed' }] }, version: 'base-sha' }),
  writeTaxonomyFile: async (_pov: string, body: never) => { h.written.push(body); return { version: 'next' }; },
}));
vi.mock('../security/userContext.js', () => ({ isAnonymousUser: () => false, getCurrentUserId: () => 'editor' }));
vi.mock('../featureFlags.js', () => ({ getFlag: () => false }));
vi.mock('../groundingReconcileHook.js', () => ({ enqueueGroundingReconcile: vi.fn() }));

import { registerTaxonomyRoutes } from '../routes/taxonomy.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void> | void;

describe('PUT /api/taxonomy/:pov keeps a node origin (t/3172)', () => {
  it('on an edited node and on a new one, a known value and an unknown one', async () => {
    const handlers: Record<string, Handler> = {};
    const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
    registerTaxonomyRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never, { ensureSessionBranch: vi.fn() } as never);
    let status = 0;
    const res = { setHeader() {}, writeHead(s: number) { status = s; }, end() {} } as unknown as ServerResponse;
    const nodes = [{ id: 'saf-beliefs-001', label: 'New', origin: 'seed' }, { id: 'saf-beliefs-002', label: 'Added', origin: 'a-later-kind' }];

    await handlers['PUT /api/taxonomy/:pov']({ url: '/api/taxonomy/safetyist', headers: { 'if-match': '"base-sha"' } } as unknown as IncomingMessage, res, { nodes });

    expect(status).toBe(200);
    expect(h.written.at(-1)!.nodes.map((n) => n.origin)).toEqual(['seed', 'a-later-kind']);
  });
});
