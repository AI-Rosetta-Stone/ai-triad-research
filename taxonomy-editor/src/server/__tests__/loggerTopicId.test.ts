// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2164 K3: every log line written inside a request carries the topic the request resolved to, with no call-site edits. The check reads the
// ACTUAL emitted line through the production non-pretty path (the same capture loggerEmit.test.ts uses).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';

type Lg = { child: (b: Record<string, unknown>) => { info: (obj: Record<string, unknown>, msg: string) => void } };
let buildLogger: (sink?: (chunk: string) => void) => Lg;
let runWithRequestContext: <T>(ctx: { requestId: string; topicId?: string }, fn: () => T) => T;
let prevNodeEnv: string | undefined;

beforeAll(async () => {
  prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const mod = await import('../logger.js');
  buildLogger = mod.buildLogger as typeof buildLogger;
  runWithRequestContext = mod.runWithRequestContext as typeof runWithRequestContext;
});
afterAll(() => {
  if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
});

function emit(ctx: { requestId: string; topicId?: string } | null, fields: Record<string, unknown> = {}): Record<string, unknown> {
  const lines: string[] = [];
  const logger = buildLogger((chunk) => { for (const l of chunk.split('\n')) if (l.trim().length > 0) lines.push(l); });
  const write = (): void => logger.child({ component: 'server' }).info(fields, 'a line');
  if (ctx) runWithRequestContext(ctx, write); else write();
  return JSON.parse(lines[lines.length - 1] as string) as Record<string, unknown>;
}

describe('the topic on every request log line', () => {
  it('a line inside a request carries the request topic id', () => {
    const out = emit({ requestId: 'r1', topicId: 'energy' });
    expect(out.topicId).toBe('energy');
    expect(out.requestId).toBe('r1');
  });
  it('two requests in two topics each log their own topic', () => {
    expect(emit({ requestId: 'a', topicId: 'ai-policy' }).topicId).toBe('ai-policy');
    expect(emit({ requestId: 'b', topicId: 'energy' }).topicId).toBe('energy');
  });
  it('a line outside any request has no topic field', () => {
    expect('topicId' in emit(null)).toBe(false);
  });
  it('a request that has no topic resolution logs none (never a guessed default)', () => {
    expect('topicId' in emit({ requestId: 'r2' })).toBe(false);
  });
  it('the topic comes from the request context, not from a field the call site passes', () => {
    const out = emit({ requestId: 'r3', topicId: 'energy' }, { topicId: 'ai-policy' });
    // The mixin value is the resolved one; a call-site field of the same name must not be able to relabel the line as another topic.
    expect(out.topicId).toBe('energy');
  });
  it('every other key keeps the default precedence: a call-site field still overrides the mixin', () => {
    expect(emit({ requestId: 'from-context', topicId: 'energy' }, { requestId: 'from-call-site' }).requestId).toBe('from-call-site');
  });
});
