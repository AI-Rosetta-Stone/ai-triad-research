// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2237: every provider call through generateText leaves one structured line: INFO on success, WARN with the error
 * class on failure. Fields: backend, the requested and the served model, status, latency, tokens, and the route. Never
 * the prompt, the output or a key (a release watch and incident triage read this line).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const L = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
const REGISTRY_JSON = JSON.stringify({
  backends: [{ id: 'gemini', label: 'Gemini' }],
  models: [
    { id: 'gemini-flash', apiModelId: 'gemini-2.0-flash', label: 'Gemini Flash', backend: 'gemini' },
    { id: 'gemini-lite', apiModelId: 'gemini-2.0-flash-lite', label: 'Gemini Lite', backend: 'gemini' },
  ],
  fallbackChains: { 'gemini-flash': ['gemini-lite'] },
  defaults: { gemini: 'gemini-flash' },
});

vi.mock('../ai/fsCache.js', () => ({ readFileWithMtime: vi.fn(() => ({ content: REGISTRY_JSON, mtimeMs: 1 })) }));
vi.mock('../logger.js', async (importActual) => {
  const actual = await importActual<typeof import('../logger.js')>();
  const api = Object.assign(Object.create(actual.log.api), { info: L.info, warn: L.warn }); // keep the pino methods on the prototype
  return { ...actual, log: Object.assign(Object.create(actual.log), { api }) };
});
vi.mock('../config.js', async (importActual) => ({
  ...(await importActual<typeof import('../config.js')>()),
  getProjectRoot: vi.fn(() => '/fake-root'),
  getApiKeys: vi.fn(async () => ['SECRET-KEY-abc']),
  getApiKey: vi.fn(async () => 'SECRET-KEY-abc'),
}));
vi.mock('../../../../lib/ai-client/index.js', async (importActual) => ({
  ...(await importActual<typeof import('../../../../lib/ai-client/index.js')>()),
  withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  callProvider: vi.fn(),
}));

import { generateText } from '../ai/aiBackends.js';
import { runWithRequestContext } from '../logger.js';
import * as aiClient from '../../../../lib/ai-client/index.js';

const callProviderMock = () => vi.mocked(aiClient.callProvider);
const PROMPT = 'PROMPT-TEXT-xyz summarise this';
const run = <T>(fn: () => Promise<T>) => runWithRequestContext({ requestId: 'r1', method: 'POST', path: '/api/ai/generate' }, fn);

beforeEach(() => { L.info.mockClear(); L.warn.mockClear(); });
afterEach(() => { vi.clearAllMocks(); });

describe('t/2237: the success line', () => {
  it('one INFO with backend, requested and served model, status ok, latency, tokens and the route', async () => {
    callProviderMock().mockResolvedValue({ text: 'OUTPUT-TEXT-xyz', usage: { promptTokens: 11, completionTokens: 7, totalTokens: 18 } });
    await run(() => generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc'));
    expect(L.info).toHaveBeenCalledTimes(1);
    const [fields, msg] = L.info.mock.calls[0];
    expect(msg).toBe('generate outcome');
    expect(fields).toMatchObject({ component: 'api', backend: 'gemini', requestedModel: 'gemini-flash', model: 'gemini-flash', outcome: 'ok', status: 'ok', route: '/api/ai/generate', inputTokens: 11, outputTokens: 7 });
    expect(typeof fields.latencyMs).toBe('number');
    expect(fields.latencyMs).toBeGreaterThanOrEqual(0);
    expect(L.warn).not.toHaveBeenCalled();
  });

  it('never carries the prompt, the output or the key', async () => {
    callProviderMock().mockResolvedValue({ text: 'OUTPUT-TEXT-xyz', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } });
    await run(() => generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc'));
    const all = JSON.stringify([...L.info.mock.calls, ...L.warn.mock.calls]);
    for (const s of ['PROMPT-TEXT-xyz', 'OUTPUT-TEXT-xyz', 'SECRET-KEY-abc']) expect(all).not.toContain(s);
  });

  it('the route is capped at 100 characters', async () => {
    callProviderMock().mockResolvedValue({ text: 'o', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } });
    const long = '/api/ai/generate/' + 'x'.repeat(300);
    await runWithRequestContext({ requestId: 'r2', method: 'POST', path: long }, () => generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc'));
    expect(L.info.mock.calls[0][0].route).toBe(long.slice(0, 100));
  });

  it('outside a request the route is null, not missing', async () => {
    callProviderMock().mockResolvedValue({ text: 'o', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } });
    await generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc');
    expect(L.info.mock.calls[0][0]).toHaveProperty('route', null);
  });
});

