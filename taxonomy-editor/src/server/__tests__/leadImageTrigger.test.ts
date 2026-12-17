// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2279: the hosted trigger of the lead image pick. Fakes stand in for the stored debate, the pick, the store and the save.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const logWarn = vi.hoisted(() => vi.fn());
const logInfo = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { server: { warn: logWarn, info: logInfo, error: vi.fn(), debug: vi.fn() } } }));

import { createLeadImageTrigger, leadImageFetchOver, savedBodyCarriesSynthesis, type LeadImageTriggerDeps } from '../leadImageTrigger.js';

const SYNTH = { speaker: 'system', type: 'concluding', metadata: { synthesis: { cruxes: ['c'] } } };
const dueDebate = (over: Record<string, unknown> = {}) => ({ id: 'd1', title: 'STORED TITLE', topic: { final: 'topic final' }, transcript: [SYNTH], _saveVersion: 4, ...over });
const IMAGE = { source: 'openverse', sha256: 'a'.repeat(64) };
const OK_RESULT = { lead_image: IMAGE, attempt: { at: 't', outcome: 'stored' } } as never;
const FAILED_RESULT = { attempt: { at: 't', outcome: 'fetch-failed', query: 'q' } } as never;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise<void>((r) => setImmediate(r)); };

interface Rig { deps: LeadImageTriggerDeps; saved: { debateId: string; fields: Record<string, unknown>; version: number }[]; pick: ReturnType<typeof vi.fn>; stored: { value: Record<string, unknown> | null }; warns: string[] }
function rig(over: Partial<LeadImageTriggerDeps> = {}): Rig {
  const stored = { value: dueDebate() as Record<string, unknown> | null };
  const saved: Rig['saved'] = [];
  const warns: string[] = [];
  const pick = vi.fn(async () => OK_RESULT);
  const deps: LeadImageTriggerDeps = {
    enabled: () => true, isAnonymous: () => false, userId: () => 'alice',
    loadStored: async () => (stored.value === null ? null : { ...stored.value }),
    allow: () => true,
    fetch: async () => ({ ok: false, reason: 'unused' }),
    storeFor: () => ({ write: async () => undefined }),
    pick: pick as never,
    saveFields: async (debateId, fields, version) => { saved.push({ debateId, fields, version }); },
    warn: (m) => warns.push(m),
    ...over,
  };
  return { deps, saved, pick, stored, warns };
}

beforeEach(() => { logWarn.mockClear(); logInfo.mockClear(); });

describe('a due pick', () => {
  it('runs in the background, searches for the STORED title, and saves both fields at the stored version', async () => {
    const r = rig(); const t = createLeadImageTrigger(r.deps);
    expect(t.after('d1')).toBeUndefined(); // returns at once
    await flush();
    expect(r.pick).toHaveBeenCalledTimes(1);
    expect(r.pick.mock.calls[0][1]).toEqual({ debateId: 'd1', title: 'STORED TITLE' });
    expect(r.saved).toHaveLength(1);
    expect(r.saved[0].version).toBe(4);
    expect(r.saved[0].debateId).toBe('d1');
    expect(r.saved[0].fields).toEqual({ lead_image: IMAGE, lead_image_attempt: expect.objectContaining({ outcome: 'stored' }) }); // ONLY the two fields: the debate itself is never rewritten
  });

  it('a failed pick writes only the attempt, never a lead_image', async () => {
    const r = rig(); r.pick.mockResolvedValue(FAILED_RESULT);
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(r.saved).toHaveLength(1);
    expect(r.saved[0].fields).toMatchObject({ lead_image_attempt: { outcome: 'fetch-failed' } });
    expect(r.saved[0].fields).not.toHaveProperty('lead_image');
  });

  it('hands the pick the guarded fetch and the store of THIS debate', async () => {
    const storeFor = vi.fn(() => ({ write: async () => undefined }));
    const fetch = vi.fn();
    const r = rig({ storeFor, fetch: fetch as never });
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(storeFor).toHaveBeenCalledWith('d1');
    expect((r.pick.mock.calls[0][0] as { fetch: unknown }).fetch).toBe(fetch);
  });
});

