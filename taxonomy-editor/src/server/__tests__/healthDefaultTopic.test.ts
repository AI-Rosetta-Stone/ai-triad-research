// @vitest-environment node
// t/1969 S7 (Security t/1969#50): the public GET /health carries ONE boolean for the default topic running on the built-in manifest, read from the loader's recorded
// state only; the exact key set is pinned so a later change cannot add text or another topic by accident.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({
  hasApiKey: vi.fn(async (_backend: string) => true),
  freePoolKeys: 0,
}));

vi.mock('../community/community.js', () => ({ isAdmin: () => false, getAdminUsers: vi.fn(() => []) }));
vi.mock('../storage/nodeSourceIndex.js', () => ({ getNodeSourceIndexStatus: vi.fn(() => null) }));
vi.mock('../eventLoopMonitor.js', () => ({ getLastEventLoopSample: vi.fn(() => null) }));
vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.js')>();
  return { ...actual, hasApiKey: (backend: string) => h.hasApiKey(backend) };
});
vi.mock('../ai/proxyTiers.js', () => ({
  parseFreeTierKeys: vi.fn(() => []),
  freeTierKeyCount: () => h.freePoolKeys,
  scaledFreeTierRpm: vi.fn(() => 10),
}));
vi.mock('../runtimeConfig.js', () => ({ getConfig: vi.fn(() => ({ tiers: { free: { tokensPerDay: 1_000_000 } } })) }));
vi.mock('../readOnlyGuard.js', () => ({ getReadOnlyPrincipalEntries: vi.fn(() => new Set()) }));
vi.mock('../logger.js', () => ({
  log: { server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, api: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } },
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { runWithUser } from '../security/userContext.js';
import { createRouter } from '../httpKit.js';
import { registerMetaRoutes } from '../routes/meta.js';
import type { ServerCtx } from '../routes/context.js';
import { topicDegradation, defaultTopicDegraded } from '../topicDegradation.js';

/** The public /health keys with the fakes of this file (the shared-overlay drain fields appear only while draining). A new key must be added here on purpose: no text and no other topic by accident. */
const KEYS: string[] = ['ai', 'anonSessionSigning', 'blobBackend', 'buildSha', 'chatReplyParse', 'defaultTopicOnBuiltIn', 'entityRegistryDegraded', 'eventLoopLagMs', 'freePoolBudget', 'githubCircuitOpen', 'githubRateLimitObservedAt', 'githubRateLimitRemaining', 'githubRateLimitResetsAt', 'groundingFallbacks', 'heap', 'identityAllowlistUnreachable', 'nodeSourceIndexComplete', 'nodeSourceIndexEmpty', 'nodeSourceIndexEntryCount', 'organizationsRegistryDegraded', 'publicProjectionLookupFailures', 'sourcesRepo', 'status', 'unparseableClientIpCount'];

const ANON = { principalName: '_local', idp: '', storageUserId: 'anon-0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11', stableId: undefined, isAnonymous: true, anonymousSessionId: '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11' };
const ALICE = { principalName: 'alice', idp: 'github', storageUserId: 'alice', stableId: 'github:1', isAnonymous: false };

let currentStats: Record<string, Record<string, Record<string, unknown>>> = {};
let loads = 0;
function healthHandler(): (req: IncomingMessage, res: ServerResponse) => unknown {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => unknown }> = [];
  const fakeCtx = {
    topic: { stats: () => currentStats, current: async () => { loads++; throw new Error('/health must not load a context'); }, forTopic: async () => { loads++; throw new Error('/health must not load a context'); } }, defaultTopicId: 'ai-policy',
    serverRecorder: { buffer: { count: 0, retained: 0, capacity: 0 } },
    serverVersion: 'test', serverStartTime: new Date().toISOString(),
    getGithubBackend: () => null,
  } as unknown as ServerCtx;
  registerMetaRoutes(createRouter(routes as never) as never, fakeCtx);
  return routes.find(r => r.method === 'GET' && r.path === '/health')!.handler as never;
}

function fakeRes() {
  const r = { statusCode: 200, body: '' as string, writableEnded: false, headersSent: false };
  return Object.assign(r, {
    writeHead(code: number) { r.statusCode = code; r.headersSent = true; return r; },
    setHeader() { return r; },
    end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; },
    write() { return true; },
    on() { return r; },
  }) as unknown as ServerResponse & { statusCode: number; body: string };
}

