// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2176 PR 2 slice B (Community, p/82#228): the four community listings and the public op-ed index read the REQUEST topic's store: the route asks `ctx.topic.forRequest()` (never `current()`)
// and hands its id to `listCommunity*`.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]> }));
vi.mock('../community/community.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../community/community.js')>();
  const spy = (name: string) => vi.fn(async (topicId: unknown) => { h.calls.push([name, typeof topicId === 'string' ? topicId : (topicId as { id: string }).id]); return []; });
  return { ...actual, listCommunityChats: spy('chats'), listCommunityDebates: spy('debates'), listCommunityOpEds: spy('opeds'), listCommunityInquiries: spy('inquiries') };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerCommunityRoutes } from '../routes/community.js';
import { registerOpedShareRoutes } from '../routes/opedShare.js';
import type { ServerCtx } from '../routes/context.js';

const ctx = {
  getGithubBackend: () => null,
  topic: { forRequest: async () => ({ id: 'energy-policy' }), current: async () => { throw new Error('a listing must read forRequest(), never current()'); } },
} as unknown as ServerCtx;

async function get(path: string): Promise<void> {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  registerCommunityRoutes(createRouter(routes), ctx);
  registerOpedShareRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === path)!;
  const res = { writableEnded: false, headersSent: false, setHeader() { /* n/a */ }, getHeader() { return undefined; }, writeHead() { return this; }, end() { this.writableEnded = true; } } as unknown as ServerResponse;
  await route.handler({ url: path, method: 'GET', headers: {}, socket: {} } as unknown as IncomingMessage, res, undefined);
}

beforeEach(() => { h.calls.length = 0; });

describe('the community listings take the request topic (t/2176 PR 2 slice B)', () => {
  it.each([
    ['/api/community/chats', 'chats'], ['/api/community/debates', 'debates'], ['/api/community/opeds', 'opeds'], ['/api/community/inquiries', 'inquiries'], ['/api/public/opeds', 'opeds'],
  ])('%s asks the store of the request topic', async (route, name) => {
    await get(route);
    expect(h.calls).toEqual([[name, 'energy-policy']]);
  });
});
