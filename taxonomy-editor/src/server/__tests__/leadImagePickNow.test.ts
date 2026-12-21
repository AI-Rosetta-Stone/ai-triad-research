// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2380 (t/2296 item 1): the owner asks for the lead image pick and WAITS for it. `pickNow` shares the hosted trigger's guards, limits and write; the route answers it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const logWarn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), log: { server: { warn: logWarn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, api: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, security: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));

import { createLeadImageTrigger, type LeadImageTriggerDeps } from '../leadImageTrigger.js';
import { createRouter, type Handler } from '../httpKit.js';
import { registerLeadImageRoutes } from '../routes/leadImage.js';
import { runWithUser } from '../security/userContext.js';
import type { ServerCtx } from '../routes/context.js';

const SYNTH = { speaker: 'system', type: 'concluding', metadata: { synthesis: { cruxes: ['c'] } } };
const dueDebate = (over: Record<string, unknown> = {}) => ({ id: 'd1', title: 'STORED TITLE', topic: { final: 'topic final' }, transcript: [SYNTH], _saveVersion: 4, ...over });
const IMAGE = { source: 'openverse', sha256: 'a'.repeat(64) };
const ATTEMPT = { at: 't', outcome: 'stored' };
const OK_RESULT = { lead_image: IMAGE, attempt: ATTEMPT } as never;

function rig(over: Partial<LeadImageTriggerDeps> = {}) {
  const stored = { value: dueDebate() as Record<string, unknown> | null };
  const saved: Array<{ fields: Record<string, unknown>; version: number }> = [];
  const pick = vi.fn(async () => OK_RESULT);
  const deps: LeadImageTriggerDeps = {
    enabled: () => true, isAnonymous: () => false, userId: () => 'alice',
    loadStored: async () => (stored.value === null ? null : { ...stored.value }),
    allow: () => true, fetch: async () => ({ ok: false, reason: 'unused' }), storeFor: () => ({ write: async () => undefined }),
    pick: pick as never,
    saveFields: async (_id, fields, version) => { saved.push({ fields, version }); },
    warn: () => undefined,
    ...over,
  };
  return { deps, saved, pick, stored };
}

beforeEach(() => { logWarn.mockClear(); });

describe('pickNow (t/2380)', () => {
  it('a due pick runs, is stored through the trusted write at the stored version, and its record is the answer', async () => {
    const r = rig(); const out = await createLeadImageTrigger(r.deps).pickNow('d1');
    expect(out).toEqual({ kind: 'answer', answer: { lead_image: IMAGE, lead_image_attempt: ATTEMPT } });
    expect(r.pick).toHaveBeenCalledTimes(1);
    expect(r.pick.mock.calls[0][1]).toEqual({ debateId: 'd1', title: 'STORED TITLE' }); // the STORED title, never a request field
    expect(r.saved).toEqual([{ fields: { lead_image: IMAGE, lead_image_attempt: ATTEMPT }, version: 4 }]);
  });

  it('is idempotent: a debate that already carries a record answers that stored state and runs no pick', async () => {
    for (const present of [{ lead_image: IMAGE, lead_image_attempt: ATTEMPT }, { lead_image_attempt: { at: 't', outcome: 'no-match' } }]) {
      const r = rig(); r.stored.value = dueDebate(present);
      const out = await createLeadImageTrigger(r.deps).pickNow('d1');
      expect(out).toEqual({ kind: 'answer', answer: present });
      expect(r.pick).not.toHaveBeenCalled(); expect(r.saved).toHaveLength(0);
    }
  });

  it('a stored record that holds the image alone is answered as it is, with no invented attempt', async () => {
    const r = rig(); r.stored.value = dueDebate({ lead_image: IMAGE });
    expect(await createLeadImageTrigger(r.deps).pickNow('d1')).toEqual({ kind: 'answer', answer: { lead_image: IMAGE } });
  });

  it('the answer carries only the two server-owned fields, never the rest of the stored debate', async () => {
    const r = rig(); r.stored.value = dueDebate({ lead_image_attempt: ATTEMPT, secretNote: 'x', transcript: [SYNTH] });
    const out = await createLeadImageTrigger(r.deps).pickNow('d1');
    expect(Object.keys((out as { answer: object }).answer).sort()).toEqual(['lead_image_attempt']);
  });

  it('a debate with no synthesis yet is not due: nothing is charged, picked or written', async () => {
    const allow = vi.fn(() => true); const r = rig({ allow }); r.stored.value = dueDebate({ transcript: [] });
    expect(await createLeadImageTrigger(r.deps).pickNow('d1')).toEqual({ kind: 'not_due' });
    expect(allow).not.toHaveBeenCalled(); expect(r.pick).not.toHaveBeenCalled();
  });

  it('refuses without picking: unknown debate, anonymous, a local deployment, an unsafe id', async () => {
    const r = rig(); r.stored.value = null;
    expect(await createLeadImageTrigger(r.deps).pickNow('d1')).toEqual({ kind: 'not_found' });
    expect(await createLeadImageTrigger(rig({ isAnonymous: () => true }).deps).pickNow('d1')).toEqual({ kind: 'unavailable' });
    expect(await createLeadImageTrigger(rig({ enabled: () => false }).deps).pickNow('d1')).toEqual({ kind: 'unavailable' });
    expect(await createLeadImageTrigger(rig().deps).pickNow('../x')).toEqual({ kind: 'unavailable' });
  });

  it('is charged to the per-user limit only when due, and a refusal runs no pick', async () => {
    const r = rig({ allow: () => false });
    expect(await createLeadImageTrigger(r.deps).pickNow('d1')).toEqual({ kind: 'limited' });
    expect(r.pick).not.toHaveBeenCalled(); expect(r.saved).toHaveLength(0);
  });

  it('shares the site-wide concurrency cap and the one-in-flight rule with the live trigger', async () => {
    let release: (v: never) => void = () => undefined;
    const r = rig(); r.pick.mockImplementation(() => new Promise((res) => { release = res as never; }));
    const t = createLeadImageTrigger({ ...r.deps, maxConcurrent: 1 });
    const first = t.pickNow('d1');
    await new Promise<void>((res) => setImmediate(res));
    expect(await t.pickNow('d1')).toEqual({ kind: 'busy' });   // the same user and debate
    expect(await t.pickNow('d2')).toEqual({ kind: 'limited' }); // another debate: the site cap of 1
    t.after('d1'); expect(r.pick).toHaveBeenCalledTimes(1);      // the live trigger sees the same slot
    release(OK_RESULT); expect((await first).kind).toBe('answer');
    expect(t.inFlight()).toBe(0);
  });

  it('a pick whose record cannot be stored is a failure, and nothing throws', async () => {
    const r = rig({ saveFields: async () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); } });
    expect(await createLeadImageTrigger(r.deps).pickNow('d1')).toEqual({ kind: 'failed' });
  });

  it('a lost race answers the other writer\'s record, not ours', async () => {
    const r = rig(); const other = { lead_image_attempt: { at: 't2', outcome: 'no-match' } };
    let reads = 0;
    r.deps.loadStored = async () => { reads++; return reads === 1 ? dueDebate() : dueDebate(other); };
    const out = await createLeadImageTrigger(r.deps).pickNow('d1');
    expect(out).toEqual({ kind: 'answer', answer: other });
    expect(r.saved).toHaveLength(0);
  });
});

