// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of web-bridge's verb helpers get, put, mutationRequest (post / del / patch)
// and patchDebateDelta before they are split. Drives the real `api` with only resilientFetch mocked, and pins the options
// each verb passes down, the thrown ActionableError fields, the recorder events, the timeout and cancellation mapping, and
// the response-shape handling (204, login page, version conflicts).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { nextStepsForStatus } from '../httpErrorSteps';

const rf = vi.fn<(path: string, init: RequestInit, opts: Record<string, unknown>) => Promise<Response>>();

vi.mock('../resilience', async (orig) => {
  const real = await orig<typeof import('../resilience')>();
  return { ...real, resilientFetch: (...a: unknown[]) => rf(a[0] as string, a[1] as RequestInit, a[2] as Record<string, unknown>) };
});
const records: Array<Record<string, unknown>> = [];
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }) }));
vi.mock('../instrumentBridge', () => ({ instrumentBridge: (raw: unknown) => raw }));
vi.mock('../../utils/keyShareCrypto', () => ({ encryptKeysForSharing: vi.fn(), decryptKeysFromSharing: vi.fn() }));
vi.mock('../../hooks/useQuotaWarning', () => ({ onQuotaMilestone: vi.fn() }));

const { api } = await import('../web-bridge');
const { resetAnonymousUploadCache } = await import('../anonUpload');

type Thrown = Error & { goal?: string; problem?: string; location?: string; nextSteps?: string[]; httpStatus?: number; errorCode?: string; currentVersion?: number };
const json = (status: number, body: unknown, ct = 'application/json') => new Response(JSON.stringify(body), { status, headers: { 'content-type': ct } });
const text = (status: number, body: string, ct = 'text/plain') => new Response(body, { status, headers: { 'content-type': ct } });
const caught = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as Thrown);
const LOGIN = 'Server returned a login page instead of JSON data — authentication may be required';
const SIGN_IN = ['Sign in or navigate to /.auth/anonymous to start an anonymous session'];
const TIMEOUT_STEPS = ['The server may be overloaded — try again', 'Check server logs for errors'];
const lastOpts = () => rf.mock.calls[rf.mock.calls.length - 1][2];
const lastInit = () => rf.mock.calls[rf.mock.calls.length - 1][1];

beforeEach(() => {
  rf.mockReset();
  records.length = 0;
  resetAnonymousUploadCache();
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no bare fetch in this test'); })); // session recovery fails -> response unchanged
});
afterEach(() => vi.unstubAllGlobals());

