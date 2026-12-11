// t/1881: characterization of instrumentBridge before and after the complexity refactor. Everything is observed through the recorder events
// of a wrapped call, so the helpers can be extracted without the tests knowing their names.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRecord = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord, intern: (_ns: string, v: string) => v }),
}));

const mockTrack = vi.fn();
vi.mock('../../lib/analyticsEmitter', () => ({
  trackAICall: (...a: unknown[]) => mockTrack(...a),
}));

import { instrumentBridge } from '../instrumentBridge';
import type { AppAPI } from '../types';

type Ev = { type: string; level: string; message: string; component: unknown; duration_ms?: number; error?: { name: string; message: string; stack?: string }; data?: Record<string, unknown> };
type Fn = (...a: unknown[]) => unknown;

function wrap(method: string, impl: Fn): Fn {
  const api = instrumentBridge({ [method]: impl } as unknown as AppAPI) as unknown as Record<string, Fn>;
  return api[method];
}
function events(): Ev[] { return mockRecord.mock.calls.map((c) => c[0] as Ev); }
function start(): Ev { return events()[0]; }
function ok(): Ev { return events()[1]; }

async function resultData(method: string, args: unknown[], value: unknown): Promise<Record<string, unknown> | undefined> {
  await wrap(method, () => Promise.resolve(value))(...args);
  return ok().data;
}

beforeEach(() => { vi.clearAllMocks(); });

describe('instrumentBridge — category inference', () => {
  const table: Array<[string, string]> = [
    ['generateText', 'ai'], ['startChatStream', 'ai'], ['nliClassify', 'ai'], ['computeEmbeddings', 'ai'], ['updateNodeEmbeddings', 'ai'],
    ['loadSituations', 'data'], ['saveFoo', 'data'], ['listThings', 'data'], ['deleteThing', 'data'], ['createThing', 'data'],
    ['harvestRun', 'harvest'], ['terminalWrite', 'terminal'],
    ['getApiKey', 'config'], ['pickModel', 'config'], ['listKeys', 'data'], ['saveModel', 'data'],
    ['openWindow', 'window'], ['growPane', 'window'], ['shrinkPane', 'window'],
    ['somethingElse', 'bridge'], ['getDataRoot', 'bridge'],
  ];
  it.each(table)('%s is %s', async (method, category) => {
    await wrap(method, () => Promise.resolve(undefined))();
    expect(start().data?.category).toBe(category);
    expect(start().type).toBe(category === 'ai' ? 'ai.request' : 'lifecycle');
    expect(start().level).toBe('debug');
    expect(start().message).toBe(`bridge.${method}`);
  });
});

describe('instrumentBridge — argument summary', () => {
  it('truncates strings at 200 chars with an ellipsis and leaves short ones', async () => {
    await wrap('foo', () => Promise.resolve())('x'.repeat(250), 'y'.repeat(200));
    const args = start().data?.args as string[];
    expect(args[0]).toBe('x'.repeat(200) + '…');
    expect(args[1]).toBe('y'.repeat(200));
  });
  it('passes null, undefined, numbers and booleans through; summarizes arrays and objects', async () => {
    await wrap('foo', () => Promise.resolve())(null, undefined, 7);
    expect(start().data?.args).toEqual([null, undefined, 7]);
    mockRecord.mockClear();
    await wrap('foo', () => Promise.resolve())(false, [1, 2, 3], { a: 1, b: 2 });
    expect(start().data?.args).toEqual([false, '[Array(3)]', '{a,b}']);
    mockRecord.mockClear();
    await wrap('foo', () => Promise.resolve())({ a: 1, b: 2, c: 3, d: 4, e: 5 }, { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 });
    expect(start().data?.args).toEqual(['{a,b,c,d,e}', '{a,b,c,d,e}…+2']);
  });
  it('stringifies other types (function, bigint) cut at 200', async () => {
    const fn = () => 'f'.repeat(1);
    await wrap('foo', () => Promise.resolve())(fn, 10n);
    const args = start().data?.args as string[];
    expect(args[0]).toBe(String(fn).slice(0, 200));
    expect(args[1]).toBe('10');
  });
  it('logs only the first 3 args but counts all', async () => {
    await wrap('foo', () => Promise.resolve())(1, 2, 3, 4, 5);
    expect(start().data?.arg_count).toBe(5);
    expect(start().data?.args).toEqual([1, 2, 3]);
  });
  it('redacts secret args by method and index; short or non-string secrets are fully redacted', async () => {
    await wrap('setApiKey', () => Promise.resolve())('sk-abcdefghijkl');
    expect(start().data?.args).toEqual(['sk-a…kl']);
    mockRecord.mockClear();
    await wrap('importKeysFromSharing', () => Promise.resolve())('payload-long-enough', 'short', 'visible-third-arg');
    expect(start().data?.args).toEqual(['payl…gh', '[REDACTED]', 'visible-third-arg']);
    mockRecord.mockClear();
    await wrap('exportKeysForSharing', () => Promise.resolve())(42, 'not-redacted-arg1');
    expect(start().data?.args).toEqual(['[REDACTED]', 'not-redacted-arg1']);
  });
});

