// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2868 (ruling t/2868#4): GET /api/topic/page-copy serves a wording slot only when the registry marks it `pageCopy: true` (t/2869); never because it is merely `promptInput: false`.

import { describe, it, expect } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { createRouter, type Handler } from '../httpKit.js';
import { registerTopicRoutes } from '../routes/topic.js';
import { pageCopySlots } from '../routes/topicPageCopy.js';
import type { ServerCtx } from '../routes/context.js';
import { WORDING_SLOTS } from '../../../../lib/topic/wording.js';
import { ActionableError } from '../../../../lib/debate/errors.js';

/** A topic whose wording holds EVERY registry slot, each with a sentinel naming the slot, so a slot that leaks is visible by its text. */
const sentinel = (id: string): string => `SLOT-TEXT-${id}`;
const fullTopic = (id = 'energy-policy') => ({ id, wording: (slot: string) => sentinel(slot) }) as unknown as Parameters<typeof pageCopySlots>[0] & { id: string };

describe('pageCopySlots (t/2868)', () => {
  it('serves exactly the slots the registry marks pageCopy, and no other slot text', () => {
    const out = pageCopySlots(fullTopic());
    const marked = WORDING_SLOTS.filter((s) => s.pageCopy === true && s.promptInput === false).map((s) => s.id).sort();
    expect(marked.length).toBeGreaterThan(0);
    expect(Object.keys(out).sort()).toEqual(marked);
    const text = JSON.stringify(out);
    for (const s of WORDING_SLOTS) if (s.pageCopy !== true) expect(text).not.toContain(sentinel(s.id));
  });

  it('no prompt slot is served, and steelmanVocabulary (promptInput false, not page copy) is a withheld case', () => {
    const out = pageCopySlots(fullTopic());
    for (const s of WORDING_SLOTS.filter((x) => x.promptInput)) expect(out).not.toHaveProperty(s.id);
    expect(WORDING_SLOTS.find((s) => s.id === 'steelmanVocabulary')?.promptInput).toBe(false); // it IS promptInput:false, and still withheld
    expect(out).not.toHaveProperty('steelmanVocabulary');
  });

  it('a slot the pack does not hold is absent, not null', () => {
    const out = pageCopySlots({ wording: (slot: string) => (slot === 'explainerExamples' ? { x: 'y' } : undefined) } as unknown as Parameters<typeof pageCopySlots>[0]);
    expect(out).toEqual({ explainerExamples: { x: 'y' } });
  });

  it('RED ARM: the answer follows the registry mark: clear it on one slot and that slot is withheld, mark another and it is served', () => {
    const base = WORDING_SLOTS.map((s) => ({ id: s.id as string, pageCopy: s.pageCopy, promptInput: s.promptInput }));
    const without = base.map((s) => (s.id === 'explainerExamples' ? { id: s.id, promptInput: s.promptInput } : s));
    expect(pageCopySlots(fullTopic(), without)).not.toHaveProperty('explainerExamples');
    const withExtra = base.map((s) => (s.id === 'steelmanVocabulary' ? { id: s.id, pageCopy: true as const, promptInput: s.promptInput } : s));
    expect(pageCopySlots(fullTopic(), withExtra)).toHaveProperty('steelmanVocabulary');
  });

  it('both marks are needed: pageCopy true on a slot that is not promptInput false, or promptInput missing, is withheld (PA t/2868#7)', () => {
    const regs = [{ id: 'explainerExamples', pageCopy: true as const, promptInput: true }, { id: 'perspectiveProfiles', pageCopy: true as const }, { id: 'cruxExamples', pageCopy: true as const, promptInput: false }];
    expect(Object.keys(pageCopySlots(fullTopic(), regs))).toEqual(['cruxExamples']);
  });

  it('a mark that is not exactly true serves nothing (fail closed)', () => {
    const bad = [{ id: 'explainerExamples', pageCopy: 'yes' as unknown as true, promptInput: false }, { id: 'perspectiveProfiles', pageCopy: 1 as unknown as true, promptInput: false }];
    expect(pageCopySlots(fullTopic(), bad)).toEqual({});
  });
});

interface Out { status: number; headers: Record<string, string>; body: unknown }
async function call(request: () => Promise<unknown>, open: boolean): Promise<Out> {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: 'ai-policy',
    topic: { forRequest: request, current: async () => { throw new Error('page-copy must read forRequest(), never current()'); }, registry: { has: () => true, forTopic: () => ({ anonymousReading: open === true }) } },
    topicTools: () => 'all',
  } as unknown as ServerCtx;
  registerTopicRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === '/api/topic/page-copy')!;
  const out: Out = { status: 200, headers: {}, body: undefined };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; },
    writeHead(s: number, h?: Record<string, string>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(h ?? {})) out.headers[k.toLowerCase()] = v; },
    end(b?: string) { out.body = b ? JSON.parse(b) : undefined; this.writableEnded = true; },
  } as unknown as ServerResponse;
  await route.handler({ url: '/api/topic/page-copy', method: 'GET', headers: {} } as IncomingMessage, res, undefined);
  return out;
}

describe('GET /api/topic/page-copy (t/2868)', () => {
  it('answers { id, slots } of the REQUEST topic, cacheable for an open topic', async () => {
    const out = await call(async () => fullTopic(), true);
    expect(out.status).toBe(200);
    const body = out.body as { id: string; slots: Record<string, unknown> };
    expect(Object.keys(body).sort()).toEqual(['id', 'slots']);
    expect(body.id).toBe('energy-policy');
    expect(Object.keys(body.slots).sort()).toEqual(WORDING_SLOTS.filter((s) => s.pageCopy === true && s.promptInput === false).map((s) => s.id).sort());
    expect(out.headers['cache-control']).toBe('public, max-age=60');
  });

  it('a topic that is not open to anonymous readers is private, no-store', async () => {
    expect((await call(async () => fullTopic(), false)).headers['cache-control']).toBe('private, no-store');
  });

  it('a topic that cannot be loaded answers its refusal with no slot text, never the AI copy', async () => {
    const unavailable = new ActionableError({ goal: 'g', problem: 'This topic is not available right now', location: 'l', nextSteps: ['n'], code: 'topic_unavailable', httpStatus: 503 });
    const out = await call(async () => { throw unavailable; }, true);
    expect(out.status).toBe(503);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(out.body)).not.toContain('SLOT-TEXT');
  });
});
