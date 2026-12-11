// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1925: GET /api/entities carries exact_case_aliases (the matcher's case-for-case aliases, t/1920) on each summary that has them,
// and leaves the key out when the record has none.
import { describe, it, expect, beforeEach, vi } from 'vitest';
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

const SIGNED_IN = { principalName: 'alice@example.com', idp: 'github', userId: 'github:1', storageUserId: 'github-1', isAnonymous: false };

async function list(): Promise<Array<Record<string, unknown>>> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerEntityRoutes(createRouter(routes), {} as ServerCtx);
  const route = routes.find((r) => r.path === '/api/entities')!;
  const req = { url: '/api/entities', method: 'GET', headers: {} } as unknown as IncomingMessage;
  let body: unknown;
  const res = { writableEnded: false, headersSent: false, req, writeHead() { this.headersSent = true; }, end(b?: string) { body = b ? JSON.parse(b) : undefined; this.writableEnded = true; }, setHeader() {} } as unknown as ServerResponse;
  await runWithUser(SIGNED_IN as never, () => route.handler(req, res, undefined) as Promise<void>);
  return body as Array<Record<string, unknown>>;
}

beforeEach(() => {
  readEntityRegistryMock.mockReset().mockResolvedValue(new Map<string, Entity>([
    ['ent-1', { id: 'ent-1', name: 'NIST', aliases: ['National Institute of Standards and Technology'], exact_case_aliases: ['NIST'], status: 'approved' } as unknown as Entity],
    ['ent-2', { id: 'ent-2', name: 'Plain', aliases: [], status: 'approved' } as unknown as Entity],
    ['ent-3', { id: 'ent-3', name: 'Odd', aliases: [], exact_case_aliases: 'ODD', status: 'approved' } as unknown as Entity],
    ['ent-4', { id: 'ent-4', name: 'Empty', aliases: [], exact_case_aliases: [], status: 'approved' } as unknown as Entity],
  ]));
});

describe('GET /api/entities: exact_case_aliases (t/1925)', () => {
  it('returns the list on a summary that has one', async () => {
    const rows = await list();
    expect(rows.find((r) => r.id === 'ent-1')!.exact_case_aliases).toEqual(['NIST']);
  });
  it('leaves the key out when the record has none (the summary key set is otherwise unchanged)', async () => {
    const plain = (await list()).find((r) => r.id === 'ent-2')!;
    expect('exact_case_aliases' in plain).toBe(false);
  });
  it('coerces a bare string to a one-item list, as it does for aliases (t/1964), and keeps an empty list', async () => {
    const rows = await list();
    expect(rows.find((r) => r.id === 'ent-3')!.exact_case_aliases).toEqual(['ODD']);
    expect(rows.find((r) => r.id === 'ent-4')!.exact_case_aliases).toEqual([]);
  });
});
