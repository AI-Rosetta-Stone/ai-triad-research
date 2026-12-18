// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/903 (SO p/252#114): a flight-recorder dump keeps its SUBJECT. The upload stamps the uploader's identity classes into the
// client dump's header as `uploaded_by`; the merged header shows them as `client_source.uploaded_by`, next to the downloader's
// `server_source.requested_by`. Classes only: never a name, email, storage id or stable id.
// Part 1 is the pure stamp and projection; part 2 goes through the real upload and download routes under real request contexts
// (user A uploads, admin B downloads), with an in-memory dump backend.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const DUMP_ID = '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a77';
const h = vi.hoisted(() => ({ files: new Map<string, string>() }));
const norm = (p: string) => p.replace(/\\/g, '/');

vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), STORAGE_MODE: 'github-api' }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    // a seeded file is found by its file name, wherever the route puts the dump directory
    readFile: async (p: string) => { const k = [...h.files.keys()].find(key => norm(p) === key || norm(p).endsWith('/' + key)); return k === undefined ? null : h.files.get(k)!; },
    readFileWithVersion: async (p: string) => { const k = [...h.files.keys()].find(key => norm(p) === key || norm(p).endsWith('/' + key)); return k === undefined ? null : { content: h.files.get(k)!, version: `v${h.files.get(k)!.length}` }; }, // t/2319: the index is updated conditionally
    writeFile: async (p: string, data: string) => { h.files.set(norm(p), data); },
    deleteFile: async (p: string) => { h.files.delete(norm(p)); },
    listDirectory: async () => [],
    exists: async (p: string) => h.files.has(norm(p)),
  }),
}));
vi.mock('../security/quotas.js', () => ({ getQuotaLimits: () => ({ maxChats: 10, maxDebates: 15, maxOpEds: 5, maxBriefExports: 3 }) }));
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), fr: l(), ai: l(), security: l(), storage: l() }, getRequestId: () => 'req-t903', getRequestTopicId: () => 'ai-policy' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerDiagnosticsRoutes } from '../routes/diagnostics.js';
import { runWithUser } from '../security/userContext.js';
import { stampUploadedBy, projectUploadedBy } from '../flightRecorderDumps.js';

const CLASSES = { auth: { in_request: true, idp: 'github', has_stable_id: true, is_admin: false, has_session_branch: false }, quota: { tier: 'default' } };
const line = (o: object) => JSON.stringify(o);

describe('stampUploadedBy (pure)', () => {
  const body = [line({ _type: 'header', timestamp: 't' }), line({ _type: 'event', n: 1 }), line({ _type: 'event', n: 2 })].join('\n');

  it('stamps the header line and leaves every other byte alone', () => {
    const out = stampUploadedBy(body, CLASSES);
    const [first, ...rest] = out.split('\n');
    expect(JSON.parse(first)).toEqual({ _type: 'header', timestamp: 't', uploaded_by: CLASSES });
    expect(rest.join('\n')).toBe(body.split('\n').slice(1).join('\n'));
  });

  it('overwrites an uploaded_by the client put in its own header', () => {
    const forged = line({ _type: 'header', uploaded_by: { auth: { is_admin: true } } }) + '\n' + line({ _type: 'event' });
    const first = JSON.parse(stampUploadedBy(forged, CLASSES).split('\n')[0]);
    expect(first.uploaded_by).toEqual(CLASSES);
  });

  it('a dump whose first line is not a header, or is not JSON, is returned unchanged', () => {
    const noHeader = line({ _type: 'event' }) + '\n' + line({ _type: 'event' });
    expect(stampUploadedBy(noHeader, CLASSES)).toBe(noHeader);
    expect(stampUploadedBy('not json\n{}', CLASSES)).toBe('not json\n{}');
    expect(stampUploadedBy('', CLASSES)).toBe('');
  });

  it('a header-only dump (no newline) is stamped too', () => {
    expect(JSON.parse(stampUploadedBy(line({ _type: 'header' }), CLASSES)).uploaded_by).toEqual(CLASSES);
  });

  // SO p/252#147: the merge keeps the LAST header line wherever it sits, so every header line must carry the server's stamp.
  const forgedClasses = { auth: { in_request: true, idp: 'github', has_stable_id: true, is_admin: true, has_session_branch: true }, quota: { tier: 'admin' } };
  const parsedLines = (s: string) => s.split('\n').map(l => JSON.parse(l) as Record<string, unknown>);

  it('a normal first header plus a LATER forged header line: both carry the server stamp', () => {
    const dump = [line({ _type: 'header', timestamp: 't' }), line({ _type: 'event', n: 1 }), line({ _type: 'header', uploaded_by: forgedClasses })].join('\n');
    const out = parsedLines(stampUploadedBy(dump, CLASSES));
    expect(out[0].uploaded_by).toEqual(CLASSES);
    expect(out[2].uploaded_by).toEqual(CLASSES);
    expect(out[1]).toEqual({ _type: 'event', n: 1 });
  });

  it('a non-header first line with the header on line 2 is stamped', () => {
    const dump = [line({ _type: 'event', n: 0 }), line({ _type: 'header', uploaded_by: forgedClasses })].join('\n');
    const out = parsedLines(stampUploadedBy(dump, CLASSES));
    expect(out[0]).toEqual({ _type: 'event', n: 0 });
    expect(out[1].uploaded_by).toEqual(CLASSES);
  });

  it('a header whose _type is written with a JSON escape is stamped (the merge parser reads it as a header)', () => {
    const dump = [line({ _type: 'event' }), '{"_type":"head\\u0065r","uploaded_by":{"auth":{"is_admin":true}}}'].join('\n');
    expect(parsedLines(stampUploadedBy(dump, CLASSES))[1].uploaded_by).toEqual(CLASSES);
  });

  it('every non-header line is byte-for-byte unchanged, blank lines included', () => {
    const odd = '{"_type":"event",  "n":1}';
    const dump = [line({ _type: 'header' }), odd, '', line({ _type: 'header' })].join('\n');
    const out = stampUploadedBy(dump, CLASSES).split('\n');
    expect(out[1]).toBe(odd);
    expect(out[2]).toBe('');
    expect(out).toHaveLength(4);
  });
});

