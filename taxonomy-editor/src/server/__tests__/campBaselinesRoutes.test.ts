// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1954 (platform separation, phase 0, t/1931): response baselines for the routes that validate a camp against a hard-coded set,
// recorded BEFORE phase 2 swaps those sets for a topic context. Every value below is what the code answers today; a phase-2 change
// that moves one of them has changed behaviour. Valid camps are accelerationist, safetyist and skeptic; 'situations',
// 'cross-cutting', the short keys (acc/saf/skp) and anything else are NOT valid here. No AI call, no data read.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const S = vi.hoisted(() => ({ byPov: undefined as unknown }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../storage/fileIO.js', () => ({ readTaxonomyFile: vi.fn(), loadSyntheticEmbeddings: vi.fn(async () => null) }));
vi.mock('../ai/aiBackends.js', () => ({ computeEmbeddings: vi.fn() }));
S.byPov = vi.fn();
vi.mock('../organizations.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../organizations.js')>()),
  organizationsByPov: (...a: unknown[]) => (S.byPov as any)(...a),
}));

import { createRouter, type Handler } from '../httpKit.js';
import { registerAttributionRoutes } from '../routes/attribution.js';
import { registerRelevantNodesRoutes } from '../routes/relevantNodes.js';
import { registerOrganizationsRoutes } from '../routes/organizations.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

const VALID = ['accelerationist', 'safetyist', 'skeptic'];
const INVALID = ['situations', 'cross-cutting', 'acc', 'saf', 'skp', 'cc', 'Accelerationist', 'centrist', '', undefined, null, 7];

async function call(register: (r: ReturnType<typeof createRouter>, c: ServerCtx) => void, method: string, pattern: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  register(createRouter(routes), { topic: { current: async () => BUILTIN_AI_CONTEXT, stats: () => ({}) } } as unknown as ServerCtx);
  const route = routes.find((r) => r.method === method && r.path === pattern)!;
  const req = { url, method, headers: {} } as unknown as IncomingMessage;
  let status = 200; let out: unknown;
  const res = { writableEnded: false, headersSent: false, req, writeHead(s: number) { status = s; this.headersSent = true; }, end(b?: string) { out = b ? JSON.parse(b) : undefined; this.writableEnded = true; }, setHeader() {} } as unknown as ServerResponse;
  await route.handler(req, res, body);
  return { status, body: out };
}

const attribution = (body: unknown) => call(registerAttributionRoutes, 'POST', '/api/argument-network/attribution', '/api/argument-network/attribution', body);
const relevant = (body: unknown) => call(registerRelevantNodesRoutes, 'POST', '/api/taxonomy/relevant-nodes', '/api/taxonomy/relevant-nodes', body);
const byPov = (pov: string, qs = '') => call(registerOrganizationsRoutes, 'GET', '/api/organizations/by-pov/:pov', `/api/organizations/by-pov/${encodeURIComponent(pov)}${qs}`);

beforeEach(() => { (S.byPov as any).mockReset().mockResolvedValue([{ id: 'org-1' }]); });

describe('t/1954: POST /api/argument-network/attribution validates pov against the three camps', () => {
  it.each(INVALID)('refuses pov %j with 400 and the camp list in the message', async (pov) => {
    const r = await attribution({ pov, claims: [] });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Invalid or missing pov (expected accelerationist|safetyist|skeptic)');
  });
  it.each(VALID)('accepts %s past the pov check (the next refusal is the missing claims)', async (pov) => {
    const r = await attribution({ pov });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Missing claims (expected array)');
  });
  it('an absent body is the same invalid-pov refusal', async () => {
    expect((await attribution(undefined)).body.error).toBe('Invalid or missing pov (expected accelerationist|safetyist|skeptic)');
  });
});

describe('t/1954: POST /api/taxonomy/relevant-nodes validates pov against the three camps', () => {
  it.each(INVALID)('refuses pov %j with 400 and the camp list in the message', async (pov) => {
    const r = await relevant({ pov, topic: 't', recentTranscript: [] });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Invalid or missing pov (expected accelerationist|safetyist|skeptic)');
  });
  it.each(VALID)('accepts %s past the pov check (any refusal is about the request, not the camp)', async (pov) => {
    const r = await relevant({ pov });
    expect(r.status).toBe(400);
    expect(r.body.error).not.toMatch(/Invalid or missing pov/);
  });
});

describe('t/1954: GET /api/organizations/by-pov/:pov validates the camp', () => {
  it.each(['situations', 'cross-cutting', 'acc', 'Safetyist', 'centrist'])('refuses %s with 400 "Unknown POV camp"', async (pov) => {
    const r = await byPov(pov);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(`Unknown POV camp: ${pov}`);
    expect(S.byPov).not.toHaveBeenCalled();
  });
  it.each(VALID)('answers %s with the organizations, direction "for" by default', async (pov) => {
    const r = await byPov(pov);
    expect(r.status).toBe(200);
    expect(r.body).toEqual([{ id: 'org-1' }]);
    expect(S.byPov).toHaveBeenCalledWith(pov, 'for');
  });
  it('direction=against is passed through, and any other direction value means "for"', async () => {
    await byPov('safetyist', '?direction=against');
    expect(S.byPov).toHaveBeenLastCalledWith('safetyist', 'against');
    await byPov('safetyist', '?direction=sideways');
    expect(S.byPov).toHaveBeenLastCalledWith('safetyist', 'for');
  });
});
