// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2279: the REAL collaborators of the hosted trigger: what it hands the pick (the guarded fetch, the store), the limit, the write, and when it is off.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  local: false, anonymous: false, userId: 'alice',
  stored: null as Record<string, unknown> | null,
  rateAllowed: true,
  rateCalls: [] as unknown[][],
  saveCalls: [] as unknown[][],
  storeCalls: [] as unknown[][],
  fetchCalls: [] as unknown[][],
  pickCalls: [] as unknown[][],
  pickImpl: null as null | ((deps: { fetch: (u: string, o: unknown) => Promise<unknown>; store: { write: (k: string, b: Uint8Array, meta: unknown) => Promise<void> } }) => Promise<unknown>),
}));

vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../config.js', () => ({ isLocalDeployment: () => m.local }));
vi.mock('../security/userContext.js', () => ({ isAnonymousUser: () => m.anonymous, getStorageUserId: () => m.userId }));
vi.mock('../security/rateLimiter.js', () => ({ checkRate: (...a: unknown[]) => { m.rateCalls.push(a); return { allowed: m.rateAllowed, retryAfterMs: 1 }; } }));
vi.mock('../storage/fileIO.js', () => ({
  loadDebateSession: async () => { if (m.stored === null) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' }); return m.stored; },
  saveServerOwnedFields: async (...a: unknown[]) => { m.saveCalls.push(a); },
}));
vi.mock('../storage/debateLeadImage.js', () => ({ storeOwnDebateLeadImage: async (...a: unknown[]) => { m.storeCalls.push(a); return { blob_key: 'k', sha256: 's', bytes: 1 }; } }));
vi.mock('../../../../lib/url-fetch/fetchUrlForPrompt.js', () => ({ fetchUrlForPromptBinary: async (...a: unknown[]) => { m.fetchCalls.push(a); return { ok: true, bytes: Uint8Array.from([1]), contentType: 'image/jpeg', finalUrl: 'https://api.openverse.org/v1' }; } }));
vi.mock('../../../../lib/debate/leadImagePickWithPhrases.js', () => ({
  pickLeadImageWithPhrases: async (deps: never, input: unknown) => {
    m.pickCalls.push([input]);
    return m.pickImpl ? m.pickImpl(deps) : { lead_image: { source: 'openverse' }, attempt: { at: 't', outcome: 'stored' }, searches: 1 };
  },
}));
// The phrase call's model, prices and budget are tested in leadImageQueryPick.test.ts; here the plan resolves to NO model, so no budget is touched and the pick runs the title cascade alone.
vi.mock('../ai/leadImageQueryPhrasing.js', () => ({ planLeadImageQuery: () => ({ model: undefined, pricing: undefined, maxTokens: 256, estimateMicroUsd: null }), buildPhraseCallDeps: () => ({}) }));

import fs from 'fs';
import path from 'path';
import { createHostedLeadImageTrigger, LEAD_IMAGE_PICKS_PER_USER_PER_HOUR, LEAD_IMAGE_MAX_CONCURRENT_PICKS } from '../leadImageTriggerHosted.js';

const hostedSrc = fs.readFileSync(path.resolve(__dirname, '../leadImageTriggerHosted.ts'), 'utf-8');

const SYNTH = { speaker: 'system', type: 'concluding', metadata: { synthesis: { cruxes: ['c'] } } };
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise<void>((r) => setImmediate(r)); };

beforeEach(() => {
  m.local = false; m.anonymous = false; m.userId = 'alice'; m.rateAllowed = true; m.pickImpl = null;
  m.stored = { id: 'd1', title: 'AI policy debate', transcript: [SYNTH], _saveVersion: 7 };
  for (const a of [m.rateCalls, m.saveCalls, m.storeCalls, m.fetchCalls, m.pickCalls]) a.length = 0;
});

describe('createHostedLeadImageTrigger', () => {
  it('a due pick on a hosted deployment runs and is saved at the stored version through the trusted write of the server-owned fields', async () => {
    createHostedLeadImageTrigger().after('d1'); await flush();
    expect(m.pickCalls).toEqual([[{ debateId: 'd1', title: 'AI policy debate' }]]);
    expect(m.saveCalls).toHaveLength(1);
    const [debateId, fields, expectedVersion] = m.saveCalls[0] as [string, Record<string, unknown>, number];
    expect(debateId).toBe('d1');
    expect(fields).toEqual({ lead_image: { source: 'openverse' }, lead_image_attempt: { at: 't', outcome: 'stored' } }); // only the two fields, never the whole debate
    expect(expectedVersion).toBe(7);
  });

  it('is off on a local deployment (the desktop app picks in its own main process)', async () => {
    m.local = true;
    createHostedLeadImageTrigger().after('d1'); await flush();
    expect(m.pickCalls).toHaveLength(0);
  });

  it('is off for an anonymous session', async () => {
    m.anonymous = true;
    createHostedLeadImageTrigger().after('d1'); await flush();
    expect(m.pickCalls).toHaveLength(0);
  });

  it('charges the per-user limit with the storage user: 10 an hour', async () => {
    createHostedLeadImageTrigger().after('d1'); await flush();
    expect(LEAD_IMAGE_PICKS_PER_USER_PER_HOUR).toBe(10);
    expect(m.rateCalls).toEqual([['lead-image-pick:alice', 10, 3_600_000]]);
  });

  it('the hosted trigger carries the site-wide cap on concurrent picks (t/2286 item 4)', () => {
    expect(LEAD_IMAGE_MAX_CONCURRENT_PICKS).toBe(4);
    expect(hostedSrc).toMatch(/maxConcurrent: LEAD_IMAGE_MAX_CONCURRENT_PICKS/);
  });

  it('over the limit, nothing is picked', async () => {
    m.rateAllowed = false;
    createHostedLeadImageTrigger().after('d1'); await flush();
    expect(m.pickCalls).toHaveLength(0);
  });

  it('a debate that is not stored is not picked for', async () => {
    m.stored = null;
    createHostedLeadImageTrigger().after('d1'); await flush();
    expect(m.pickCalls).toHaveLength(0);
  });

  it('the fetch handed to the pick is the SSRF-guarded one, with the pick\'s own cap and timeout', async () => {
    m.pickImpl = async (deps) => { await deps.fetch('https://api.openverse.org/v1/images/?q=ai', { maxBytes: 262144, timeoutMs: 5000 }); return { attempt: { at: 't', outcome: 'no-match' } }; };
    createHostedLeadImageTrigger().after('d1'); await flush();
    expect(m.fetchCalls).toEqual([['https://api.openverse.org/v1/images/?q=ai', { maxBytes: 262144, timeoutMs: 5000 }]]);
  });

  it('the store handed to the pick writes the image beside THIS debate (ServerStorage\'s write, the blob key is rebuilt there)', async () => {
    m.pickImpl = async (deps) => { await deps.store.write('ignored-key', Uint8Array.from([9]), { contentType: 'image/png', width: 800, height: 500 }); return { attempt: { at: 't', outcome: 'stored' } }; };
    createHostedLeadImageTrigger().after('d1'); await flush();
    expect(m.storeCalls).toEqual([['d1', { bytes: Uint8Array.from([9]), contentType: 'image/png', width: 800, height: 500 }]]);
  });
});