describe('POST /api/debates/:id/lead-image/pick (t/2380)', () => {
  function call(pickNow: (id: string) => Promise<unknown>, anonymous = false): Promise<{ status: number; body: unknown }> {
    const routes: Array<{ method: string; path: string; handler: Handler }> = [];
    registerLeadImageRoutes(createRouter(routes), { leadImage: { pickNow, after: () => undefined, inFlight: () => 0 } } as unknown as ServerCtx);
    const route = routes.find((x) => x.method === 'POST' && x.path === '/api/debates/:id/lead-image/pick');
    expect(route).toBeDefined();
    const out = { status: 0, body: undefined as unknown };
    const res = {
      writableEnded: false, headersSent: false, setHeader() { /* none */ },
      writeHead(s: number) { out.status = s; this.headersSent = true; },
      end(b?: string) { out.body = b ? JSON.parse(b) : undefined; this.writableEnded = true; },
    } as unknown as ServerResponse;
    const user = anonymous
      ? { principalName: '_local', idp: '', storageUserId: 'anon-0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11', isAnonymous: true, anonymousSessionId: '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11' }
      : { principalName: 'alice@example.com', idp: 'google', storageUserId: 'alice', isAnonymous: false };
    return runWithUser(user as never, async () => { await route!.handler({ url: '/api/debates/d1/lead-image/pick', method: 'POST', headers: {} } as IncomingMessage, res, undefined); return out; });
  }

  it('answers the record of the pick', async () => {
    const out = await call(async () => ({ kind: 'answer', answer: { lead_image: IMAGE, lead_image_attempt: ATTEMPT } }));
    expect(out.status).toBe(200); expect(out.body).toEqual({ lead_image: IMAGE, lead_image_attempt: ATTEMPT });
  });
  it('answers null (200) when no pick is due yet, and when the same pick is already running (the second caller is a no-op)', async () => {
    for (const kind of ['not_due', 'busy']) {
      const out = await call(async () => ({ kind }));
      expect(out.status).toBe(200); expect(out.body).toBeNull();
    }
  });
  it('maps each refusal to its status without asking the trigger when anonymous', async () => {
    expect((await call(async () => ({ kind: 'not_found' }))).status).toBe(404);
    expect((await call(async () => ({ kind: 'unavailable' }))).status).toBe(404);
    expect((await call(async () => ({ kind: 'limited' }))).status).toBe(429);
    expect((await call(async () => ({ kind: 'failed' }))).status).toBe(500);
    const asked = vi.fn(async () => ({ kind: 'answer', answer: { lead_image_attempt: ATTEMPT } }));
    expect((await call(asked, true)).status).toBe(401);
    expect(asked).not.toHaveBeenCalled();
  });
});
