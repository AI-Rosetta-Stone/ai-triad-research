// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1954 (platform separation, phase 0, t/1931): response baselines, recorded BEFORE phase 2 replaces the hard-coded camp sets, for
// (1) POST /api/taxonomy/chat-synthetic-statements, which takes the FULL camp name and keys its corpus on the SHORT key
// (accelerationist -> acc, safetyist -> saf, skeptic -> skp), and (2) the analytics engagement tree, which buckets a node event by its
// SHORT camp key (acc, saf, skp, cc) and sends any other pov to tabs.other. Only the expensive edges are mocked.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({
  corpusKeys: [] as string[],
  assembled: [] as string[],
}));

vi.mock('../runtimeConfig.js', () => ({
  getConfig: () => ({ analytics: { retentionDays: 90, SUBJECT_DAILY_CEILING_MS: 30 * 60 * 1000 } }),
}));
vi.mock('../ai/aiBackends.js', async (orig) => ({
  ...(await orig<typeof import('../ai/aiBackends.js')>()),
  computeQueryEmbedding: async () => [1, 0],
}));
vi.mock('../routes/corpusAssemblyCache.js', async (orig) => ({
  ...(await orig<typeof import('../routes/corpusAssemblyCache.js')>()),
  getAssembledCorpus: async (pov: string) => { h.assembled.push(pov); return { nodeEmbeddings: {} }; },
}));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  loadSyntheticCorpus: async (key: string) => { h.corpusKeys.push(key); return { entries: [] }; },
}));
vi.mock('../../../../lib/flight-recorder/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../../lib/flight-recorder/index.js')>()),
  getGlobalRecorder: () => ({ record: () => {} }),
}));

import { createRouter, type Handler } from '../httpKit.js';
import { registerTaxonomyRoutes } from '../routes/taxonomy.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { engagementCampSet } from '../topicCamps.js';
import * as analytics from '../community/analytics.js';
import type { AnalyticsEvent } from '../community/analytics.js';

const routes: Array<{ method: string; path: string; handler: Handler }> = [];
registerTaxonomyRoutes(createRouter(routes), { topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);
const handler = routes.find((r) => r.method === 'POST' && r.path === '/api/taxonomy/chat-synthetic-statements')!.handler;

async function post(body: unknown): Promise<{ status: number; body: any }> {
  const out: { status?: number; text?: string } = {};
  const res = { writeHead: (s: number) => { out.status = s; }, end: (t?: string) => { out.text = t; }, setHeader: () => {}, writableEnded: false, headersSent: false } as unknown as ServerResponse;
  const req = { url: '/api/taxonomy/chat-synthetic-statements', headers: {}, method: 'POST' } as unknown as IncomingMessage;
  await handler(req, res, body);
  return { status: out.status ?? 200, body: out.text ? JSON.parse(out.text) : undefined };
}

beforeEach(() => { h.corpusKeys.length = 0; h.assembled.length = 0; });

const CAMP_MESSAGE = 'Invalid or missing pov (expected accelerationist|safetyist|skeptic)';

describe('t/1954: POST /api/taxonomy/chat-synthetic-statements takes the full camp name', () => {
  it.each(['acc', 'saf', 'skp', 'cc', 'situations', 'cross-cutting', 'Skeptic', '', 7, null, undefined])('refuses pov %j with 400 and the camp list', async (pov) => {
    const r = await post({ pov, queryText: 'x', nodeIds: [] });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(CAMP_MESSAGE);
    expect(h.corpusKeys).toEqual([]);
  });
  it.each([['accelerationist', 'acc'], ['safetyist', 'saf'], ['skeptic', 'skp']])('%s reads the synthetic corpus under the short key %s', async (pov, key) => {
    const r = await post({ pov, queryText: 'x', nodeIds: ['n-1'] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ 'n-1': null });
    expect(h.corpusKeys).toEqual([key]);
    expect(h.assembled).toEqual([pov]);
  });
});

// ── analytics ──
function nodeEvent(pov: string): AnalyticsEvent {
  return {
    user: 'alice', session_id: 's1', timestamp: '2026-08-10T10:00:00Z', event_type: 'view.dwell', category: 'taxonomy', duration_ms: 5000,
    detail: { subject_type: 'node', subject_id: `${pov}-bel-001`, pov, cat: 'bel', engaged: true, capped: false },
  };
}
async function engagement(pov: string) {
  const os = await import('os'); const fs = await import('fs'); const path = await import('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camp-eng-'));
  try {
    await analytics.initAnalytics(dir);
    await analytics.appendEvents([nodeEvent(pov)]);
    return (await analytics.queryEngagement('2026-08-10', '2026-08-10', engagementCampSet(BUILTIN_AI_CONTEXT))).aggregate;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

describe('t/1954: the engagement tree buckets a node event by its short camp key', () => {
  it.each(['acc', 'saf', 'skp', 'cc'])('pov %s is a camp of its own, with the category under it', async (pov) => {
    const agg = await engagement(pov);
    expect(Object.keys(agg.camps)).toEqual([pov]);
    expect(agg.camps[pov].visits).toBe(1);
    expect(Object.keys(agg.camps[pov].categories)).toEqual([`${pov}-bel`]);
    expect(agg.tabs['other']).toBeUndefined();
  });
  it.each(['accelerationist', 'safetyist', 'skeptic', 'situations', 'ACC', 'xyz'])('pov %s is NOT a camp: it is counted under tabs.other', async (pov) => {
    const agg = await engagement(pov);
    expect(agg.camps).toEqual({});
    expect(agg.tabs['other'].visits).toBe(1);
  });
});
