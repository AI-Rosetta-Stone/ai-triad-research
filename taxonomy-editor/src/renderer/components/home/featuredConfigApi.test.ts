// t/1708: saving the featured ids through GET and PUT /api/admin/config, with the client check and the server's expectedLastModified.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const bridgeGet = vi.fn();
const bridgePut = vi.fn();
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: (...a: unknown[]) => bridgeGet(...a), bridgePut: (...a: unknown[]) => bridgePut(...a) }));
const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { saveFeaturedIds, readFeaturedConfig, classifySaveError, CONFLICT_MESSAGE, PERMISSION_MESSAGE, SAVE_FAILED_MESSAGE, type ConfigSnapshot } from './featuredConfigApi';

const state = (over: Record<string, unknown> = {}) => ({
  config: { resilience: { circuitThreshold: 5 }, home: { synthesisDebateId: 's', featuredDebateIds: ['old'] }, quotas: { defaultMaxChats: 9 } },
  defaults: {}, errors: [], fileExists: true, lastModified: 'T1', ...over,
});
const opened = (over: Partial<ConfigSnapshot> = {}): ConfigSnapshot => ({ featuredDebateIds: ['old'], lastModified: 'T1', fileExists: true, ...over });
const httpError = (status: number, problem: string) => Object.assign(new Error(problem), { httpStatus: status, problem });

beforeEach(() => { vi.clearAllMocks(); bridgePut.mockResolvedValue({ ok: true, errors: [], lastModified: 'T2' }); });

describe('readFeaturedConfig', () => {
  it('returns the featured ids, lastModified and whether the file exists', async () => {
    bridgeGet.mockResolvedValue(state());
    expect(await readFeaturedConfig()).toEqual({ featuredDebateIds: ['old'], lastModified: 'T1', fileExists: true });
    expect(bridgeGet).toHaveBeenCalledWith('/api/admin/config');
  });
  it('reads a pool of three ids whole, in order (not just the first)', async () => {
    bridgeGet.mockResolvedValue(state({ config: { home: { featuredDebateIds: ['a', 'b', 'c'] } } }));
    expect((await readFeaturedConfig()).featuredDebateIds).toEqual(['a', 'b', 'c']);
    bridgeGet.mockResolvedValue(state({ config: { home: { featuredDebateIds: ['x', 'y'] } } }));
    expect((await readFeaturedConfig()).featuredDebateIds).toEqual(['x', 'y']);
  });
  it('treats a missing or malformed home key as no featured ids', async () => {
    bridgeGet.mockResolvedValue(state({ config: {} }));
    expect((await readFeaturedConfig()).featuredDebateIds).toEqual([]);
    bridgeGet.mockResolvedValue(state({ config: { home: { featuredDebateIds: 'x' } } }));
    expect((await readFeaturedConfig()).featuredDebateIds).toEqual([]);
  });
});

