// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/184 (+ t/447, Security t/923#2 conditions): the community draft HTTP layer through the REAL handlers
// (registerCommunityDraftRoutes), the REAL DraftStore over an in-memory backend, the real rate limiter, and real request
// contexts (runWithUser). Stubbed: the storage backend, the taxonomy files, the logger (it records every call so a test
// can prove no client IP is ever logged) and the flight recorder.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Readable } from 'stream';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ files: new Map<string, string>(), logs: [] as unknown[], taxonomyEmpty: false, taxonomyThrows: [] as string[], reads: [] as string[] }));
const norm = (p: string): string => p.replace(/\\/g, '/');

vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  const level = () => (...args: unknown[]) => { h.logs.push(args); };
  const channel = new Proxy({}, { get: () => level() });
  return { ...real, log: new Proxy({}, { get: () => channel }), getRequestId: () => 'req-t184' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (e: unknown) => { h.logs.push(e); } }), setGlobalRecorder: vi.fn(),
}));
vi.mock('../storage/fileIO.js', async (orig) => {
  const real = await orig<typeof import('../storage/fileIO.js')>();
  const TAXONOMY: Record<string, unknown> = {
    accelerationist: { nodes: [{ id: 'acc-beliefs-004', label: 'Regulatory process' }] },
    skeptic: { nodes: [{ id: 'skp-beliefs-029', label: 'Precaution under uncertainty' }] },
    safetyist: { nodes: [] }, situations: { nodes: [] },
    utilities: { nodes: [{ id: 'utl-beliefs-001', label: 'Build capacity' }, { id: 'cc-beliefs-001', label: 'Cross' }, { id: 'zzz-beliefs-001', label: 'Stray' }] }, regulators: { nodes: [] },
  };
  const backend = {
    readFile: async (p: string) => h.files.get(norm(p)) ?? null,
    writeFile: async (p: string, c: string) => { h.files.set(norm(p), c); },
    deleteFile: async (p: string) => { h.files.delete(norm(p)); },
    exists: async (p: string) => h.files.has(norm(p)),
    listDirectory: async (dir: string) => {
      const prefix = `${norm(dir)}/`;
      return [...new Set([...h.files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length).split('/')[0]))];
    },
  };
  return {
    ...real,
    getUserContentBackend: () => backend,
    readTaxonomyFile: async (f: string) => {
      h.reads.push(f);
      if (h.taxonomyThrows.includes(f)) throw new Error(`cannot read ${f}`);
      return h.taxonomyEmpty ? { nodes: [] } : (TAXONOMY[f] ?? { nodes: [] });
    },
    writeFileIfAbsentStrict: async (_b: unknown, p: string, c: string) => {
      if (h.files.has(norm(p))) return 'exists';
      h.files.set(norm(p), c); return 'created';
    },
  };
});
vi.mock('../community/submitterPseudonym.js', async (orig) => ({
  ...(await orig<typeof import('../community/submitterPseudonym.js')>()), communityPseudonym: () => 'Contributor-1234',
}));

import { createRouter, type Handler } from '../httpKit.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';
import { registerCommunityDraftRoutes, _resetDraftNodeMapForTest, loadNodesById, DRAFT_BODY_MAX_BYTES, DRAFT_POSTS_PER_IP_PER_MINUTE, DRAFT_REVIEW_LINK_PREFIX } from '../routes/communityDraft.js';
import { isDraftId, getDraftStore, startDraftSweeper, DRAFT_GLOBAL_PENDING_CAP, DRAFT_PER_CLIENT_CAP, DRAFT_TTL_MS } from '../community/draftStore.js';
import { runWithUser } from '../security/userContext.js';
import { getConfig } from '../runtimeConfig.js';
import { computeIsPublicPath } from '../publicPaths.js';
import { classifyAnonGet, isAnonGetAllowlisted } from '../security/anonGetAllowlist.js';
import { enforceCrossOriginMutationGuard } from '../networkSecurity.js';
import { serveStatic } from '../staticServe.js';
import { makeValidResult } from '../../../../lib/inquiry/__fixtures__/validResult.js';