describe('instrumentBridge — secret redaction length and embedding batch size', () => {
  it('redacts a 7-character secret fully but shows head and tail of an 8-character one', async () => {
    await wrap('setApiKey', () => Promise.resolve())('abcdefg');
    expect(start().data?.args).toEqual(['[REDACTED]']);
    mockRecord.mockClear();
    await wrap('setApiKey', () => Promise.resolve())('abcdefgh');
    expect(start().data?.args).toEqual(['abcd…gh']);
  });
  it('computeEmbeddings records batch_size from an array first arg only', async () => {
    await wrap('computeEmbeddings', () => Promise.resolve([]))(['a', 'b', 'c']);
    expect(start().data?.batch_size).toBe(3);
    mockRecord.mockClear();
    await wrap('computeEmbeddings', () => Promise.resolve([]))('not-an-array');
    expect(start().data).not.toHaveProperty('batch_size');
  });
  it('computeQueryEmbedding records batch_size 1 for a string first arg only', async () => {
    await wrap('computeQueryEmbedding', () => Promise.resolve([]))('query text');
    expect(start().data?.batch_size).toBe(1);
    mockRecord.mockClear();
    await wrap('computeQueryEmbedding', () => Promise.resolve([]))(['a']);
    expect(start().data).not.toHaveProperty('batch_size');
  });
  it('other methods never record batch_size', async () => {
    await wrap('foo', () => Promise.resolve())(['a', 'b']);
    expect(start().data).not.toHaveProperty('batch_size');
  });
});

