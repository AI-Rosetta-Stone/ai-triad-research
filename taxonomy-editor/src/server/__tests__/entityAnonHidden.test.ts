// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1776 (Shared Lib p/76#59, TL ruling t/1775): a 'rejected' entity (a curation decision) is hidden from a hosted ANONYMOUS caller like a
// 'proposed' one, on BOTH the detail route and the list route. Signed-in callers are unchanged. Real request context, no mocked predicate.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const { readEntityRegistryMock } = vi.hoisted(() => ({ readEntityRegistryMock: vi.fn() }));
vi.mock('../storage/fileIO.js', () => ({
  readPolicyRegistry: vi.fn(), readTaxonomyFile: vi.fn(), loadDictionary: vi.fn(),
  readEntityRegistry: readEntityRegistryMock, getEntityRegistryStatus: vi.fn(() => ({ degraded: false, reason: null })),
}));
vi.mock('../organizations.js', () => ({ getOrganizationById: vi.fn() }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../storage/sourcesIndexReader.js', () => ({ loadSourcesIndex: vi.fn(async () => null) }));

import type { Entity } from '../../../../lib/entities/types.js';
import type { ServerCtx } from '../routes/context.js';
import { createRouter, type Handler } from '../httpKit.js';
import { registerEntityRoutes } from '../routes/entity.js';
import { runWithUser } from '../security/userContext.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

const ANON = { principalName: '', idp: '', userId: 'anonymous', storageUserId: 'anon-0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11', isAnonymous: true, anonymousSessionId: '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11' };
const SIGNED_IN = { principalName: 'alice@example.com', idp: 'github', userId: 'github:1', storageUserId: 'github-1', isAnonymous: false };

async function call(who: object, path: string, pattern: string): Promise<{ status: number; body: any }> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerEntityRoutes(createRouter(routes), { defaultTopicId: BUILTIN_AI_CONTEXT.id, topic: { forRequest: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx);
  const route = routes.find((r) => r.path === pattern)!;
  const req = { url: path, method: 'GET', headers: {} } as unknown as IncomingMessage;
  let status = 200; let body: unknown;
  const res = { writableEnded: false, headersSent: false, req, writeHead(s: number) { status = s; this.headersSent = true; }, end(b?: string) { body = b ? JSON.parse(b) : undefined; this.writableEnded = true; }, setHeader() {} } as unknown as ServerResponse;
  await runWithUser(who as never, () => route.handler(req, res, undefined) as Promise<void>);
  return { status, body: body as any };
}
const detail = (who: object, ref: string) => call(who, `/api/entity/${encodeURIComponent(ref)}`, '/api/entity/:ref');
const list = (who: object) => call(who, '/api/entities', '/api/entities');

const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const n of ['AUTH_DISABLED', 'AUTH_OPTIONAL']) { saved[n] = process.env[n]; delete process.env[n]; }
  process.env.AUTH_OPTIONAL = '1';
  readEntityRegistryMock.mockReset().mockResolvedValue(new Map<string, Entity>([
    ['ent-1', { id: 'ent-1', name: 'Approved', status: 'approved' } as unknown as Entity],
    ['ent-2', { id: 'ent-2', name: 'Proposed', status: 'proposed' } as unknown as Entity],
    ['ent-3', { id: 'ent-3', name: 'Rejected one', status: 'rejected', rejected_reason: 'not a real entity', rejected_at: '2026-12-10' } as unknown as Entity],
    ['ent-4', { id: 'ent-4', name: 'Old', status: 'deprecated', merged_into: 'ent-1' } as unknown as Entity],
    ['ent-5', { id: 'ent-5', name: 'Tombstone to rejected', status: 'deprecated', merged_into: 'ent-3' } as unknown as Entity],
  ]));
});
afterEach(() => { for (const [n, v] of Object.entries(saved)) { if (v === undefined) delete process.env[n]; else process.env[n] = v; } });

describe('detail: a rejected entity is hidden from an anonymous caller (t/1776)', () => {
  it('an anonymous caller gets not_found, the same answer as an unknown ref, and no part of the record', async () => {
    const rejected = await detail(ANON, 'ent-3');
    expect(rejected.body).toEqual({ kind: 'not_found', ref: { kind: 'entity', id: 'ent-3' } });
    expect(rejected.status).toBe((await detail(ANON, 'ent-999')).status);
    expect(JSON.stringify(rejected.body)).not.toMatch(/Rejected one|not a real entity/);
  });
  it('a signed-in caller still gets the rejected record with its reason and date', async () => {
    const r = await detail(SIGNED_IN, 'ent-3');
    expect(r.body).toMatchObject({ kind: 'entity', record: { id: 'ent-3', status: 'rejected', rejected_reason: 'not a real entity' } });
  });
  it('a merge tombstone that ends at a REJECTED entity is not_found for an anonymous caller', async () => {
    expect((await detail(ANON, 'ent-5')).body.kind).toBe('not_found');
  });
  it('approved and proposed behave as before: approved served, proposed hidden', async () => {
    expect((await detail(ANON, 'ent-1')).body).toMatchObject({ kind: 'entity' });
    expect((await detail(ANON, 'ent-2')).body.kind).toBe('not_found');
  });
});

describe('list: an anonymous caller is not shown proposed or rejected rows (t/1776)', () => {
  it('anonymous: only approved and deprecated rows, by id', async () => {
    const r = await list(ANON);
    expect(r.status).toBe(200);
    expect((r.body as { id: string }[]).map((e) => e.id).sort()).toEqual(['ent-1', 'ent-4', 'ent-5']);
    expect(JSON.stringify(r.body)).not.toMatch(/Proposed|Rejected one/);
  });
  it('signed-in: every row, including proposed and rejected (the Entity Browser)', async () => {
    const r = await list(SIGNED_IN);
    expect((r.body as { id: string }[]).map((e) => e.id).sort()).toEqual(['ent-1', 'ent-2', 'ent-3', 'ent-4', 'ent-5']);
  });
});