describe('saveFeaturedIds', () => {
  it('writes only home.featuredDebateIds, from the fresh read, in the { config, expectedLastModified } shape', async () => {
    bridgeGet.mockResolvedValue(state());
    const out = await saveFeaturedIds(['a', 'b'], opened());
    expect(out).toEqual({ ok: true });
    expect(bridgePut).toHaveBeenCalledTimes(1);
    const [path, body] = bridgePut.mock.calls[0];
    expect(path).toBe('/api/admin/config');
    expect(body.expectedLastModified).toBe('T1');
    expect(body.config.home).toEqual({ synthesisDebateId: 's', featuredDebateIds: ['a', 'b'] });
    expect(body.config.resilience).toEqual({ circuitThreshold: 5 });
    expect(body.config.quotas).toEqual({ defaultMaxChats: 9 });
  });

  it('creates the home key when the config has none, and can save an empty list (automatic)', async () => {
    bridgeGet.mockResolvedValue(state({ config: { quotas: { defaultMaxChats: 9 } } }));
    await saveFeaturedIds([], opened({ featuredDebateIds: [] }));
    expect(bridgePut.mock.calls[0][1].config.home).toEqual({ featuredDebateIds: [] });
  });

  it('does not mutate the read it got', async () => {
    const s = state();
    bridgeGet.mockResolvedValue(s);
    await saveFeaturedIds(['z'], opened());
    expect(s.config.home.featuredDebateIds).toEqual(['old']);
  });

  it('refuses without writing when the config changed since the dialog opened', async () => {
    bridgeGet.mockResolvedValue(state({ lastModified: 'T9' }));
    const out = await saveFeaturedIds(['a'], opened());
    expect(out).toEqual({ ok: false, kind: 'conflict', message: CONFLICT_MESSAGE });
    expect(bridgePut).not.toHaveBeenCalled();
  });

  it('refuses when a file exists but reports no lastModified (null is never "the same" as null)', async () => {
    bridgeGet.mockResolvedValue(state({ lastModified: null }));
    const out = await saveFeaturedIds(['a'], opened({ lastModified: null }));
    expect(out).toMatchObject({ ok: false, kind: 'conflict' });
    expect(bridgePut).not.toHaveBeenCalled();
  });

  it('with no config file on either read, saves and sends expectedLastModified null', async () => {
    bridgeGet.mockResolvedValue(state({ fileExists: false, lastModified: null }));
    const out = await saveFeaturedIds(['a'], opened({ fileExists: false, lastModified: null }));
    expect(out).toEqual({ ok: true });
    expect(bridgePut.mock.calls[0][1].expectedLastModified).toBeNull();
  });

  it('refuses when the file appeared or vanished between the two reads', async () => {
    bridgeGet.mockResolvedValue(state({ fileExists: true, lastModified: 'T1' }));
    expect(await saveFeaturedIds(['a'], opened({ fileExists: false, lastModified: null }))).toMatchObject({ kind: 'conflict' });
    bridgeGet.mockResolvedValue(state({ fileExists: false, lastModified: null }));
    expect(await saveFeaturedIds(['a'], opened())).toMatchObject({ kind: 'conflict' });
    expect(bridgePut).not.toHaveBeenCalled();
  });

  it("the server's 409 config_conflict is the same refusal", async () => {
    bridgeGet.mockResolvedValue(state());
    bridgePut.mockRejectedValue(httpError(409, 'PUT /api/admin/config failed with HTTP 409: {"code":"config_conflict","errors":[],"lastModified":"T5"}'));
    expect(await saveFeaturedIds(['a'], opened())).toEqual({ ok: false, kind: 'conflict', message: CONFLICT_MESSAGE });
  });

  it('a 403 is the permission message; any other failure is the generic one, and both are recorded', async () => {
    bridgeGet.mockResolvedValue(state());
    bridgePut.mockRejectedValue(httpError(403, 'forbidden'));
    expect(await saveFeaturedIds(['a'], opened())).toEqual({ ok: false, kind: 'permission', message: PERMISSION_MESSAGE });
    bridgePut.mockRejectedValue(httpError(500, 'boom'));
    expect(await saveFeaturedIds(['a'], opened())).toEqual({ ok: false, kind: 'failed', message: SAVE_FAILED_MESSAGE });
    expect(record).toHaveBeenCalledTimes(2);
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'home-featured-editor', level: 'warn' });
    expect(record.mock.calls[1][0]).toMatchObject({ level: 'error' });
  });

  it('a failing re-read is a generic failure, not a throw, and nothing is written', async () => {
    bridgeGet.mockRejectedValue(new Error('network'));
    expect(await saveFeaturedIds(['a'], opened())).toMatchObject({ ok: false, kind: 'failed' });
    expect(bridgePut).not.toHaveBeenCalled();
  });
});

describe('classifySaveError', () => {
  it('a 409 that is not config_conflict is a generic failure (for example save_in_progress)', () => {
    expect(classifySaveError(httpError(409, '{"code":"save_in_progress"}')).kind).toBe('failed');
  });
  it('a 401 is the permission message too', () => {
    expect(classifySaveError(httpError(401, 'x')).kind).toBe('permission');
  });
});