describe('get (t/1035)', () => {
  it('returns the JSON body and passes the read options down', async () => {
    rf.mockResolvedValue(json(200, { items: [1] }));
    expect(await api.loadPovTagProposals()).toEqual({ items: [1] });
    expect(rf.mock.calls[0][0]).toBe('/api/pov-tag-proposals');
    expect(lastInit()).toEqual({});
    expect(lastOpts()).toEqual({ timeoutMs: 30_000, maxRetries: 3, critical: true, category: 'read' });
  });

  it('a telemetry endpoint is never retried', async () => {
    rf.mockResolvedValue(json(200, {}));
    await api.listErrors();
    expect(lastOpts()).toEqual({ timeoutMs: 30_000, maxRetries: 0, critical: true, category: 'telemetry' });
  });

  it('a non-OK reply becomes an ActionableError with the status steps and httpStatus', async () => {
    rf.mockResolvedValue(text(404, 'plain missing'));
    const err = await caught(api.loadPovTagProposals());
    expect(err.name).toBe('ActionableError');
    expect(err.goal).toBe('Fetch data from server');
    expect(err.problem).toBe('GET /api/pov-tag-proposals failed with HTTP 404: plain missing');
    expect(err.location).toBe('web-bridge.get');
    expect(err.nextSteps).toEqual(nextStepsForStatus(404, 'plain missing'));
    expect(err.httpStatus).toBe(404);
  });

  it('a login page (HTML 200) is a distinguishable auth error', async () => {
    rf.mockResolvedValue(text(200, '<html>', 'text/html; charset=utf-8'));
    const err = await caught(api.loadPovTagProposals());
    expect(err.goal).toBe('Load data from server');
    expect(err.problem).toBe(LOGIN);
    expect(err.location).toBe('web-bridge.get /api/pov-tag-proposals');
    expect(err.nextSteps).toEqual(SIGN_IN);
  });

  it('a reply with no content-type is parsed as JSON', async () => {
    rf.mockResolvedValue(new Response('{"a":1}', { status: 200 }));
    expect(await api.loadPovTagProposals()).toEqual({ a: 1 });
  });

  it('a network error is recorded and rethrown unchanged', async () => {
    const boom = new TypeError('offline');
    rf.mockRejectedValue(boom);
    const err = await caught(api.loadPovTagProposals());
    expect(err).toBe(boom);
    expect(records).toEqual([{ type: 'system.error', component: 'web-bridge', level: 'error', message: 'GET /api/pov-tag-proposals network error',
      error: { name: 'TypeError', message: 'TypeError: offline', stack: boom.stack } }]);
  });

  it('an AbortError becomes a timeout ActionableError naming the seconds', async () => {
    rf.mockRejectedValue(new DOMException('aborted', 'AbortError'));
    const err = await caught(api.loadPovTagProposals());
    expect(err.name).toBe('ActionableError');
    expect(err.goal).toBe('Call server API');
    expect(err.problem).toBe('GET /api/pov-tag-proposals timed out after 30s');
    expect(err.location).toBe('web-bridge.get');
    expect(err.nextSteps).toEqual(TIMEOUT_STEPS);
    expect(records).toHaveLength(1);
  });
});

describe('put (t/1035)', () => {
  it('sends JSON, passes the mutation options and returns the body', async () => {
    rf.mockResolvedValue(json(200, { ok: true }));
    await api.saveEdges({ edges: [] } as never);
    expect(rf.mock.calls[0][0]).toBe('/api/edges');
    expect(lastInit()).toEqual({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"edges":[]}' });
    expect(lastOpts()).toEqual({ timeoutMs: 180_000, maxRetries: 0, critical: true, category: 'mutation' });
  });

  it('idempotent opts allow one retry; an explicit timeout is passed on', async () => {
    rf.mockImplementation(async () => json(200, {}));
    await api.setPreferences({} as never);
    expect(lastOpts()).toMatchObject({ maxRetries: 1, timeoutMs: 180_000 });
    await api.saveDebateComments('d1', {} as never);
    expect(lastOpts()).toMatchObject({ maxRetries: 0 });
  });

  it('a 204 resolves to undefined without parsing a body', async () => {
    rf.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api.updateEdgeStatus(1, 'approved' as never)).resolves.toBeUndefined();
  });

  it('a non-OK reply becomes an ActionableError', async () => {
    rf.mockResolvedValue(text(500, 'server down'));
    const err = await caught(api.saveEdges({} as never));
    expect(err.goal).toBe('Update data on server');
    expect(err.problem).toBe('PUT /api/edges failed with HTTP 500: server down');
    expect(err.location).toBe('web-bridge.put');
    expect(err.nextSteps).toEqual(nextStepsForStatus(500, 'server down'));
    expect(err.httpStatus).toBe(500);
  });

  it('a login page is a distinguishable auth error', async () => {
    rf.mockResolvedValue(text(200, '<html>', 'text/html'));
    const err = await caught(api.saveEdges({} as never));
    expect(err.goal).toBe('Update data on server');
    expect(err.problem).toBe(LOGIN);
    expect(err.location).toBe('web-bridge.put /api/edges');
    expect(err.nextSteps).toEqual(SIGN_IN);
  });

  it('a save_in_progress 409 on /api/debates is a tagged, retryable error', async () => {
    rf.mockResolvedValue(json(409, { error: 'save_in_progress' }));
    const err = await caught(api.saveDebateSession({ id: 'd1', title: 'T', transcript: [] } as never, 'test'));
    expect(err.goal).toBe('Save debate session');
    expect(err.problem).toBe('Another save is already in progress for this debate.');
    expect(err.location).toBe('web-bridge.put');
    expect(err.nextSteps).toEqual(['The save will be retried automatically']);
    expect(err.errorCode).toBe('save_in_progress');
    expect(err.httpStatus).toBe(409);
  });

  it('any other 409 on /api/debates is the generic HTTP error with the server body, not a TypeError (t/1284)', async () => {
    rf.mockResolvedValue(json(409, { error: 'other' }));
    const err = await caught(api.saveDebateSession({ id: 'd1', title: 'T', transcript: [] } as never, 'test'));
    expect(err.name).not.toBe('TypeError');
    expect(err.problem).toBe('PUT /api/debates failed with HTTP 409: {"error":"other"}');
    expect(err.httpStatus).toBe(409);
  });

  it('a network error is recorded and rethrown; an AbortError is a timeout', async () => {
    const boom = new TypeError('offline');
    rf.mockRejectedValue(boom);
    expect(await caught(api.saveEdges({} as never))).toBe(boom);
    expect(records[0]).toMatchObject({ type: 'system.error', component: 'web-bridge', level: 'error', message: 'PUT /api/edges network error' });
    rf.mockRejectedValue(new DOMException('aborted', 'AbortError'));
    const err = await caught(api.saveEdges({} as never));
    expect(err.goal).toBe('Call server API');
    expect(err.problem).toBe('PUT /api/edges timed out after 180s');
    expect(err.location).toBe('web-bridge.put');
    expect(err.nextSteps).toEqual(TIMEOUT_STEPS);
  });
});