const routes: Array<{ method: string; path: string; handler: Handler }> = [];
registerCommunityDraftRoutes(createRouter(routes), { topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);
const find = (method: string, p: string): Handler => routes.find(r => r.method === method && r.path === p)!.handler;
const createH = find('POST', '/api/community/submit/draft');
const readH = find('GET', '/api/community/submit/draft/:draftId');
const finalizeH = find('POST', '/api/community/submit/draft/:draftId/finalize');

type User = { principalName: string; idp: string; storageUserId: string; isAnonymous: boolean; stableId?: string };
const ALICE: User = { principalName: 'alice@example.com', idp: 'google', storageUserId: 'alice-example-com', isAnonymous: false };
const BOB: User = { principalName: 'bob', idp: 'github', storageUserId: 'bob', isAnonymous: false, stableId: 'github:3' };
const ANON: User = { principalName: '', idp: '', storageUserId: 'anon-1', isAnonymous: true };

function communityResult(): Record<string, unknown> {
  const r = makeValidResult() as Record<string, unknown> & { questionDrift?: Record<string, unknown> };
  if (r.questionDrift) delete r.questionDrift.warning;
  return r;
}
const payloadJson = (): string => JSON.stringify({ result: communityResult(), note: 'please review' });
/** The valid payload padded with trailing whitespace to exactly `bytes` bytes (JSON allows it). */
const padded = (bytes: number): Buffer => {
  const base = Buffer.from(payloadJson());
  expect(base.length).toBeLessThan(bytes);
  return Buffer.concat([base, Buffer.alloc(bytes - base.length, 0x20)]);
};

let ipN = 0;
const nextIp = (): string => `198.51.100.${(++ipN % 250) + 1}`;

function mkReq(o: { method: string; url: string; ip?: string; body?: Buffer | string; headers?: Record<string, string> }): IncomingMessage {
  const stream = Readable.from(o.body === undefined ? [] : [Buffer.from(o.body)]);
  return Object.assign(stream, { method: o.method, url: o.url, headers: o.headers ?? {}, socket: { remoteAddress: o.ip ?? nextIp() } }) as unknown as IncomingMessage;
}
/** A request whose body stream must never be consumed: reading it throws. */
function mkUnreadable(o: { url: string; ip: string; headers?: Record<string, string> }): IncomingMessage {
  return {
    method: 'POST', url: o.url, headers: o.headers ?? {}, socket: { remoteAddress: o.ip },
    [Symbol.asyncIterator]() { throw new Error('the body must not be read'); },
  } as unknown as IncomingMessage;
}
function mkRes(): { res: ServerResponse; out: { status: number; headers: Record<string, string>; text: string } } {
  const out = { status: 200, headers: {} as Record<string, string>, text: '' };
  const res = {
    headersSent: false, writableEnded: false,
    setHeader: (k: string, v: unknown) => { out.headers[k.toLowerCase()] = String(v); },
    writeHead: (s: number, hd?: Record<string, unknown>) => { out.status = s; for (const [k, v] of Object.entries(hd ?? {})) out.headers[k.toLowerCase()] = String(v); },
    end: (t?: string) => { if (t !== undefined) out.text = t; },
  } as unknown as ServerResponse;
  return { res, out };
}
const parse = (text: string): Record<string, unknown> => JSON.parse(text || '{}');

async function create(body: Buffer | string, ip = nextIp(), headers?: Record<string, string>) {
  const { res, out } = mkRes();
  await createH(mkReq({ method: 'POST', url: '/api/community/submit/draft', ip, body, headers: { 'content-type': 'application/json', ...headers } }), res, null);
  return { status: out.status, headers: out.headers, text: out.text, body: parse(out.text), ip };
}
async function asUser<T>(user: User, fn: () => Promise<T>): Promise<T> { return runWithUser(user, fn); }
async function read(user: User, draftId: string) {
  const { res, out } = mkRes();
  await asUser(user, async () => readH(mkReq({ method: 'GET', url: `/api/community/submit/draft/${draftId}` }), res, null));
  return { status: out.status, text: out.text, body: parse(out.text) };
}
async function finalize(user: User, draftId: string) {
  const { res, out } = mkRes();
  await asUser(user, async () => finalizeH(mkReq({ method: 'POST', url: `/api/community/submit/draft/${draftId}/finalize` }), res, null));
  return { status: out.status, headers: out.headers, body: parse(out.text) };
}
async function createOk(ip = nextIp()): Promise<string> {
  const r = await create(payloadJson(), ip);
  expect(r.status).toBe(200);
  return r.body.draftId as string;
}

const savedCommunity = { ...getConfig().community };
beforeEach(() => { h.files.clear(); h.logs.length = 0; h.taxonomyEmpty = false; h.taxonomyThrows = []; h.reads.length = 0; _resetDraftNodeMapForTest(); });
afterEach(() => { Object.assign(getConfig().community, savedCommunity); vi.useRealTimers(); });

// t/3115: the draft body is checked against the request topic's camps.
describe('t/3115: the create checks the body against the request topic', () => {
  const energyRoutes: Array<{ method: string; path: string; handler: Handler }> = [];
  registerCommunityDraftRoutes(createRouter(energyRoutes), { topic: { current: async () => nonAiTopicContext() } } as never);
  const createEnergy = async (body: string) => {
    const { res, out } = mkRes();
    await energyRoutes.find(r => r.method === 'POST' && r.path === '/api/community/submit/draft')!.handler(
      mkReq({ method: 'POST', url: '/api/community/submit/draft', body, headers: { 'content-type': 'application/json' } }), res, null);
    return out.status;
  };

  it("accepts the topic's camps and refuses an AI camp with a 400", async () => {
    const own = payloadJson().replaceAll('skp-beliefs-029', 'utl-beliefs-001').replaceAll('"skp"', '"utl"').replaceAll('"saf"', '"reg"');
    expect(await createEnergy(own)).toBe(200);
    expect(await createEnergy(payloadJson())).toBe(400);
  });
});

describe('t/184: POST /api/community/submit/draft (anonymous create)', () => {
  it('creates a draft and returns only { draftId, link } with the relative review link', async () => {
    const r = await create(payloadJson());
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['draftId', 'link']);
    expect(isDraftId(r.body.draftId)).toBe(true);
    expect(r.body.link).toBe(`${DRAFT_REVIEW_LINK_PREFIX}${r.body.draftId}`);
    expect(DRAFT_REVIEW_LINK_PREFIX).toBe('/community/draft/');
  });

  it('a body of exactly 512 KB is accepted; one byte more is 413 and the connection closes', async () => {
    expect((await create(padded(DRAFT_BODY_MAX_BYTES))).status).toBe(200);
    const over = await create(padded(DRAFT_BODY_MAX_BYTES + 1));
    expect(over.status).toBe(413);
    expect(over.headers['connection']).toBe('close');
  });

  // SO p/252#126 (condition 1): a simple cross-origin POST (text/plain, no preflight) from a visitor's browser must not be
  // able to borrow that visitor's IP. Anything but application/json is 415 BEFORE the rate limit and the body.
  it("a non-JSON Content-Type is 415 without reading the body or spending the IP's rate-limit budget", async () => {
    const ip = nextIp();
    for (const type of ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', '']) {
      const { res, out } = mkRes();
      await createH(mkUnreadable({ url: '/api/community/submit/draft', ip, headers: type ? { 'content-type': type } : {} }), res, null); // reading would throw
      expect(out.status).toBe(415);
    }
    // 5 refusals above, then a full budget of real creates from the same IP is still available (nothing was spent).
    for (let i = 0; i < DRAFT_POSTS_PER_IP_PER_MINUTE; i++) expect((await create('not json', ip)).status).toBe(400);
    expect((await create('not json', ip)).status).toBe(429);
  });

  it('application/json with a charset parameter, in any case, is accepted', async () => {
    expect((await create(payloadJson(), nextIp(), { 'content-type': 'Application/JSON; charset=utf-8' })).status).toBe(200);
  });

  it('a declared Content-Length over the cap is refused without reading the body at all', async () => {
    const { res, out } = mkRes();
    await createH(mkUnreadable({ url: '/api/community/submit/draft', ip: nextIp(), headers: { 'content-type': 'application/json', 'content-length': String(DRAFT_BODY_MAX_BYTES + 1) } }), res, null);
    expect(out.status).toBe(413);
  });

  it('the per-IP rate limit answers 429 with Retry-After BEFORE the body is read', async () => {
    const ip = nextIp();
    for (let i = 0; i < DRAFT_POSTS_PER_IP_PER_MINUTE; i++) expect((await create('not json', ip)).status).toBe(400);
    const { res, out } = mkRes();
    await createH(mkUnreadable({ url: '/api/community/submit/draft', ip, headers: { 'content-type': 'application/json' } }), res, null); // reading it would throw
    expect(out.status).toBe(429);
    expect(Number(out.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('a bad JSON body and a schema failure are 400 and echo none of the input (413 and 429 too)', async () => {
    const canary = 'CANARY-7f3a91-do-not-echo';
    const bad = await create(`{"result": "${canary}", "note": 1}`);
    const notJson = await create(`this is not json ${canary}`);
    const huge = await create(Buffer.concat([padded(DRAFT_BODY_MAX_BYTES), Buffer.from(canary)]));
    expect([bad.status, notJson.status, huge.status]).toEqual([400, 400, 413]);
    for (const r of [bad, notJson, huge]) expect(r.text).not.toContain(canary);
  });

  it('a payload whose refs are all unknown to the taxonomy is 400 and nothing is stored (the store re-derives labels)', async () => {
    expect((await create(payloadJson())).status).toBe(200); // control: the same payload against the known taxonomy
    h.files.clear();
    h.taxonomyEmpty = true;
    _resetDraftNodeMapForTest();
    const r = await create(payloadJson());
    expect(r.status).toBe(400);
    expect(r.text).not.toContain('acc-beliefs-004'); // no input echoed
    expect([...h.files.keys()].some(k => k.startsWith('community/_drafts/'))).toBe(false);
  });

  it('an unreadable taxonomy file fails closed: 400, a WARN naming the file, and no unverified draft is stored', async () => {
    h.taxonomyThrows = ['skeptic']; // the fixture references a skeptic node, which is now unverifiable
    _resetDraftNodeMapForTest();
    const r = await create(payloadJson());
    expect(r.status).toBe(400);
    expect(JSON.stringify(h.logs)).toContain('taxonomy file unreadable');
    expect([...h.files.keys()].some(k => k.startsWith('community/_drafts/'))).toBe(false);
  });

  it(`the store's per-client cap (${DRAFT_PER_CLIENT_CAP} per 24 h) becomes a 429 for the same IP, and not for another`, async () => {
    const ip = nextIp();
    for (let i = 0; i < DRAFT_PER_CLIENT_CAP; i++) await createOk(ip);
    const sixth = await create(payloadJson(), ip);
    expect(sixth.status).toBe(429);
    expect((await create(payloadJson(), nextIp())).status).toBe(200);
  });

  it('the client id kept for that cap is the server-derived IP, and it is never logged or returned', async () => {
    const ip = '198.51.100.250';
    const draftId = await createOk(ip);
    const stored = JSON.parse(h.files.get(`community/_drafts/${draftId}.json`)!) as { clientId?: string };
    expect(stored.clientId).toBe(ip); // from the socket, never from the request body
    const got = await read(BOB, draftId);
    expect(got.status).toBe(200);
    expect(got.text).not.toContain(ip);
    expect(got.text).not.toContain('clientId');
    expect(JSON.stringify(h.logs)).not.toContain(ip);
  });

  // Security t/923#4: the create is public, so it must never bind or store an identity, even when the request carries a
  // signed-in principal or a session cookie. The only thing kept about the caller is the socket IP (for the per-client cap).
  it('the create binds no identity: a signed-in caller or a cookie changes nothing in the stored draft', async () => {
    const ip = '198.51.100.248';
    const { res, out } = mkRes();
    await asUser(ALICE, async () => createH(mkReq({
      method: 'POST', url: '/api/community/submit/draft', ip, body: payloadJson(),
      headers: { 'content-type': 'application/json', cookie: 'anon_session_id=0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11.deadbeef; session=SECRET-COOKIE-VALUE' },
    }), res, null));
    expect(out.status).toBe(200);
    const draftId = parse(out.text).draftId as string;
    const raw = h.files.get(`community/_drafts/${draftId}.json`)!;
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['clientId', 'createdAt', 'draftId', 'droppedAuthFields', 'droppedRefs', 'expiresAt', 'note', 'projection', 'topicId']);
    for (const secret of ['alice@example.com', 'alice-example-com', 'SECRET-COOKIE-VALUE', 'deadbeef', 'github:']) expect(raw).not.toContain(secret);
    expect(JSON.parse(raw).clientId).toBe(ip);
    expect(JSON.stringify(h.logs)).not.toContain('alice');
  });

  it('a client id sent in the body is ignored (the store only ever gets the socket IP)', async () => {
    const ip = '198.51.100.249';
    const forged = JSON.stringify({ result: communityResult(), note: '', clientId: 'victim-ip' });
    const r = await create(forged, ip);
    expect(r.status).toBe(400); // the strict schema refuses the unknown key outright
    expect(r.text).not.toContain('victim-ip');
    expect([...h.files.keys()].some(k => k.startsWith('community/_drafts/'))).toBe(false);
  });
});

describe('t/184: GET /api/community/submit/draft/:draftId (signed in)', () => {
  it('an anonymous caller is 401, decided in the handler', async () => {
    const draftId = await createOk();
    expect((await read(ANON, draftId)).status).toBe(401);
  });

  it('returns the stored community projection as JSON, with provenance and no fabricated trust or calibration', async () => {
    const draftId = await createOk();
    const r = await read(ALICE, draftId);
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['degraded', 'draftId', 'droppedAuthFields', 'droppedRefs', 'expiresAt', 'note', 'projection', 'provenance']);
    expect(r.body).toMatchObject({ draftId, provenance: 'client-supplied', degraded: 'unknown', note: 'please review' });
    expect(Object.keys(r.body)).not.toContain('trust');
    expect(Object.keys(r.body)).not.toContain('calibration');
  });

  it('a malformed id and an unknown id are 404 (a malformed id never reaches storage)', async () => {
    expect((await read(ALICE, 'drf_short')).status).toBe(404);
    expect((await read(ALICE, '../../etc/passwd')).status).toBe(404);
    expect((await read(ALICE, `drf_${'0'.repeat(32)}`)).status).toBe(404);
  });

  it('an expired draft is 410', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const draftId = await createOk();
    vi.setSystemTime(Date.now() + DRAFT_TTL_MS + 60_000);
    expect((await read(ALICE, draftId)).status).toBe(410);
  });
});

describe('t/184: POST /api/community/submit/draft/:draftId/finalize (signed in)', () => {
  it('an anonymous caller is 401 and the draft stays unclaimed', async () => {
    const draftId = await createOk();
    expect((await finalize(ANON, draftId)).status).toBe(401);
    expect((await read(ALICE, draftId)).status).toBe(200);
  });

  it('finalizes into a pending submission, and a second finalize (or a read) is 409', async () => {
    const draftId = await createOk();
    const done = await finalize(ALICE, draftId);
    expect(done.status).toBe(200);
    expect(typeof done.body.submissionId).toBe('string');
    expect((await finalize(BOB, draftId)).status).toBe(409);
    expect((await read(ALICE, draftId)).status).toBe(409);
  });

  it('the principal handed to the store carries the PUBLIC pseudonym as displayName, never the email or the storage id', async () => {
    const store = getDraftStore();
    const spy = vi.spyOn(store, 'finalizeDraft');
    try {
      await finalize(ALICE, await createOk());
      expect(spy).toHaveBeenCalledTimes(1);
      const principal = spy.mock.calls[0][1];
      expect(principal).toEqual({ storageUserId: ALICE.storageUserId, displayName: 'Contributor-1234' });
      expect(JSON.stringify(principal)).not.toContain('alice@example.com');
    } finally { spy.mockRestore(); }
  });

  it("the submission carries the storage id and the draft's projection, never a principal name or email", async () => {
    const draftId = await createOk();
    await finalize(ALICE, draftId);
    const sub = [...h.files.entries()].find(([k]) => k.startsWith('community/_submissions/'));
    expect(sub).toBeTruthy();
    expect(sub![1]).not.toContain('alice@example.com');
  });

  it("token A on draft B is refused: one draft's id never finalizes or reads another", async () => {
    const a = await createOk();
    const b = await createOk();
    expect((await finalize(ALICE, a)).status).toBe(200);
    expect((await read(BOB, b)).status).toBe(200); // B is untouched by A's finalize
    expect((await finalize(ALICE, `drf_${'f'.repeat(32)}`)).status).toBe(404); // an id nobody holds
    expect((await finalize(BOB, b)).status).toBe(200);
  });

  it('an expired draft is 410; the user cap is 429; a full global queue is 503 with Retry-After', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const old = await createOk();
    vi.setSystemTime(Date.now() + DRAFT_TTL_MS + 60_000);
    expect((await finalize(ALICE, old)).status).toBe(410);
    vi.useRealTimers();

    getConfig().community.maxPendingPerUser = 1;
    await finalize(ALICE, await createOk());
    expect((await finalize(ALICE, await createOk())).status).toBe(429);

    getConfig().community.maxPendingPerUser = savedCommunity.maxPendingPerUser;
    getConfig().community.globalPendingCap = 0;
    const full = await finalize(BOB, await createOk());
    expect(full.status).toBe(503);
    expect(full.headers['retry-after']).toBe('60');
  });
});

