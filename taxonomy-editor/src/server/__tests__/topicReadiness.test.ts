// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2163 Phase 6 D2: per-topic readiness. One topic's failure never touches another; the default topic is today's singleton.

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  createTopicReadiness, backoffDelayMs, topicIsReadyForRequest, BACKOFF_BASE_MS, BACKOFF_CAP_MS,
  TOPIC_UNAVAILABLE_BODY, TOPIC_RETRY_AFTER_SECONDS, refuseTopicUnavailable, type TopicReadyState,
} from '../topicReadiness.js';
import { log } from '../logger.js';
import type { SiteTopic } from '../../../../lib/topic/siteTopics.js';

const topic = (id: string): SiteTopic => ({ id, dataRoot: `/data/${id}`, stateRoot: `/state/${id}`, anonymousReading: false, derived: 'required' });
const TOPICS = [topic('ai-policy'), topic('energy'), topic('solar-power')];

function make(overrides: Partial<Parameters<typeof createTopicReadiness>[0]> = {}) {
  let def: { state: TopicReadyState; reason?: string } = { state: 'ready' };
  let t = 1_000_000;
  const reg = createTopicReadiness({
    topics: TOPICS, defaultId: 'ai-policy', readDefault: () => def, now: () => t, random: () => 1, ...overrides,
  });
  return { reg, setDefault: (d: { state: TopicReadyState; reason?: string }) => { def = d; }, advance: (ms: number) => { t += ms; } };
}

describe('the default topic is the existing singleton', () => {
  it('reads whatever the default readiness getter says, for every state', () => {
    const { reg, setDefault } = make();
    for (const d of [{ state: 'validating' as const }, { state: 'ready' as const }, { state: 'failed' as const, reason: 'x' }]) {
      setDefault(d);
      // The default's raw reason text becomes a code from the closed list; the state is passed through.
      expect(reg.get('ai-policy')).toMatchObject({ state: d.state, ...(d.reason === undefined ? {} : { reason: 'unknown' }) });
    }
  });
  it('is never built or gated by the registry', async () => {
    const validate = vi.fn();
    const { reg, setDefault } = make({ validate });
    setDefault({ state: 'failed', reason: 'down' });
    await reg.ensure('ai-policy');
    expect(validate).not.toHaveBeenCalled();
    expect(await topicIsReadyForRequest(reg, 'ai-policy', 'ai-policy')).toBe(true);
  });
});

describe('a non-default topic', () => {
  it('starts validating, becomes ready after one successful validation', async () => {
    const validate = vi.fn().mockResolvedValue(undefined);
    const { reg } = make({ validate });
    expect(reg.get('energy')?.state).toBe('validating');
    await reg.ensure('energy');
    expect(reg.get('energy')?.state).toBe('ready');
    expect(validate).toHaveBeenCalledWith(TOPICS[1]);
  });
  it('a ready topic is not validated again', async () => {
    const validate = vi.fn().mockResolvedValue(undefined);
    const { reg } = make({ validate });
    await reg.ensure('energy');
    await reg.ensure('energy');
    await reg.ensure('energy');
    expect(validate).toHaveBeenCalledTimes(1);
  });
  it('is never ready when no validator is wired (fail closed)', async () => {
    const { reg } = make();
    await reg.ensure('energy');
    expect(reg.get('energy')?.state).toBe('failed');
    expect(reg.get('energy')?.reason).toBe('unknown');
    expect(await topicIsReadyForRequest(reg, 'energy', 'ai-policy')).toBe(false);
  });
  it('one topic failing leaves the default and the other topic serving', async () => {
    const validate = vi.fn(async (tp: SiteTopic) => { if (tp.id === 'energy') throw new Error('manifest invalid'); });
    const { reg } = make({ validate });
    expect(await topicIsReadyForRequest(reg, 'energy', 'ai-policy')).toBe(false);
    expect(await topicIsReadyForRequest(reg, 'solar-power', 'ai-policy')).toBe(true);
    expect(await topicIsReadyForRequest(reg, 'ai-policy', 'ai-policy')).toBe(true);
    expect(reg.get('energy')).toMatchObject({ state: 'failed', reason: 'manifest_invalid', attempts: 1 });
    expect(reg.get('solar-power')?.state).toBe('ready');
  });
  it('an id not on the list has no entry and is never the default', () => {
    const { reg } = make();
    for (const id of ['nope', '__proto__', 'constructor', 'toString', '']) expect(reg.get(id)).toBeUndefined();
  });
});