describe('mutationRequest through post, del and patch (t/1035)', () => {
  it('post sends a JSON body with the mutation options', async () => {
    rf.mockResolvedValue(json(200, { valid: true }));
    expect(await api.validateApiKey('k', 'gemini' as never)).toEqual({ valid: true });
    expect(rf.mock.calls[0][0]).toBe('/api/keys/validate');
    expect(lastInit()).toEqual({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"key":"k","backend":"gemini"}' });
    expect(lastOpts()).toEqual({ timeoutMs: 180_000, maxRetries: 0, critical: true, category: 'mutation', signal: undefined });
  });

  it('post with no body sends no content-type and no body', async () => {
    rf.mockImplementation(async (path) => (path === '/api/auth/me' ? json(200, { anonymous: false }) : json(200, [])));
    await api.getChangedFiles();
    const call = rf.mock.calls.find(c => c[0] === '/api/data/changed-files')!;
    expect(call[1]).toEqual({ method: 'POST', headers: undefined, body: undefined });
  });

  it('del sends DELETE with no body and a 204 resolves', async () => {
    rf.mockResolvedValue(new Response(null, { status: 204 }));
    await api.deleteConflictFile('c1');
    expect(rf.mock.calls[0][0]).toBe('/api/conflicts/c1');
    expect(lastInit()).toMatchObject({ method: 'DELETE' });
  });

  it('patch sends PATCH with a JSON body', async () => {
    rf.mockResolvedValue(json(200, { jobId: 'j', title: 'x' }));
    await api.renameInquiry('j', 'x');
    expect(rf.mock.calls[0][0]).toBe('/api/inquiry/j');
    expect(lastInit()).toEqual({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"title":"x"}' });
  });

  it('a non-OK reply names the method and goal', async () => {
    rf.mockResolvedValue(text(403, 'no'));
    const err = await caught(api.renameInquiry('j', 'x'));
    expect(err.goal).toBe('Update data on server');
    expect(err.problem).toBe('PATCH /api/inquiry/j failed with HTTP 403: no');
    expect(err.location).toBe('web-bridge.patch');
    expect(err.nextSteps).toEqual(nextStepsForStatus(403, 'no'));
  });

  it('a network error is recorded with the verb; an AbortError is a timeout naming the verb', async () => {
    const boom = new TypeError('offline');
    rf.mockRejectedValue(boom);
    expect(await caught(api.validateApiKey('k', 'gemini' as never))).toBe(boom);
    expect(records[0]).toMatchObject({ type: 'system.error', component: 'web-bridge', level: 'error', message: 'POST /api/keys/validate network error' });
    rf.mockRejectedValue(new DOMException('aborted', 'AbortError'));
    const err = await caught(api.deleteConflictFile('c1'));
    expect(err.problem).toBe('DELETE /api/conflicts/c1 timed out after 180s');
    expect(err.location).toBe('web-bridge.delete');
    expect(err.nextSteps).toEqual(TIMEOUT_STEPS);
  });
});

describe('patchDebateDelta (t/1035)', () => {
  const delta = () => ({ debateId: 'deb-1', baseVersion: 2, newTranscriptEntries: [], changedNodes: [], changedEdges: [], newMutations: [], changedFields: {} });
  const auth = (res: () => Response) => rf.mockImplementation(async (path) => (path === '/api/auth/me' ? json(200, { anonymous: false }) : res()));
  const save = () => api.saveDebateDelta(delta() as never);

  it('returns newVersion and never retries', async () => {
    auth(() => json(200, { newVersion: 3 }));
    expect(await save()).toEqual({ newVersion: 3 });
    const call = rf.mock.calls.find(c => c[0] === '/api/debates/deb-1')!;
    expect(call[1]).toMatchObject({ method: 'PATCH', headers: { 'Content-Type': 'application/json' } });
    expect(call[2]).toMatchObject({ timeoutMs: 300_000, maxRetries: 0, critical: true });
  });

  it('a version_conflict 409 carries errorCode and currentVersion', async () => {
    auth(() => json(409, { code: 'version_conflict', currentVersion: 7 }));
    const err = await caught(save());
    expect(err.goal).toBe('Incrementally save debate session');
    expect(err.problem).toBe('The stored debate version has advanced past the delta base version.');
    expect(err.location).toBe('web-bridge.patchDebateDelta');
    expect(err.nextSteps).toEqual(['A full save will be issued to reconcile the divergence']);
    expect(err.errorCode).toBe('version_conflict');
    expect(err.currentVersion).toBe(7);
    expect(err.httpStatus).toBe(409);
  });

  it('a version_conflict without a numeric currentVersion carries none', async () => {
    auth(() => json(409, { code: 'version_conflict', currentVersion: '7' }));
    const err = await caught(save());
    expect(err.errorCode).toBe('version_conflict');
    expect('currentVersion' in err).toBe(false);
  });

  it('a save_in_progress 409 is tagged and retryable', async () => {
    auth(() => json(409, { error: 'save_in_progress' }));
    const err = await caught(save());
    expect(err.problem).toBe('Another save is already in progress for this debate.');
    expect(err.nextSteps).toEqual(['The save will be retried automatically']);
    expect(err.errorCode).toBe('save_in_progress');
    expect(err.httpStatus).toBe(409);
  });

  // t/1284: the 409 body is read from a clone, so a 409 that is neither case still reaches the generic HTTP error (it used to reject with a TypeError).
  it('any other 409 becomes the generic HTTP error carrying the server body (t/1284)', async () => {
    auth(() => json(409, { error: 'other' }));
    const err = await caught(save());
    expect(err.name).not.toBe('TypeError');
    expect(err.goal).toBe('Incrementally save debate session');
    expect(err.problem).toBe('PATCH /api/debates/deb-1 failed with HTTP 409: {"error":"other"}');
    expect(err.errorCode).toBeUndefined();
    expect(err.httpStatus).toBe(409);
  });

  it('a non-OK reply becomes an ActionableError', async () => {
    auth(() => text(500, 'down'));
    const err = await caught(save());
    expect(err.goal).toBe('Incrementally save debate session');
    expect(err.problem).toBe('PATCH /api/debates/deb-1 failed with HTTP 500: down');
    expect(err.location).toBe('web-bridge.patchDebateDelta');
    expect(err.nextSteps).toEqual(nextStepsForStatus(500, 'down'));
    expect(err.httpStatus).toBe(500);
  });

  it('a login page is a distinguishable auth error', async () => {
    auth(() => text(200, '<html>', 'text/html'));
    const err = await caught(save());
    expect(err.problem).toBe(LOGIN);
    expect(err.location).toBe('web-bridge.patchDebateDelta /api/debates/deb-1');
    expect(err.nextSteps).toEqual(SIGN_IN);
  });

  it('a reply without a numeric newVersion is an error', async () => {
    auth(() => json(200, { newVersion: '3' }));
    const err = await caught(save());
    expect(err.problem).toBe('Server accepted the delta but did not return a numeric newVersion.');
    expect(err.location).toBe('web-bridge.patchDebateDelta');
    expect(err.nextSteps).toEqual(['Retry the save; if it persists, fall back to a full save']);
  });

  it('a network error is recorded and rethrown; an AbortError is a 300s timeout', async () => {
    const boom = new TypeError('offline');
    rf.mockImplementation(async (path) => { if (path === '/api/auth/me') return json(200, { anonymous: false }); throw boom; });
    expect(await caught(save())).toBe(boom);
    expect(records.some(r => r.message === 'PATCH /api/debates/deb-1 network error' && r.level === 'error' && r.type === 'system.error' && r.component === 'web-bridge')).toBe(true);
    rf.mockImplementation(async (path) => { if (path === '/api/auth/me') return json(200, { anonymous: false }); throw new DOMException('aborted', 'AbortError'); });
    const err = await caught(save());
    expect(err.problem).toBe('PATCH /api/debates/deb-1 timed out after 300s');
    expect(err.location).toBe('web-bridge.patch');
    expect(err.nextSteps).toEqual(TIMEOUT_STEPS);
  });
});

describe('mutationRequest cancellation, telemetry and non-DOM aborts (t/1035)', () => {
  it('a telemetry POST is not critical', async () => {
    rf.mockImplementation(async () => json(200, {}));
    api.trackEvent('t' as never, 'v' as never, {} as never);
    await vi.waitFor(() => expect(rf).toHaveBeenCalled());
    expect(lastOpts()).toEqual({ timeoutMs: 180_000, maxRetries: 0, critical: false, category: 'telemetry', signal: undefined });
  });

  it('a caller-cancelled POST becomes a tagged cancellation, with no system.error recorded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { anonymous: false })));
    const ctrl = new AbortController();
    ctrl.abort();
    rf.mockRejectedValue(new TypeError('socket closed'));
    const err = await caught(api.generateText('hi', 'gemini-3.5-flash-lite', 30_000, 0.8, { signal: ctrl.signal } as never));
    expect(err.name).toBe('AbortError');
    expect(err.message).toBe('POST /api/ai/generate cancelled by caller');
    expect((err as Error & { cancelled?: boolean }).cancelled).toBe(true);
    expect(records.filter(r => r.type === 'system.error')).toEqual([]);
    expect(lastOpts()).toMatchObject({ signal: ctrl.signal });
  });

  it('an AbortError that is not a DOMException is rethrown as is, never a timeout', async () => {
    const odd = Object.assign(new Error('odd'), { name: 'AbortError' });
    rf.mockRejectedValue(odd);
    expect(await caught(api.validateApiKey('k', 'gemini' as never))).toBe(odd);
    expect(await caught(api.saveEdges({} as never))).toBe(odd);
    expect(await caught(api.loadPovTagProposals())).toBe(odd);
  });

  it('a DOMException that is not an AbortError is rethrown as is', async () => {
    const other = new DOMException('nope', 'NetworkError');
    rf.mockRejectedValue(other);
    expect(await caught(api.validateApiKey('k', 'gemini' as never))).toBe(other);
    expect(await caught(api.saveEdges({} as never))).toBe(other);
    expect(await caught(api.loadPovTagProposals())).toBe(other);
  });

  it('the recorded error carries name, message text and stack', async () => {
    const boom = new TypeError('offline');
    rf.mockRejectedValue(boom);
    await caught(api.validateApiKey('k', 'gemini' as never));
    expect(records[0].error).toEqual({ name: 'TypeError', message: 'TypeError: offline', stack: boom.stack });
  });
});