describe('one log line per finished pick (t/2287 b)', () => {
  const finished = () => logInfo.mock.calls.filter((c) => c[1] === 'Lead image: pick finished');

  it('a stored pick logs its outcome, winning step and searches, and nothing that identifies the debate', async () => {
    const r = rig(); r.pick.mockResolvedValue({ lead_image: IMAGE, attempt: { at: 't', outcome: 'stored', query: 'SECRET QUERY' }, step: 'two-terms', searches: 2 } as never);
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(finished()).toHaveLength(1);
    expect(finished()[0][0]).toEqual({ component: 'lead-image', outcome: 'stored', step: 'two-terms', searches: 2 });
    expect(JSON.stringify(finished())).not.toMatch(/SECRET QUERY|STORED TITLE|d1/);
  });

  it('a pick that reached the phrase call also logs the outcome and reason of that call', async () => {
    const r = rig(); r.pick.mockResolvedValue({ attempt: { at: 't', outcome: 'no-match' }, searches: 3, phraseCall: { outcome: 'no-usable-phrase', reason: 'capital', phrases: ['SECRET PHRASE'] } } as never);
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(finished()[0][0]).toEqual({ component: 'lead-image', outcome: 'no-match', searches: 3, phraseOutcome: 'no-usable-phrase', phraseReason: 'capital' });
    expect(JSON.stringify(finished())).not.toContain('SECRET PHRASE');
  });

  it('a pick with no step or counts logs only its outcome, and a pick that is not due logs nothing', async () => {
    const r = rig(); r.pick.mockResolvedValue(FAILED_RESULT);
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(finished()[0][0]).toEqual({ component: 'lead-image', outcome: 'fetch-failed' });
    logInfo.mockClear();
    const r2 = rig({ loadStored: async () => dueDebate({ lead_image_attempt: { outcome: 'stored' } }) as never });
    createLeadImageTrigger(r2.deps).after('d1'); await flush();
    expect(finished()).toHaveLength(0);
  });
});

describe('not due: nothing runs and nothing is charged', () => {
  it.each([
    ['no synthesis yet', dueDebate({ transcript: [{ speaker: 'a', type: 'opening' }] })],
    ['a lead_image already stored', dueDebate({ lead_image: IMAGE })],
    ['an attempt already recorded (searched once)', dueDebate({ lead_image_attempt: { at: 't', outcome: 'no-match' } })],
  ])('%s', async (_n, debate) => {
    const allow = vi.fn(() => true);
    const r = rig({ allow }); r.stored.value = debate;
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(r.pick).not.toHaveBeenCalled();
    expect(allow).not.toHaveBeenCalled();
    expect(r.saved).toHaveLength(0);
  });

  it('a debate that is not stored', async () => {
    const r = rig(); r.stored.value = null;
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(r.pick).not.toHaveBeenCalled();
  });
});

describe('the per-save gate on the body (t/2296 item 2, t/2286 item 3)', () => {
  it('a save whose body carries no synthesis does not read the stored debate and runs nothing', async () => {
    const load = vi.fn(async () => dueDebate());
    const r = rig({ loadStored: load as never });
    createLeadImageTrigger(r.deps).after('d1', false); await flush();
    expect(load).not.toHaveBeenCalled();
    expect(r.pick).not.toHaveBeenCalled();
  });
  it('a save whose body carries a synthesis reads and picks as before', async () => {
    const load = vi.fn(async () => dueDebate());
    const r = rig({ loadStored: load as never });
    createLeadImageTrigger(r.deps).after('d1', true); await flush();
    expect(load).toHaveBeenCalled();
    expect(r.pick).toHaveBeenCalledTimes(1);
  });
  it('savedBodyCarriesSynthesis reads a full body transcript and a delta newTranscriptEntries, and nothing else', () => {
    expect(savedBodyCarriesSynthesis({ transcript: [SYNTH] })).toBe(true);
    expect(savedBodyCarriesSynthesis({ newTranscriptEntries: [SYNTH] })).toBe(true);
    expect(savedBodyCarriesSynthesis({ transcript: [{ speaker: 'a' }] })).toBe(false);
    expect(savedBodyCarriesSynthesis({ newTranscriptEntries: [{ metadata: { synthesis: null } }] })).toBe(false);
    expect(savedBodyCarriesSynthesis({ changedFields: { transcript: [SYNTH] } })).toBe(false);
    expect(savedBodyCarriesSynthesis(null)).toBe(false);
    expect(savedBodyCarriesSynthesis({ transcript: 'x' })).toBe(false);
  });
});