describe('projectUploadedBy (pure): a stored header is untrusted', () => {
  it('passes the fixed class fields and nothing else', () => {
    const noisy = { auth: { ...CLASSES.auth, email: 'a@b.c', storage_id: 'u1' }, quota: { tier: 'default', extra: 1 }, principal: 'a@b.c' };
    expect(projectUploadedBy(noisy)).toEqual(CLASSES);
  });

  it.each([
    ['no object', undefined], ['a string', 'x'], ['no quota', { auth: CLASSES.auth }], ['no auth', { quota: CLASSES.quota }],
    ['in_request not boolean', { auth: { ...CLASSES.auth, in_request: 'yes' }, quota: CLASSES.quota }],
    ['idp is an object', { auth: { ...CLASSES.auth, idp: { a: 1 } }, quota: CLASSES.quota }],
    ['is_admin is a string', { auth: { ...CLASSES.auth, is_admin: 'true' }, quota: CLASSES.quota }],
    ['unknown quota tier', { auth: CLASSES.auth, quota: { tier: 'superuser' } }],
  ])('refuses: %s', (_name, raw) => {
    expect(projectUploadedBy(raw)).toBeUndefined();
  });

  it.each(['github', 'google', 'aad', 'anonymous', 'unknown'])('shows the known identity provider %s as it is', (idp) => {
    expect(projectUploadedBy({ auth: { ...CLASSES.auth, idp }, quota: CLASSES.quota })?.auth.idp).toBe(idp);
  });

  it.each(['someone@example.com', 'x'.repeat(33), 'twitter', ''])('shows any other provider string (%j) as "other", never as written', (idp) => {
    expect(projectUploadedBy({ auth: { ...CLASSES.auth, idp }, quota: CLASSES.quota })?.auth.idp).toBe('other');
  });

  it('accepts null classes (a background dump outside any request)', () => {
    const bg = { auth: { in_request: false, idp: null, has_stable_id: null, is_admin: null, has_session_branch: null }, quota: { tier: null } };
    expect(projectUploadedBy(bg)).toEqual(bg);
  });
});

// ── Part 2: the real routes ─────────────────────────────────────────────────────────────────────────────────

const routes: Array<{ method: string; path: string; handler: Handler }> = [];
registerDiagnosticsRoutes(createRouter(routes), { serverRecorder: { buildDump: () => ({ ndjson: '' }) }, defaultTopicId: 'ai-policy' } as never);
const upload = routes.find(r => r.method === 'POST' && r.path === '/api/flight-recorder/dump')!.handler;
const downloadMerged = routes.find(r => r.method === 'GET' && r.path === '/api/flight-recorder/download-merged/:dumpId')!.handler;

const USER_A = { principalName: 'someone@example.com', idp: 'google', storageUserId: 'someone+example.com', isAnonymous: false };
const ADMIN_B = { principalName: 'admin-b', idp: 'github', storageUserId: 'admin-b', isAnonymous: false, stableId: 'github:1' };

function fakeRes() {
  const out: { status?: number; text?: string } = {};
  const res = { writeHead: (s: number) => { out.status = s; }, end: (t?: string) => { out.text = t; }, setHeader: () => {}, writableEnded: false, headersSent: false } as unknown as ServerResponse;
  return { res, out };
}
async function uploadAs(user: object, ndjson: string): Promise<number> {
  const { res, out } = fakeRes();
  const req = { url: '/api/flight-recorder/dump', headers: {}, method: 'POST' } as unknown as IncomingMessage;
  await runWithUser(user as never, () => upload(req, res, { ndjson, dumpId: DUMP_ID }));
  return out.status ?? 200;
}
async function downloadAs(user: object): Promise<{ status: number; header: Record<string, unknown>; text: string }> {
  const { res, out } = fakeRes();
  const req = { url: `/api/flight-recorder/download-merged/${DUMP_ID}`, headers: {}, method: 'GET', params: { dumpId: DUMP_ID } } as unknown as IncomingMessage;
  await runWithUser(user as never, () => downloadMerged(req, res, null));
  const text = out.text ?? '';
  return { status: out.status ?? 200, header: JSON.parse(text.split('\n')[0] || '{}'), text };
}

