// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2247 (TL p/16#1135, Security t/2243#10): lead_image and lead_image_attempt of a debate are server-owned. The helpers, then the REAL PUT and
// PATCH /api/debates handlers: what a client sends for them is dropped and the stored values are kept.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { keepStoredServerOwnedFields, dropServerOwnedFromDelta, SERVER_OWNED_DEBATE_FIELDS } from '../serverOwnedFields.js';

const h = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
  saved: [] as unknown[],
  saveThrows: false,
  deltaThrows: false,
  deltas: [] as unknown[],
}));

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r', getRequestContext: () => undefined };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../community/community.js', () => ({ isAdmin: () => false, loadCommunityItem: async () => null }));
vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({}),
  loadDebateSession: async () => { if (h.stored === null) throw new Error('Debate session not found'); return h.stored; },
  saveDebateSession: async (b: unknown) => { if (h.saveThrows) throw new Error('storage down'); h.saved.push(b); return { newVersion: 1 }; },
  applyDebateDeltaToStorage: async (d: unknown) => { if (h.deltaThrows) throw new Error('storage down'); h.deltas.push(d); return { newVersion: 2 }; },
}));

import { createRouter, type Handler } from '../httpKit.js';
import { registerDebatesRoutes } from '../routes/debates.js';

const STORED_IMAGE = { source: 'openverse', sha256: 'a'.repeat(64), blob_key: 'debate-d1.lead.jpg' };
const FORGED_IMAGE = { source: 'openverse', sha256: 'f'.repeat(64), blob_key: 'debate-other.lead.png' };
const STORED_ATTEMPT = { at: '2026-12-16T01:00:00.000Z', outcome: 'stored' };

describe('keepStoredServerOwnedFields (a PUT body)', () => {
  it('drops what the client sent and writes back what is stored, for both fields; the rest of the body is untouched', () => {
    const body = { id: 'd1', title: 'T', lead_image: FORGED_IMAGE, lead_image_attempt: { at: 'x', outcome: 'stored' }, transcript: [1] };
    const out = keepStoredServerOwnedFields(body, { id: 'd1', lead_image: STORED_IMAGE, lead_image_attempt: STORED_ATTEMPT });
    expect(out).toEqual({ id: 'd1', title: 'T', transcript: [1], lead_image: STORED_IMAGE, lead_image_attempt: STORED_ATTEMPT });
    expect(body.lead_image).toBe(FORGED_IMAGE); // the input is not mutated
  });

  it('a client that sent none keeps the stored ones (a save from a client that never loaded them must not lose the image)', () => {
    expect(keepStoredServerOwnedFields({ id: 'd1' }, { lead_image: STORED_IMAGE })).toEqual({ id: 'd1', lead_image: STORED_IMAGE });
  });

  it.each([['no stored debate (a new one)', null], ['a stored debate with neither field', { id: 'd1' }], ['a stored non-object', 'x']])(
    'with %s a client-sent field is dropped and none is added', (_n, stored) => {
      const out = keepStoredServerOwnedFields({ id: 'd1', lead_image: FORGED_IMAGE, lead_image_attempt: STORED_ATTEMPT }, stored);
      expect(out).toStrictEqual({ id: 'd1' }); // no key at all, not even an undefined one
    });

  it('a body that is not an object is returned as it is', () => {
    expect(keepStoredServerOwnedFields(null, { lead_image: STORED_IMAGE })).toBeNull();
    expect(keepStoredServerOwnedFields('x', {})).toBe('x');
    expect(keepStoredServerOwnedFields([1], {})).toEqual([1]);
  });

  it('names exactly the two server-owned fields', () => {
    expect([...SERVER_OWNED_DEBATE_FIELDS]).toEqual(['lead_image', 'lead_image_attempt']);
  });
});

describe('dropServerOwnedFromDelta (a PATCH delta)', () => {
  it('removes both fields from changedFields and keeps every other changed field', () => {
    const delta = { debateId: 'd1', baseVersion: 3, changedFields: { title: 'T', lead_image: FORGED_IMAGE, lead_image_attempt: STORED_ATTEMPT } };
    expect(dropServerOwnedFromDelta(delta).changedFields).toEqual({ title: 'T' });
  });
  it.each([[{ debateId: 'd1' }], [{ debateId: 'd1', changedFields: null }], [{ debateId: 'd1', changedFields: 'x' }], [null]])('a delta with nothing to drop (%j) does not throw', (d) => {
    expect(() => dropServerOwnedFromDelta(d as { changedFields?: unknown })).not.toThrow();
  });
});

