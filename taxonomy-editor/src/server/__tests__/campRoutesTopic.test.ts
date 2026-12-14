// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S3: the three routes that validated a camp against a hard-coded set (attribution, relevant-nodes, organizations by-pov and the list's ?pov= filter) take
// the camp set from the TOPIC CONTEXT. The phase 0 baselines (campBaselinesRoutes.test.ts) pin that the built-in pack answers exactly as before; this file pins
// that the context is what decides: another topic's camps are accepted, the built-in names it does not declare are refused, the message lists THAT topic's
// camps, and the context is resolved once per request. No AI call, no data read.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const S = vi.hoisted(() => ({ byPov: undefined as unknown, list: undefined as unknown }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../storage/fileIO.js', () => ({ readTaxonomyFile: vi.fn(), loadSyntheticEmbeddings: vi.fn(async () => null), getOrganizationsReadStatus: () => ({ degraded: false }) }));
vi.mock('../ai/aiBackends.js', () => ({ computeEmbeddings: vi.fn() }));
S.byPov = vi.fn();
S.list = vi.fn();
vi.mock('../organizations.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../organizations.js')>()),
  organizationsByPov: (...a: unknown[]) => (S.byPov as any)(...a),
  listOrganizations: (...a: unknown[]) => (S.list as any)(...a),
}));

import { createRouter, type Handler } from '../httpKit.js';
import { registerAttributionRoutes } from '../routes/attribution.js';
import { registerRelevantNodesRoutes } from '../routes/relevantNodes.js';
import { registerOrganizationsRoutes } from '../routes/organizations.js';
import { isCampKey } from '../topicCamps.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { createTopicContext, type TopicContext } from '../../../../lib/topic/context.js';

/** The AI pack with its first camp renamed: a different topic whose camps are centrist, safetyist, skeptic. */
function otherTopic(): TopicContext {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as { camps: { key: string; taxonomyFile: string }[] };
  m.camps[0].key = 'centrist'; m.camps[0].taxonomyFile = 'centrist.json';
  return createTopicContext(m as never, { packRoot: 'D:/other' });
}

let currentCalls = 0;
async function call(topic: TopicContext, register: (r: ReturnType<typeof createRouter>, c: ServerCtx) => void, method: string, pattern: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  currentCalls = 0;
  register(createRouter(routes), { topic: { current: async () => { currentCalls++; return topic; }, stats: () => ({}) } } as unknown as ServerCtx);
  const route = routes.find((r) => r.method === method && r.path === pattern)!;
  const req = { url, method, headers: {} } as unknown as IncomingMessage;
  let status = 200; let out: unknown;
  const res = { writableEnded: false, headersSent: false, req, writeHead(s: number) { status = s; this.headersSent = true; }, end(b?: string) { out = b ? JSON.parse(b) : undefined; this.writableEnded = true; }, setHeader() {} } as unknown as ServerResponse;
  await route.handler(req, res, body);
  return { status, body: out };
}
const attribution = (t: TopicContext, body: unknown) => call(t, registerAttributionRoutes, 'POST', '/api/argument-network/attribution', '/api/argument-network/attribution', body);
const relevant = (t: TopicContext, body: unknown) => call(t, registerRelevantNodesRoutes, 'POST', '/api/taxonomy/relevant-nodes', '/api/taxonomy/relevant-nodes', body);
const byPov = (t: TopicContext, pov: string) => call(t, registerOrganizationsRoutes, 'GET', '/api/organizations/by-pov/:pov', `/api/organizations/by-pov/${encodeURIComponent(pov)}`);
const list = (t: TopicContext, qs: string) => call(t, registerOrganizationsRoutes, 'GET', '/api/organizations', `/api/organizations${qs}`);

beforeEach(() => { (S.byPov as any).mockReset().mockResolvedValue([{ id: 'org-1' }]); (S.list as any).mockReset().mockResolvedValue([{ id: 'org-1' }]); });