describe('instrumentBridge — result metadata', () => {
  it('loadTaxonomyFile and loadTaxonomyFileForEdit: pov and node_count', async () => {
    expect(await resultData('loadTaxonomyFile', ['acc'], { nodes: [1, 2] })).toMatchObject({ pov: 'acc', node_count: 2 });
    mockRecord.mockClear();
    expect(await resultData('loadTaxonomyFileForEdit', ['saf'], { nodes: [1] })).toMatchObject({ pov: 'saf', node_count: 1 });
    mockRecord.mockClear();
    const d = await resultData('loadTaxonomyFile', ['acc'], { nodes: 'x' });
    expect(d).toMatchObject({ pov: 'acc' });
    expect(d?.node_count).toBeUndefined();
  });
  it('loadSituations and loadEdges count nodes and edges', async () => {
    expect(await resultData('loadSituations', [], { nodes: [1, 2, 3] })).toMatchObject({ node_count: 3 });
    mockRecord.mockClear();
    expect((await resultData('loadSituations', [], { nodes: 1 }))?.node_count).toBeUndefined();
    mockRecord.mockClear();
    expect(await resultData('loadEdges', [], { edges: [1] })).toMatchObject({ edge_count: 1 });
    mockRecord.mockClear();
    expect((await resultData('loadEdges', [], { edges: null }))?.edge_count).toBeUndefined();
  });
  it('loadConflicts counts an array, a {conflicts} array, or nothing', async () => {
    expect(await resultData('loadConflicts', [], [1, 2])).toMatchObject({ count: 2 });
    mockRecord.mockClear();
    expect(await resultData('loadConflicts', [], { conflicts: [1, 2, 3] })).toMatchObject({ count: 3 });
    mockRecord.mockClear();
    expect((await resultData('loadConflicts', [], { conflicts: 'no' }))?.count).toBeUndefined();
  });
  it('listDebateSessionsMeta records count and up to 20 string ids; a non-array adds nothing', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: `d${i}` }));
    rows.push({ id: 5 } as unknown as { id: string });
    const d = await resultData('listDebateSessionsMeta', [], rows);
    expect(d?.count).toBe(26);
    expect(d?.ids).toEqual(rows.slice(0, 20).map((r) => r.id));
    mockRecord.mockClear();
    const d2 = await resultData('listDebateSessionsMeta', [], { not: 'array' });
    expect(d2).toEqual({ method: 'listDebateSessionsMeta', category: 'data' });
  });
  it('listOpEdSets and loadOpEdSet non-array / empty shapes', async () => {
    expect(await resultData('listOpEdSets', [], { x: 1 })).toEqual({ method: 'listOpEdSets', category: 'data' });
    mockRecord.mockClear();
    expect(await resultData('loadOpEdSet', [], {})).toMatchObject({ member_count: 0, has_grounding: false, grounded_member_count: 0 });
    mockRecord.mockClear();
    expect(await resultData('loadOpEdSet', [], { opeds: [{ grounding: [] }, {}, { grounding: [1] }] }))
      .toMatchObject({ member_count: 3, has_grounding: true, grounded_member_count: 1 });
  });
  it('generateText: response, prompt, usage and diagnostics', async () => {
    const long = 'z'.repeat(350);
    const d = await resultData('generateText', ['prompt text'], { text: long, tokenUsage: { inputTokens: 3, outputTokens: 4 }, diagnostics: { httpStatus: 200 } });
    expect(d).toMatchObject({ response_chars: 350, response_preview: 'z'.repeat(300) + '…', prompt_chars: 11, input_tokens: 3, output_tokens: 4, diagnostics: { httpStatus: 200 } });
    mockRecord.mockClear();
    const short = await resultData('generateTextWithSearch', [7], { text: 'hi' });
    expect(short).toMatchObject({ response_chars: 2, response_preview: 'hi' });
    expect(short?.prompt_chars).toBeUndefined();
    expect(short).not.toHaveProperty('diagnostics');
    expect(short).not.toHaveProperty('input_tokens');
    mockRecord.mockClear();
    const exact = await resultData('generateText', [], { text: 'q'.repeat(300), diagnostics: 'str' });
    expect(exact?.response_preview).toBe('q'.repeat(300));
    expect(exact).not.toHaveProperty('diagnostics');
  });
  it('generateText with an object that carries nothing adds no meta; non-objects and unlisted methods add none', async () => {
    expect(await resultData('generateText', [], {})).toEqual({ method: 'generateText', category: 'ai' });
    mockRecord.mockClear();
    expect(await resultData('generateText', [], null)).toEqual({ method: 'generateText', category: 'ai' });
    mockRecord.mockClear();
    expect(await resultData('foo', [], { text: 'abc', nodes: [1] })).toEqual({ method: 'foo', category: 'bridge' });
    mockRecord.mockClear();
    expect(await resultData('loadSituations', [], 'str')).toEqual({ method: 'loadSituations', category: 'data' });
  });
});