type Res = ServerResponse & { statusCode: number; body: string };
function res(): Res {
  const r = { statusCode: 0, body: '', headers: {} as Record<string, string>, writableEnded: false, headersSent: false,
    writeHead(s: number, hd?: Record<string, string>) { r.statusCode = s; Object.assign(r.headers, hd ?? {}); r.headersSent = true; return r; },
    setHeader(k: string, v: string) { r.headers[k] = v; }, write() { return true; }, end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; } };
  return r as unknown as Res;
}
const req = (url: string, method: string) => ({ url, method, headers: {}, socket: { remoteAddress: '10.0.0.1' } } as unknown as IncomingMessage);
const after = vi.fn();
function handler(method: string, path: string): Handler {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerDebatesRoutes(createRouter(routes as never) as never, { leadImage: { after, inFlight: () => 0 } } as never);
  return routes.find(r => r.method === method && r.path === path)!.handler;
}

beforeEach(() => { h.saveThrows = false; h.deltaThrows = false; after.mockClear(); h.stored = { id: 'd1', _saveVersion: 3, lead_image: STORED_IMAGE, lead_image_attempt: STORED_ATTEMPT }; h.saved.length = 0; h.deltas.length = 0; });

describe('PUT /api/debates: the real handler', () => {
  const put = (body: unknown) => { const r = res(); return handler('PUT', '/api/debates')(req('/api/debates', 'PUT'), r, body).then(() => r); };

  it('a client-sent lead_image and lead_image_attempt never reach the store; the stored ones are written back', async () => {
    const r = await put({ id: 'd1', title: 'T', lead_image: FORGED_IMAGE, lead_image_attempt: { at: 'x', outcome: 'stored' } });
    expect(r.statusCode).toBe(200);
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]).toMatchObject({ id: 'd1', title: 'T', lead_image: STORED_IMAGE, lead_image_attempt: STORED_ATTEMPT });
    expect(JSON.stringify(h.saved[0])).not.toContain('debate-other');
  });

  it('a PUT that omits them keeps the stored ones', async () => {
    await put({ id: 'd1', title: 'T' });
    expect(h.saved[0]).toMatchObject({ lead_image: STORED_IMAGE, lead_image_attempt: STORED_ATTEMPT });
  });

  it('a NEW debate (nothing stored) cannot carry them in', async () => {
    h.stored = null;
    await put({ id: 'd2', lead_image: FORGED_IMAGE, lead_image_attempt: STORED_ATTEMPT });
    expect(h.saved[0]).toEqual({ id: 'd2' });
  });
});

describe('PATCH /api/debates/:id: the real handler', () => {
  const patch = (body: unknown) => { const r = res(); return handler('PATCH', '/api/debates/:id')(req('/api/debates/d1', 'PATCH'), r, body).then(() => r); };

  it('a client-sent lead_image in changedFields never reaches the merge; the other changes do', async () => {
    const r = await patch({ debateId: 'd1', baseVersion: 3, newTranscriptEntries: [], changedFields: { title: 'T2', lead_image: FORGED_IMAGE, lead_image_attempt: { at: 'x', outcome: 'stored' } } });
    expect(r.statusCode).toBe(200);
    expect(h.deltas).toHaveLength(1);
    expect((h.deltas[0] as { changedFields: Record<string, unknown> }).changedFields).toEqual({ title: 'T2' });
  });
});

describe('the lead image trigger is told after a client save succeeded (t/2279)', () => {
  const put = (body: unknown) => { const r = res(); return handler('PUT', '/api/debates')(req('/api/debates', 'PUT'), r, body).then(() => r); };
  const patch = (body: unknown) => { const r = res(); return handler('PATCH', '/api/debates/:id')(req('/api/debates/d1', 'PATCH'), r, body).then(() => r); };

  it('PUT: once, with the debate id and nothing else, after the save', async () => {
    await put({ id: 'd1', title: 'client title' });
    expect(after).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledWith('d1');
    expect(h.saved).toHaveLength(1);
  });

  it('PATCH: once, with the debate id of the delta', async () => {
    await patch({ debateId: 'd1', baseVersion: 3, newTranscriptEntries: [], changedFields: { title: 'T2' } });
    expect(after).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledWith('d1');
  });

  it('a save that FAILS never reaches the trigger (PUT and PATCH)', async () => {
    h.saveThrows = true; h.deltaThrows = true;
    expect((await put({ id: 'd1' })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await patch({ debateId: 'd1', baseVersion: 3, newTranscriptEntries: [], changedFields: {} })).statusCode).toBeGreaterThanOrEqual(400);
    expect(after).not.toHaveBeenCalled();
  });

  it('a PUT without an id never reaches the trigger', async () => {
    await put({ title: 'no id' });
    expect(after).not.toHaveBeenCalled();
  });
});