async function probe(ctx: typeof ANON | typeof ALICE): Promise<Record<string, unknown>> {
  const res = fakeRes();
  await runWithUser(ctx, () => healthHandler()({ method: 'GET', url: '/health', headers: {} } as IncomingMessage, res as unknown as ServerResponse));
  return JSON.parse((res as unknown as { body: string }).body) as Record<string, unknown>;
}

beforeEach(() => { h.hasApiKey.mockReset().mockResolvedValue(true); h.freePoolKeys = 0; currentStats = {}; loads = 0; });

const ok = { reads: 3, fallbacks: 0, failures: 0, lastGoodAgeMs: 10, degraded: null };
const bad = { reads: 3, fallbacks: 3, failures: 3, lastGoodAgeMs: null, degraded: { kind: 'invalid', code: 'topic_manifest_invalid', reason: 'SECRET-PATH D:/data/topic.json line 4' } };

describe('topicDegradation and defaultTopicDegraded (pure)', () => {
  it('a topic with no degraded ref is null; a degraded ref gives only its kind and code', () => {
    expect(topicDegradation({ 'ai-policy': { 'D:/r': { ref: ok } } }, 'ai-policy')).toBeNull();
    expect(topicDegradation({ 'ai-policy': { 'D:/r': { ref: bad } } }, 'ai-policy')).toEqual({ kind: 'invalid', code: 'topic_manifest_invalid' });
    expect(topicDegradation({}, 'ai-policy')).toBeNull();
  });
  it('the boolean is about the default topic only', () => {
    expect(defaultTopicDegraded({ energy: { 'D:/r': { ref: bad } } } as never, 'ai-policy')).toBe(false);
    expect(defaultTopicDegraded({ 'ai-policy': { 'D:/r': { a: ok, b: bad } } } as never, 'ai-policy')).toBe(true);
  });
});

describe('GET /health: defaultTopicOnBuiltIn', () => {
  it('is false when the manifest is valid and absent-state, true when the default topic is degraded, and false when only another topic is', async () => {
    expect((await probe(ANON)).defaultTopicOnBuiltIn).toBe(false);
    currentStats = { 'ai-policy': { 'D:/r': { ref: ok } } };
    expect((await probe(ANON)).defaultTopicOnBuiltIn).toBe(false);
    currentStats = { energy: { 'D:/r': { ref: bad } } };
    expect((await probe(ANON)).defaultTopicOnBuiltIn).toBe(false);
    currentStats = { 'ai-policy': { 'D:/r': { ref: bad } } };
    expect((await probe(ANON)).defaultTopicOnBuiltIn).toBe(true);
  });

  it('is a boolean only: no text, no kind, no code, no id, no path leaves /health, and it is read from recorded state (no context is loaded)', async () => {
    currentStats = { 'ai-policy': { 'D:/r': { ref: bad } }, energy: { 'D:/r': { ref: bad } } };
    const res = fakeRes();
    await runWithUser(ANON, () => healthHandler()({ method: 'GET', url: '/health', headers: {} } as IncomingMessage, res as unknown as ServerResponse));
    const text = (res as unknown as { body: string }).body;
    for (const leaked of ['SECRET-PATH', 'topic_manifest_invalid', 'topic.json', 'energy', 'D:/']) expect(text).not.toContain(leaked);
    expect(typeof (JSON.parse(text) as Record<string, unknown>).defaultTopicOnBuiltIn).toBe('boolean');
    expect(loads).toBe(0);
  });

  it('the exact top-level key set of the public /health is pinned', async () => {
    const keys = Object.keys(await probe(ANON)).sort();
    expect(keys).toEqual(KEYS);
  });
});
