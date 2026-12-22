// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (HLD §4a cond. 4, TL t/1529#4): GET /api/entity/:ref does not serve an unreviewed ('proposed') entity to a hosted
// ANONYMOUS caller (the same not_found as an unknown ref, so it does not reveal the entity exists). Signed-in callers are
// unchanged: the Entity Browser lists and opens proposed rows. Real request context (runWithUser), no mocked predicate.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const { readEntityRegistryMock, loadSourcesIndexMock } = vi.hoisted(() => ({ readEntityRegistryMock: vi.fn(), loadSourcesIndexMock: vi.fn() }));
vi.mock('../storage/fileIO.js', () => ({
  readPolicyRegistry: vi.fn(), readTaxonomyFile: vi.fn(), loadDictionary: vi.fn(),
  readEntityRegistry: readEntityRegistryMock, getEntityRegistryStatus: vi.fn(() => ({ degraded: false, reason: null })),
}));
vi.mock('../organizations.js', () => ({ getOrganizationById: vi.fn() }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../storage/sourcesIndexReader.js', () => ({ loadSourcesIndex: loadSourcesIndexMock }));

import type { Entity } from '../../../../lib/entities/types.js';
import type { ServerCtx } from '../routes/context.js';
import { createRouter, type Handler } from '../httpKit.js';
import { registerEntityRoutes } from '../routes/entity.js';
import { runWithUser } from '../security/userContext.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

const ANON = { principalName: '', idp: '', userId: 'anonymous', storageUserId: 'anon-0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11', isAnonymous: true, anonymousSessionId: '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11' };
const SIGNED_IN = { principalName: 'alice@example.com', idp: 'github', userId: 'github:1', storageUserId: 'github-1', isAnonymous: false };

async function invoke(who: object, rawRef: string): Promise<{ status: number; body: any }> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerEntityRoutes(createRouter(routes), { defaultTopicId: BUILTIN_AI_CONTEXT.id, topic: { forRequest: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx);
  const route = routes.find((r) => r.path === '/api/entity/:ref')!;
  const req = { url: `/api/entity/${encodeURIComponent(rawRef)}`, method: 'GET', headers: {} } as unknown as IncomingMessage;
  let status = 200; let body: unknown;
  const res = { writableEnded: false, headersSent: false, req, writeHead(s: number) { status = s; this.headersSent = true; }, end(b?: string) { body = b ? JSON.parse(b) : undefined; this.writableEnded = true; } } as unknown as ServerResponse;
  await runWithUser(who as never, () => route.handler(req, res, undefined) as Promise<void>);
  return { status, body: body as any };
}

const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const n of ['AUTH_DISABLED', 'AUTH_OPTIONAL']) { saved[n] = process.env[n]; delete process.env[n]; }
  process.env.AUTH_OPTIONAL = '1'; // hosted: sign-in optional, so a visitor with no principal is a hosted anonymous request
  loadSourcesIndexMock.mockReset().mockResolvedValue(null);
  readEntityRegistryMock.mockReset().mockResolvedValue(new Map<string, Entity>([
    ['ent-1', { id: 'ent-1', name: 'Approved', status: 'approved' } as unknown as Entity],
    ['ent-2', { id: 'ent-2', name: 'Proposed', status: 'proposed' } as unknown as Entity],
    ['ent-3', { id: 'ent-3', name: 'Old', status: 'deprecated', merged_into: 'ent-1' } as unknown as Entity],
    ['ent-4', { id: 'ent-4', name: 'Proposed target', status: 'proposed' } as unknown as Entity],
    ['ent-5', { id: 'ent-5', name: 'Tombstone to proposed', status: 'deprecated', merged_into: 'ent-4' } as unknown as Entity],
  ]));
});
afterEach(() => { for (const [n, v] of Object.entries(saved)) { if (v === undefined) delete process.env[n]; else process.env[n] = v; } });

describe('GET /api/entity/:ref for a proposed entity (t/1529)', () => {
  it('an anonymous caller gets not_found for a proposed entity, the same answer as an unknown ref', async () => {
    const proposed = await invoke(ANON, 'ent-2');
    const unknown = await invoke(ANON, 'ent-999');
    expect(proposed.body).toEqual({ kind: 'not_found', ref: { kind: 'entity', id: 'ent-2' } });
    expect(proposed.status).toBe(unknown.status);
    expect(JSON.stringify(proposed.body)).not.toContain('Proposed');
  });

  it('an anonymous caller still gets an approved entity', async () => {
    const r = await invoke(ANON, 'ent-1');
    expect(r.body).toMatchObject({ kind: 'entity', record: { id: 'ent-1', name: 'Approved' } });
  });

  it('a signed-in caller gets the proposed entity (the Entity Browser opens proposed rows)', async () => {
    const r = await invoke(SIGNED_IN, 'ent-2');
    expect(r.body).toMatchObject({ kind: 'entity', record: { id: 'ent-2', status: 'proposed' } });
  });

  it('a merge tombstone (deprecated) still resolves to its approved target for an anonymous caller', async () => {
    const r = await invoke(ANON, 'ent-3');
    expect(r.body).toMatchObject({ kind: 'entity', redirected_from: 'ent-3', record: { id: 'ent-1' } });
  });

  it('a tombstone that ends at a PROPOSED entity is not_found for an anonymous caller (the chain is followed first)', async () => {
    const r = await invoke(ANON, 'ent-5');
    expect(r.body.kind).toBe('not_found');
  });
});