describe('the guards', () => {
  it('an anonymous session gets nothing, and the stored debate is not even read', async () => {
    const loadStored = vi.fn(async () => dueDebate());
    const r = rig({ isAnonymous: () => true, loadStored });
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(loadStored).not.toHaveBeenCalled();
    expect(r.pick).not.toHaveBeenCalled();
  });

  it('a local deployment gets nothing (the desktop app has its own trigger)', async () => {
    const r = rig({ enabled: () => false });
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(r.pick).not.toHaveBeenCalled();
  });

  it.each(['', '../x', 'a/b', 'a b', 'd1.json'])('an id that is not a plain id (%j) is ignored', async (id) => {
    const r = rig();
    createLeadImageTrigger(r.deps).after(id); await flush();
    expect(r.pick).not.toHaveBeenCalled();
  });

  it('one pick in flight per user and debate: a second call while it runs does nothing, a later call after it settles is "not due"', async () => {
    let release!: (r: unknown) => void;
    const r = rig(); r.pick.mockImplementation(() => new Promise((res) => { release = res; }));
    const t = createLeadImageTrigger(r.deps);
    t.after('d1'); await flush();
    expect(t.inFlight()).toBe(1);
    t.after('d1'); t.after('d1'); await flush();
    expect(r.pick).toHaveBeenCalledTimes(1);
    release(OK_RESULT); await flush();
    expect(t.inFlight()).toBe(0);
    r.stored.value = { ...dueDebate(), lead_image: IMAGE, lead_image_attempt: { at: 't', outcome: 'stored' } }; // what the save left behind
    t.after('d1'); await flush();
    expect(r.pick).toHaveBeenCalledTimes(1);
  });

  it('a site-wide cap on concurrent picks (t/2286 item 4): over it, a pick is not started, nothing is charged, one WARN, and a later call after one settles runs', async () => {
    const releases: ((r: unknown) => void)[] = [];
    const allow = vi.fn(() => true);
    const r = rig({ maxConcurrent: 2, allow });
    r.pick.mockImplementation(() => new Promise((res) => { releases.push(res); }));
    const t = createLeadImageTrigger(r.deps);
    const ids = ['d1', 'd2', 'd3'];
    for (const id of ids) { r.deps.userId = () => `user-${id}`; r.stored.value = dueDebate({ id }); t.after(id); await flush(); }
    expect(r.pick).toHaveBeenCalledTimes(2);
    expect(t.inFlight()).toBe(2);
    expect(allow).toHaveBeenCalledTimes(2); // the third was never charged to its user
    expect(r.warns.filter((w) => w.includes('site-wide'))).toHaveLength(1);
    releases[0](OK_RESULT); await flush();
    expect(t.inFlight()).toBe(1);
    r.deps.userId = () => 'user-d3'; t.after('d3'); await flush();
    expect(r.pick).toHaveBeenCalledTimes(3);
  });

  it('with no maxConcurrent there is no site cap (the dependency is optional)', async () => {
    const r = rig(); r.pick.mockImplementation(() => new Promise(() => undefined));
    const t = createLeadImageTrigger(r.deps);
    for (const id of ['d1', 'd2', 'd3', 'd4', 'd5']) { r.deps.userId = () => `u-${id}`; t.after(id); await flush(); }
    expect(t.inFlight()).toBe(5);
  });

  it('two users, or two debates, are not blocked by each other', async () => {
    const r = rig(); const users = ['alice', 'bob']; let u = 0;
    r.deps.userId = () => users[u++ % 2];
    r.pick.mockImplementation(() => new Promise(() => undefined));
    const t = createLeadImageTrigger(r.deps);
    t.after('d1'); t.after('d1'); t.after('d2'); await flush();
    expect(t.inFlight()).toBe(3);
  });

  it('over the per-user limit: no pick, one WARN, the in-flight mark is cleared', async () => {
    const r = rig({ allow: () => false }); const t = createLeadImageTrigger(r.deps);
    t.after('d1'); await flush();
    expect(r.pick).not.toHaveBeenCalled();
    expect(r.warns.join(' ')).toMatch(/limit/);
    expect(t.inFlight()).toBe(0);
  });

  it('the limit is charged to the user who saved, once per due pick', async () => {
    const allow = vi.fn(() => true);
    const r = rig({ allow, userId: () => 'carol' });
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(allow).toHaveBeenCalledTimes(1);
    expect(allow).toHaveBeenCalledWith('carol');
  });
});