describe('t/184: Security t/923#2 conditions', () => {
  it('(4) a flood of anonymous drafts up to the global cap cannot make a signed-in finalize fail with queue_full', async () => {
    const mine = await createOk('203.0.113.200');
    for (let i = 1; i < DRAFT_GLOBAL_PENDING_CAP; i++) await createOk(`203.0.113.${i}`); // one per IP, to the cap
    const over = await create(payloadJson(), '203.0.113.201');
    expect(over.status).toBe(429); // the anonymous queue IS full: cap_reached
    const done = await finalize(ALICE, mine);
    expect(done.status).toBe(200); // the submission queue is a separate cap and is unaffected
    expect(done.body).not.toMatchObject({ error: expect.stringMatching(/queue is full/i) });
  });

  it('(6) exactly one draft route is anonymous-reachable: the create is a public path, the read and finalize are not', () => {
    const id = `drf_${'0'.repeat(32)}`;
    expect(computeIsPublicPath('/api/community/submit/draft')).toBe(true);
    expect(computeIsPublicPath(`/api/community/submit/draft/${id}`)).toBe(false);
    expect(computeIsPublicPath(`/api/community/submit/draft/${id}/finalize`)).toBe(false);
    // Sign-in only at the gate too, so it turns into a refusal when t/590 enforcement flips (Security t/923#2 condition 2).
    expect(classifyAnonGet(`/api/community/submit/draft/${id}`)).toMatchObject({
      pattern: '/api/community/submit/draft/:draftId', entry: { class: 'deny' },
    });
    expect(isAnonGetAllowlisted(`/api/community/submit/draft/${id}`).allowed).toBe(false);
  });

  it('a cross-origin POST to finalize is refused 403 by the global guard; the public create is not subject to it', () => {
    const id = `drf_${'0'.repeat(32)}`;
    const foreign = (url: string) => ({ method: 'POST', url, headers: { origin: 'https://evil.example', host: 'app.example' } }) as unknown as IncomingMessage;
    const a = mkRes();
    expect(enforceCrossOriginMutationGuard(foreign(`/api/community/submit/draft/${id}/finalize`), a.res, computeIsPublicPath(`/api/community/submit/draft/${id}/finalize`), ['https://app.example'])).toBe(true);
    expect(a.out.status).toBe(403);
    const b = mkRes();
    expect(enforceCrossOriginMutationGuard(foreign('/api/community/submit/draft'), b.res, computeIsPublicPath('/api/community/submit/draft'), ['https://app.example'])).toBe(false);
  });
});