describe('single-flight and backoff', () => {
  it('N concurrent requests share one validation', async () => {
    let release!: () => void;
    const validate = vi.fn(() => new Promise<void>(r => { release = r; }));
    const { reg } = make({ validate });
    const all = Promise.all(Array.from({ length: 20 }, () => reg.ensure('energy')));
    release();
    await all;
    expect(validate).toHaveBeenCalledTimes(1);
    expect(reg.get('energy')?.state).toBe('ready');
  });
  it('a failed topic is not retried before its backoff, and is retried after it', async () => {
    const validate = vi.fn().mockRejectedValue(new Error('down'));
    const { reg, advance } = make({ validate });
    await reg.ensure('energy');
    await reg.ensure('energy');
    expect(validate).toHaveBeenCalledTimes(1);
    advance(BACKOFF_BASE_MS + 1);
    await reg.ensure('energy');
    expect(validate).toHaveBeenCalledTimes(2);
    expect(reg.get('energy')?.attempts).toBe(2);
  });
  it('a later success clears the failure', async () => {
    const validate = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
    const { reg, advance } = make({ validate });
    await reg.ensure('energy');
    advance(BACKOFF_BASE_MS + 1);
    await reg.ensure('energy');
    expect(reg.get('energy')).toMatchObject({ state: 'ready', attempts: 0 });
    expect(reg.get('energy')?.reason).toBeUndefined();
  });
  it('the schedule doubles from 5 s, is capped at 5 min, and is jittered between half and full', () => {
    expect(backoffDelayMs(1, () => 1)).toBe(5_000);
    expect(backoffDelayMs(2, () => 1)).toBe(10_000);
    expect(backoffDelayMs(3, () => 1)).toBe(20_000);
    expect(backoffDelayMs(50, () => 1)).toBe(BACKOFF_CAP_MS);
    expect(backoffDelayMs(1, () => 0)).toBe(2_500);
    expect(backoffDelayMs(0, () => 1)).toBe(5_000);
  });
  it('a hung validation does not hold the request past the wait', async () => {
    vi.useFakeTimers();
    try {
      const validate = vi.fn(() => new Promise<void>(() => { /* never settles */ }));
      const { reg } = make({ validate });
      const p = topicIsReadyForRequest(reg, 'energy', 'ai-policy', 50);
      await vi.advanceTimersByTimeAsync(60);
      expect(await p).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

describe('the 503 the gate writes', () => {
  it('is status 503 with a JSON content type, a Retry-After, and exactly the fixed body', () => {
    const writeHead = vi.fn();
    const end = vi.fn();
    refuseTopicUnavailable({ writeHead, end });
    expect(writeHead).toHaveBeenCalledWith(503, { 'Content-Type': 'application/json', 'Retry-After': String(TOPIC_RETRY_AFTER_SECONDS), Vary: 'Accept' });
    expect(end).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledWith('{"error":"Topic unavailable"}');
  });
  it('server.ts calls it and writes no 503 of its own', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf-8');
    expect(src).toContain('refuseUnavailableTopic(req, res, STATIC_DIR)');
    expect(src).not.toContain('TOPIC_UNAVAILABLE_BODY');
  });
});

describe('a hung validation', () => {
  it('only the first request pays the wait; later ones are refused at once', async () => {
    vi.useFakeTimers();
    try {
      const validate = vi.fn(() => new Promise<void>(() => { /* never settles */ }));
      let t = 1_000_000;
      const { reg } = make({ validate, now: () => t });
      const first = topicIsReadyForRequest(reg, 'energy', 'ai-policy', 50, () => t);
      await vi.advanceTimersByTimeAsync(60);
      t += 60;
      expect(await first).toBe(false);
      const started = Date.now();
      expect(await topicIsReadyForRequest(reg, 'energy', 'ai-policy', 50, () => t)).toBe(false);
      expect(Date.now() - started).toBeLessThan(20);
      expect(validate).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});

describe('the failure text stays out of client reach', () => {
  it('the fixed body names neither a topic nor a reason', () => {
    expect(TOPIC_UNAVAILABLE_BODY).toEqual({ error: 'Topic unavailable' });
  });
  it('the failure goes to the log with the reason, once per failed validation', async () => {
    const warn = vi.spyOn(log.server, 'warn');
    const { reg } = make({ validate: vi.fn().mockRejectedValue(new Error('root unreadable')) });
    await reg.ensure('energy');
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ component: 'topic-readiness', topic: 'energy', attempts: 1, reason: 'store_unreachable', detail: 'root unreadable' }), expect.any(String));
    warn.mockRestore();
  });
});

describe('the snapshot, for the admin view', () => {
  it('lists the default first, then the others, each with its state', async () => {
    const { reg } = make({ validate: vi.fn().mockResolvedValue(undefined) });
    await reg.ensure('solar-power');
    const s = reg.snapshot();
    expect(s.map(e => e.topicId)).toEqual(['ai-policy', 'energy', 'solar-power']);
    expect(s.map(e => e.isDefault)).toEqual([true, false, false]);
    expect(s.map(e => e.readiness.state)).toEqual(['ready', 'validating', 'ready']);
  });
});

describe('construction', () => {
  it('refuses a default id that is not on the list', () => {
    expect(() => createTopicReadiness({ topics: TOPICS, defaultId: 'nope', readDefault: () => ({ state: 'ready' }) })).toThrow(/default topic id/);
  });
});

describe('the wiring in server.ts', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf-8');
  it('the gate sits after the rate limiter and the read-only guard and before the router and static serving', () => {
    const gate = src.indexOf('topicIsReadyForRequest(topicReadiness');
    expect(gate).toBeGreaterThan(src.indexOf('enforceReadOnlyGuard(req, res, !!route'));
    expect(gate).toBeLessThan(src.indexOf('await dispatchMatchedRoute(req, res, route, reqPath)'));
    expect(gate).toBeLessThan(src.indexOf('serveStatic(req, res, STATIC_DIR)'));
  });
  it('the gate asks for the request topic with the throwing accessor, so an unresolved request is never the default', () => {
    expect(src).toContain('topicIsReadyForRequest(topicReadiness, getRequestTopicId(), topicRegistry.defaultId)');
  });
  it('the default topic readiness is the existing data-root singleton', () => {
    expect(src).toContain('readDefault: () => getDataRootReadyState()');
  });
});