describe('failures never reach the caller', () => {
  it('a pick that throws (it should not) is a WARN with a code and no message; nothing is saved; the mark is cleared', async () => {
    const r = rig(); r.pick.mockRejectedValue(Object.assign(new Error('secret path /data/x'), { code: 'BOOM' }));
    const t = createLeadImageTrigger(r.deps);
    expect(() => t.after('d1')).not.toThrow();
    await flush();
    expect(r.saved).toHaveLength(0);
    expect(t.inFlight()).toBe(0);
    const logged = JSON.stringify(logWarn.mock.calls);
    expect(logged).toContain('BOOM');
    expect(logged).not.toContain('/data/x');
  });

  it('a deps failure while starting (userId throws) is swallowed with a WARN', () => {
    const r = rig({ userId: () => { throw new Error('no context'); } });
    expect(() => createLeadImageTrigger(r.deps).after('d1')).not.toThrow();
    expect(logWarn).toHaveBeenCalled();
  });
});

describe('the write is the server\'s own and loses to a concurrent client save', () => {
  const conflict = () => Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' });

  it('one lost race: the debate is read again and written at its NEW version', async () => {
    const r = rig(); let calls = 0;
    r.deps.saveFields = async (debateId, fields, version) => {
      calls++;
      if (calls === 1) { r.stored.value = { ...dueDebate(), _saveVersion: 5, title: 'edited meanwhile' }; throw conflict(); }
      r.saved.push({ debateId, fields, version });
    };
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(r.saved).toHaveLength(1);
    expect(r.saved[0].version).toBe(5);
    expect(Object.keys(r.saved[0].fields).sort()).toEqual(['lead_image', 'lead_image_attempt']); // the client's change is not touched: only the two fields are written
  });

  it('two lost races: the result is dropped with a WARN and nothing else is written', async () => {
    const r = rig(); let attempts = 0; r.deps.saveFields = async () => { attempts++; throw conflict(); };
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(attempts).toBe(2); // one retry, not a loop
    expect(r.warns.join(' ')).toMatch(/changed twice/);
  });

  it('a conflict from the storage layer (code version_conflict, statusCode 409) counts as a lost race', async () => {
    for (const err of [{ code: 'version_conflict' }, { statusCode: 409 }]) {
      const r = rig(); let calls = 0;
      r.deps.saveFields = async (d, fl, v) => { calls++; if (calls === 1) throw Object.assign(new Error('x'), err); r.saved.push({ debateId: d, fields: fl, version: v }); };
      createLeadImageTrigger(r.deps).after('d1'); await flush();
      expect(r.saved).toHaveLength(1);
    }
  });

  it('an HTTP 409 counts as a lost race too', async () => {
    const r = rig(); let calls = 0;
    r.deps.saveFields = async (d, fl, v) => { calls++; if (calls === 1) throw Object.assign(new Error('x'), { httpStatus: 409 }); r.saved.push({ debateId: d, fields: fl, version: v }); };
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(r.saved).toHaveLength(1);
  });

  it('any other save error is a WARN with its code and NO retry', async () => {
    const r = rig(); let calls = 0;
    r.deps.saveFields = async () => { calls++; throw Object.assign(new Error('/secret/path'), { code: 'EACCES' }); };
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(calls).toBe(1);
    const logged = JSON.stringify(logWarn.mock.calls);
    expect(logged).toContain('EACCES');
    expect(logged).not.toContain('/secret/path');
  });

  it('a debate deleted while the pick ran is not written back', async () => {
    const r = rig(); r.pick.mockImplementation(async () => { r.stored.value = null; return OK_RESULT; });
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(r.saved).toHaveLength(0);
    expect(logWarn).not.toHaveBeenCalled(); // a deleted debate is an ordinary end, not a failure
  });

  it('a debate that got a lead_image or an attempt while the pick ran is not overwritten', async () => {
    const r = rig(); r.pick.mockImplementation(async () => { r.stored.value = { ...dueDebate(), lead_image_attempt: { at: 't', outcome: 'no-match' } }; return OK_RESULT; });
    createLeadImageTrigger(r.deps).after('d1'); await flush();
    expect(r.saved).toHaveLength(0);
  });
});