describe('instrumentBridge — call flow', () => {
  it('trackAICall gets the model arg (or unknown) and token usage for AI methods only', async () => {
    await wrap('generateText', () => Promise.resolve({ tokenUsage: { inputTokens: 1, outputTokens: 2 } }))('p', 'gpt-x');
    expect(mockTrack).toHaveBeenCalledWith('gpt-x', expect.any(Number), { tokens_in: 1, tokens_out: 2 });
    mockTrack.mockClear();
    await wrap('generateText', () => Promise.resolve(undefined))('p');
    expect(mockTrack).toHaveBeenCalledWith('unknown', expect.any(Number), undefined);
    mockTrack.mockClear();
    await wrap('loadSituations', () => Promise.resolve({}))('p', 'm');
    expect(mockTrack).not.toHaveBeenCalled();
  });
  it('ok event: type, level, message, duration and the resolved value is returned', async () => {
    const v = await wrap('generateText', () => Promise.resolve({ text: 'a' }))('p', 'm');
    expect(v).toEqual({ text: 'a' });
    expect(ok()).toMatchObject({ type: 'ai.response', level: 'info', message: 'bridge.generateText ok' });
    expect(typeof ok().duration_ms).toBe('number');
    expect(ok().component).toBe('bridge');
  });
  it('a non-promise result is returned as-is with only the start event recorded', () => {
    expect(wrap('foo', () => 5)()).toBe(5);
    expect(wrap('foo', () => undefined)()).toBeUndefined();
    expect(events().map((e) => e.message)).toEqual(['bridge.foo', 'bridge.foo']);
  });
  it('a sync throw is recorded (system.error / ai.error) with http status, then rethrown', () => {
    const err = Object.assign(new Error('boom'), { httpStatus: 429, retryAfterS: 9, rateLimitSource: 'per_ip_rpm', limit: 5, current: 6 });
    expect(() => wrap('generateText', () => { throw err; })('p', 'm')).toThrow(err);
    const e = events()[1];
    expect(e).toMatchObject({ type: 'ai.error', level: 'error', message: 'bridge.generateText failed (sync)', component: 'bridge' });
    expect(e.error).toMatchObject({ name: 'Error', message: 'boom' });
    expect(e.data).toMatchObject({ method: 'generateText', category: 'ai', http_status: 429, retry_after_s: 9, rate_limit_source: 'per_ip_rpm', limit: 5, current: 6, model: 'm' });
  });
  it('a sync throw of an expected status on a non-AI method is debug "expected N (sync)"; on an AI-category method it stays error', () => {
    const err = Object.assign(new Error('x'), { httpStatus: 403 });
    expect(() => wrap('getDataRoot', () => { throw err; })()).toThrow(err);
    expect(events()[1]).toMatchObject({ type: 'system.error', level: 'debug', message: 'bridge.getDataRoot expected 403 (sync)' });
  });
  it('a sync throw of a non-Error is normalised and rethrown', () => {
    expect(() => wrap('foo', () => { throw 'plain'; })()).toThrow('plain');
    expect(events()[1].error).toEqual({ name: 'Error', message: 'plain' });
    expect(events()[1].data).toEqual({ method: 'foo', category: 'bridge' });
  });
  it('an async rejection of a non-Error is normalised; an Error stack is cut to 500 chars', async () => {
    await expect(wrap('foo', () => Promise.reject('nope'))()).rejects.toBe('nope');
    expect(events()[1].error).toEqual({ name: 'Error', message: 'nope' });
    mockRecord.mockClear();
    const e = new Error('long'); e.stack = 's'.repeat(900);
    await expect(wrap('foo', () => Promise.reject(e))()).rejects.toBe(e);
    expect(events()[1].error?.stack).toBe('s'.repeat(500));
    expect(events()[1]).toMatchObject({ type: 'system.error', level: 'error', message: 'bridge.foo failed' });
  });
  it('an AI-category method never downgrades an expected status', async () => {
    const err = Object.assign(new Error('x'), { httpStatus: 403 });
    await expect(wrap('generateText', () => Promise.reject(err))()).rejects.toBe(err);
    expect(events()[1]).toMatchObject({ type: 'ai.error', level: 'error', message: 'bridge.generateText failed' });
  });
  it('skipped methods and non-function members are not wrapped', () => {
    const fn = () => 1;
    const api = instrumentBridge({ onTerminalData: fn, dumpFlightRecorder: fn, notFn: 3 } as unknown as AppAPI) as unknown as Record<string, unknown>;
    expect(api.onTerminalData).toBe(fn);
    expect(api.dumpFlightRecorder).toBe(fn);
    expect(api.notFn).toBe(3);
  });
});