describe('t/2237: latencyMs is the elapsed time of the link itself', () => {
  let clock = 0;
  beforeEach(() => { clock = 1_000_000; vi.spyOn(Date, 'now').mockImplementation(() => clock); });
  afterEach(() => { vi.mocked(Date.now).mockRestore(); });

  it('a link that takes 250 ms logs latencyMs 250, on the ok path', async () => {
    callProviderMock().mockImplementation(async () => { clock += 250; return { text: 'o', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }; });
    await run(() => generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc'));
    expect(L.info.mock.calls[0][0].latencyMs).toBe(250);
  });

  it('and 250 ms on the error path, measured per link (the second link starts its own clock)', async () => {
    callProviderMock().mockImplementation(async () => { clock += 250; throw Object.assign(new Error('x'), { statusCode: 503 }); });
    await run(() => generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc')).catch(() => undefined);
    expect(L.warn.mock.calls.map(c => c[0].latencyMs)).toEqual([250, 250]);
  });
});

describe('t/2237: a fallback link names the model the caller asked for', () => {
  it('the served link is logged as model, the first choice as requestedModel, on success and on failure', async () => {
    callProviderMock().mockRejectedValueOnce(Object.assign(new Error('x'), { statusCode: 503 }))
      .mockResolvedValueOnce({ text: 'o', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } });
    await run(() => generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc'));
    expect(L.warn.mock.calls[0][0]).toMatchObject({ model: 'gemini-flash', requestedModel: 'gemini-flash', status: 'http_5xx' });
    expect(L.info.mock.calls[0][0]).toMatchObject({ model: 'gemini-lite', requestedModel: 'gemini-flash', status: 'ok' });
    L.info.mockClear(); L.warn.mockClear();
    callProviderMock().mockRejectedValue(Object.assign(new Error('x'), { statusCode: 503 }));
    await run(() => generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc')).catch(() => undefined);
    expect(L.warn.mock.calls[1][0]).toMatchObject({ model: 'gemini-lite', requestedModel: 'gemini-flash', status: 'http_5xx' });
  });
});

describe('t/2237: the failure line', () => {
  const fail = async (err: unknown) => {
    callProviderMock().mockRejectedValue(err);
    await run(() => generateText(PROMPT, 'gemini-flash', undefined, undefined, 'SECRET-KEY-abc')).catch(() => undefined);
    return L.warn.mock.calls.find(c => c[1] === 'generate outcome')![0] as Record<string, unknown>;
  };

  it.each([
    [Object.assign(new Error('bad gateway'), { statusCode: 502 }), 'http_5xx', 502],
    [Object.assign(new Error('forbidden'), { statusCode: 403 }), 'http_4xx', 403],
    [new Error('request timed out after 60000ms'), 'timeout', null],
    [Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }), 'tls', null],
    [new TypeError('fetch failed'), 'network', null],
    [new Error('something else'), 'error', null],
  ])('WARN with the error class: %s -> %s', async (err, cls, http) => {
    const fields = await fail(err);
    expect(fields).toMatchObject({ outcome: 'error', status: cls, httpStatus: http, backend: 'gemini', requestedModel: 'gemini-flash', route: '/api/ai/generate' });
    expect(typeof fields.latencyMs).toBe('number');
  });

  it('a 429 is rate_limited', async () => {
    const fields = await fail(Object.assign(new Error('429 Too Many Requests'), { statusCode: 429 }));
    expect(fields).toMatchObject({ outcome: 'rate_limited', status: 'rate_limited', httpStatus: 429 });
  });

  it('never carries the error message, the prompt or the key', async () => {
    await fail(new Error(`400 bad request: ${PROMPT} key=SECRET-KEY-abc`));
    const all = JSON.stringify([...L.info.mock.calls, ...L.warn.mock.calls]);
    for (const s of ['PROMPT-TEXT-xyz', 'SECRET-KEY-abc', 'bad request']) expect(all).not.toContain(s);
  });
});