describe('leadImageFetchOver', () => {
  it('passes the cap and timeout, returns bytes and the final URL, and nothing else', async () => {
    const binary = vi.fn(async () => ({ ok: true as const, bytes: Uint8Array.from([1]), finalUrl: 'https://api.openverse.org/x', contentType: 'image/jpeg', extra: 1 }));
    const got = await leadImageFetchOver(binary as never)('https://api.openverse.org/x', { maxBytes: 100, timeoutMs: 5 });
    expect(binary).toHaveBeenCalledWith('https://api.openverse.org/x', { maxBytes: 100, timeoutMs: 5 });
    expect(got).toEqual({ ok: true, bytes: Uint8Array.from([1]), finalUrl: 'https://api.openverse.org/x' });
  });
  it('forwards EVERY option the pick sends: httpsOnly, allowedPorts and maxRedirects reach the guarded fetch as they are', async () => {
    const binary = vi.fn(async () => ({ ok: true as const, bytes: Uint8Array.from([1]), finalUrl: 'https://api.openverse.org/x' }));
    const opts = { maxBytes: 262144, timeoutMs: 5000, httpsOnly: true, allowedPorts: [443], maxRedirects: 0 };
    await leadImageFetchOver(binary as never)('https://api.openverse.org/x', opts as never);
    expect(binary).toHaveBeenCalledTimes(1);
    expect(binary.mock.calls[0][1]).toEqual(opts);
    expect(binary.mock.calls[0][1]).not.toBe(opts); // a copy: the pick's own object is never shared
  });

  it('an http redirect hop is refused by the guarded fetch and the refusal comes back as a failure with its reason (no bytes)', async () => {
    const binary = vi.fn(async () => ({ ok: false as const, reason: 'protocol-not-allowed', status: 301 }));
    const got = await leadImageFetchOver(binary as never)('https://api.openverse.org/x', { maxBytes: 1, timeoutMs: 1, httpsOnly: true, allowedPorts: [443], maxRedirects: 3 } as never);
    expect(got).toEqual({ ok: false, reason: 'protocol-not-allowed', status: 301 });
  });

  it('a failure keeps its reason and its HTTP status, and nothing else the guarded fetch returned (t/2412)', async () => {
    const binary = vi.fn(async () => ({ ok: false as const, reason: 'http-error', status: 403, url: 'https://x/secret?k=1', body: 'SECRET' }));
    expect(await leadImageFetchOver(binary as never)('https://x', { maxBytes: 1, timeoutMs: 1 })).toEqual({ ok: false, reason: 'http-error', status: 403 });
  });
  it('a failure with no status carries none (a reason alone, as before)', async () => {
    const binary = vi.fn(async () => ({ ok: false as const, reason: 'timeout' }));
    expect(await leadImageFetchOver(binary as never)('https://x', { maxBytes: 1, timeoutMs: 1 })).toEqual({ ok: false, reason: 'timeout' });
  });
});