const savedAdmin = process.env.ADMIN_USERS;
beforeEach(() => { process.env.ADMIN_USERS = 'github:1'; h.files.clear(); });
afterEach(() => { if (savedAdmin === undefined) delete process.env.ADMIN_USERS; else process.env.ADMIN_USERS = savedAdmin; });

describe('t/903 through the real upload and download routes', () => {
  const clientDump = [line({ _type: 'header', timestamp: '2026-12-01T00:00:00Z', uptime_ms: 1 }), line({ _type: 'event', type: 'x', _wall: 1 })].join('\n');

  it("user A uploads, admin B downloads: A's classes under client_source.uploaded_by, B's under server_source.requested_by", async () => {
    expect(await uploadAs(USER_A, clientDump)).toBe(200);
    const { status, header, text } = await downloadAs(ADMIN_B);
    expect(status).toBe(200);
    expect(header.client_source).toEqual({
      uploaded_by: { auth: { in_request: true, idp: 'google', has_stable_id: false, is_admin: false, has_session_branch: false }, quota: { tier: 'default' } },
    });
    const requestedBy = (header.server_source as { requested_by: { auth: { idp: string; is_admin: boolean } } }).requested_by;
    expect(requestedBy.auth).toMatchObject({ idp: 'github', is_admin: true });
    expect(text).not.toContain('someone'); // no principal, email or storage id anywhere in the merged dump
    expect(text).not.toContain('admin-b');
  });

  it("the stored client dump itself carries the stamp (the stamp is at upload, not only at merge)", async () => {
    await uploadAs(USER_A, clientDump);
    const stored = [...h.files.entries()].find(([k]) => k.endsWith(`client-${DUMP_ID}.jsonl`))![1];
    expect(JSON.parse(stored.split('\n')[0]).uploaded_by.auth.idp).toBe('google');
    expect(stored.split('\n').slice(1).join('\n')).toBe(clientDump.split('\n').slice(1).join('\n'));
  });

  it('a client-forged uploaded_by in its own header is replaced by the server stamp', async () => {
    const forged = [line({ _type: 'header', uploaded_by: { auth: { in_request: true, idp: 'github', has_stable_id: true, is_admin: true, has_session_branch: true }, quota: { tier: 'admin' } } }), line({ _type: 'event', _wall: 1 })].join('\n');
    await uploadAs(USER_A, forged);
    const { header } = await downloadAs(ADMIN_B);
    expect((header.client_source as { uploaded_by: { auth: { is_admin: boolean; idp: string } } }).uploaded_by.auth).toMatchObject({ is_admin: false, idp: 'google' });
  });

  it('through the real routes: a later forged header line, and a header on line 2 behind a non-header first line, show the server stamp, not the claimed classes', async () => {
    const claimed = { auth: { in_request: true, idp: 'github', has_stable_id: true, is_admin: true, has_session_branch: true }, quota: { tier: 'admin' } };
    for (const dump of [
      [line({ _type: 'header', timestamp: 't' }), line({ _type: 'event', _wall: 1 }), line({ _type: 'header', uploaded_by: claimed })].join('\n'),
      [line({ _type: 'event', _wall: 1 }), line({ _type: 'header', uploaded_by: claimed })].join('\n'),
    ]) {
      h.files.clear();
      await uploadAs(USER_A, dump);
      const { header } = await downloadAs(ADMIN_B);
      expect((header.client_source as { uploaded_by: { auth: Record<string, unknown>; quota: { tier: string } } }).uploaded_by).toEqual({
        auth: { in_request: true, idp: 'google', has_stable_id: false, is_admin: false, has_session_branch: false }, quota: { tier: 'default' },
      });
    }
  });

  it('a stored header with extra or malformed uploaded_by fields is projected at merge: nothing but the class fields is shown', async () => {
    const tampered = [line({ _type: 'header', uploaded_by: { auth: { in_request: true, idp: 'google', has_stable_id: false, is_admin: false, has_session_branch: false, email: 'leak@example.com' }, quota: { tier: 'default', note: 'leak' }, principal: 'leak@example.com' } }), line({ _type: 'event', _wall: 1 })].join('\n');
    h.files.set(`client-${DUMP_ID}.jsonl`, tampered);
    const { header, text } = await downloadAs(ADMIN_B);
    expect(header.client_source).toEqual({ uploaded_by: { auth: { in_request: true, idp: 'google', has_stable_id: false, is_admin: false, has_session_branch: false }, quota: { tier: 'default' } } });
    expect(text).not.toContain('leak');
  });

  it('a dump with no uploaded_by (an old upload) merges with no client_source at all', async () => {
    h.files.set(`client-${DUMP_ID}.jsonl`, clientDump);
    const { header } = await downloadAs(ADMIN_B);
    expect(header.client_source).toBeUndefined();
  });
});