describe('t/447: the startup sweeper (server.ts starts it once at boot and stops it in shutdown)', () => {
  const draftFiles = (): string[] => [...h.files.keys()].filter(k => /^community\/_drafts\/drf_[a-f0-9]{32}\.json$/.test(k));

  it('a tick removes an expired draft and leaves a live one; stopping it ends the ticks', async () => {
    // createDraft sweeps expired drafts itself, so build the timeline so BOTH exist when the tick runs:
    // A at t0, B at t0+20 h (A not yet expired), then t0+25 h: A is 25 h old (expired), B is 5 h old (live).
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    await createOk();
    vi.setSystemTime(Date.now() + 20 * 3_600_000);
    const live = await createOk();
    vi.setSystemTime(Date.now() + 5 * 3_600_000);
    expect(draftFiles()).toHaveLength(2);

    const stop = startDraftSweeper(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(draftFiles()).toEqual([`community/_drafts/${live}.json`]);

    // After stop(), a later expiry is no longer swept by a tick.
    stop();
    vi.setSystemTime(Date.now() + DRAFT_TTL_MS);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(draftFiles()).toHaveLength(1);
  });
});

describe('t/184: a hard load of the review link gets the SPA shell (Rosetta Stone)', () => {
  it('GET /community/draft/<id> is served index.html, not a 404', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't184-spa-'));
    try {
      fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>app</title>');
      const out = { status: 0, headers: {} as Record<string, unknown>, body: '' };
      const res = { writeHead: (s: number, hd: Record<string, unknown>) => { out.status = s; out.headers = hd; }, end: (b?: Buffer) => { out.body = String(b ?? ''); } } as unknown as ServerResponse;
      const handled = serveStatic({ method: 'GET', url: `${DRAFT_REVIEW_LINK_PREFIX}drf_${'a'.repeat(32)}` } as IncomingMessage, res, dir);
      expect(handled).toBe(true);
      expect(out.status).toBe(200);
      expect(out.headers['Content-Type']).toBe('text/html');
      expect(out.body).toContain('<title>app</title>');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('t/1969 S4: the node map comes from the topic context and is cached per topic', () => {
  const otherRoutes: Array<{ method: string; path: string; handler: Handler }> = [];
  registerCommunityDraftRoutes(createRouter(otherRoutes), { topic: { current: async () => nonAiTopicContext() } } as never);
  const otherCreate = otherRoutes.find(r => r.method === 'POST' && r.path === '/api/community/submit/draft')!.handler;
  async function createOther(body: string) {
    const { res, out } = mkRes();
    await otherCreate(mkReq({ method: 'POST', url: '/api/community/submit/draft', ip: nextIp(), body, headers: { 'content-type': 'application/json' } }), res, null);
    return out.status;
  }

  it('a non-AI topic does not read the AI camp files: a payload citing AI nodes is 400 there and 200 on the AI topic, in either order', async () => {
    expect(await createOther(payloadJson())).toBe(400);
    expect((await create(payloadJson())).status).toBe(200);
    expect(await createOther(payloadJson())).toBe(400); // the AI topic's cached map is never served for another topic
  });

  it('the AI topic is not served the map of the non-AI topic either', async () => {
    expect(await createOther(payloadJson())).toBe(400);
    _resetDraftNodeMapForTest();
    expect((await create(payloadJson())).status).toBe(200);
  });
});

describe('t/1969 S4: the node map camps, the cache key and the TTL (Quality p/17#391)', () => {
  it('a node gets the camp of its declared prefix, cc stays a reserved camp, an undeclared prefix and a situation get none', async () => {
    const map = await loadNodesById(nonAiTopicContext());
    expect(map.get('utl-beliefs-001')).toEqual({ label: 'Build capacity', camp: 'utl' });
    expect(map.get('cc-beliefs-001')).toEqual({ label: 'Cross', camp: 'cc' });
    expect(map.get('zzz-beliefs-001')).toEqual({ label: 'Stray' });
    const ai = await loadNodesById(BUILTIN_AI_CONTEXT);
    expect(ai.get('acc-beliefs-004')).toEqual({ label: 'Regulatory process', camp: 'acc' });
    expect(ai.has('utl-beliefs-001')).toBe(false);
  });

  it('the cache is keyed by topic id: the same topic is read once, another topic is read on its own', async () => {
    const energy = nonAiTopicContext();
    await loadNodesById(energy);
    const first = h.reads.length;
    expect(first).toBe(energy.camps.length + 1); // the camp files plus situations
    await loadNodesById(energy);
    expect(h.reads.length).toBe(first); // a hit
    await loadNodesById(BUILTIN_AI_CONTEXT);
    expect(h.reads.length).toBeGreaterThan(first); // another topic is not served the first topic map
  });

  it('the cache lives 60 seconds: a hit just inside, a re-read at the limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const energy = nonAiTopicContext();
      await loadNodesById(energy);
      const first = h.reads.length;
      vi.setSystemTime(Date.now() + 59_999);
      await loadNodesById(energy);
      expect(h.reads.length).toBe(first);
      vi.setSystemTime(Date.now() + 1);
      await loadNodesById(energy);
      expect(h.reads.length).toBe(first * 2);
    } finally { vi.useRealTimers(); }
  });
});