describe('isCampKey (t/1969 S3)', () => {
  it('is true for the camps the topic declares and false for everything else', () => {
    expect(isCampKey(BUILTIN_AI_CONTEXT, 'skeptic')).toBe(true);
    for (const v of ['situations', 'acc', 'Skeptic', '', undefined, null, 7, {}, ['skeptic']]) expect(isCampKey(BUILTIN_AI_CONTEXT, v)).toBe(false);
  });
  it('is own-key safe: Object.prototype names are not camps', () => {
    for (const v of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(isCampKey(BUILTIN_AI_CONTEXT, v)).toBe(false);
  });
  it('follows the context given: another topic\'s camps', () => {
    const t = otherTopic();
    expect(isCampKey(t, 'centrist')).toBe(true);
    expect(isCampKey(t, 'accelerationist')).toBe(false);
  });
});

describe('POST /api/argument-network/attribution takes its camps from the topic context (t/1969 S3)', () => {
  it('another topic: its camp passes the pov check (the next refusal is the missing claims) and a built-in name it does not declare is refused with THAT topic\'s list', async () => {
    const t = otherTopic();
    const ok = await attribution(t, { pov: 'centrist' });
    expect(ok.status).toBe(400); expect(ok.body.error).toBe('Missing claims (expected array)');
    const no = await attribution(t, { pov: 'accelerationist', claims: [] });
    expect(no.status).toBe(400); expect(no.body.error).toBe('Invalid or missing pov (expected centrist|safetyist|skeptic)');
  });
  it('resolves the context once per request, valid or not', async () => {
    await attribution(otherTopic(), { pov: 'centrist' }); expect(currentCalls).toBe(1);
    await attribution(otherTopic(), { pov: 'nope', claims: [] }); expect(currentCalls).toBe(1);
  });
});

describe('POST /api/taxonomy/relevant-nodes takes its camps from the topic context (t/1969 S3)', () => {
  it('another topic: its camp passes the pov check and a built-in name it does not declare is refused with THAT topic\'s list', async () => {
    const t = otherTopic();
    expect((await relevant(t, { pov: 'centrist' })).body.error).not.toMatch(/Invalid or missing pov/);
    const no = await relevant(t, { pov: 'accelerationist', topic: 't', recentTranscript: [] });
    expect(no.status).toBe(400); expect(no.body.error).toBe('Invalid or missing pov (expected centrist|safetyist|skeptic)');
  });
  it('resolves the context once per request, valid or not', async () => {
    await relevant(otherTopic(), { pov: 'centrist' }); expect(currentCalls).toBe(1);
    await relevant(otherTopic(), { pov: 'nope' }); expect(currentCalls).toBe(1);
  });
});

describe('GET /api/organizations/by-pov/:pov and the ?pov= list filter take their camps from the topic context (t/1969 S3)', () => {
  it('by-pov: another topic\'s camp is answered, a built-in name it does not declare is 400 "Unknown POV camp"', async () => {
    const t = otherTopic();
    const ok = await byPov(t, 'centrist');
    expect(ok.status).toBe(200);
    expect((S.byPov as any).mock.calls[0]).toEqual(['centrist', 'for']);
    const no = await byPov(t, 'accelerationist');
    expect(no.status).toBe(400); expect(no.body.error).toBe('Unknown POV camp: accelerationist');
  });
  it('by-pov resolves the context once per request', async () => {
    await byPov(otherTopic(), 'centrist'); expect(currentCalls).toBe(1);
    await byPov(otherTopic(), 'nope'); expect(currentCalls).toBe(1);
  });
  it('list ?pov=: a camp of the topic is passed to the filter; an unknown name is ignored (null, no filter), as before', async () => {
    const t = otherTopic();
    await list(t, '?pov=centrist');
    expect((S.list as any).mock.calls[0][0]).toMatchObject({ pov: 'centrist' });
    await list(t, '?pov=accelerationist');
    expect((S.list as any).mock.calls[1][0]).toMatchObject({ pov: null });
  });
  it('list resolves the context only when a pov is asked for, and once', async () => {
    await list(otherTopic(), ''); expect(currentCalls).toBe(0);
    await list(otherTopic(), '?pov=centrist'); expect(currentCalls).toBe(1);
    await list(otherTopic(), '?pov='); expect(currentCalls).toBe(0);
  });
  it('list passes the type filter through unchanged', async () => {
    await list(BUILTIN_AI_CONTEXT, '?type=advocacy');
    expect((S.list as any).mock.calls[0][0]).toMatchObject({ type: 'advocacy', pov: null });
  });
});
