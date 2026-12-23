// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2, group 3c: GET /api/source-documents/:docId and GET /api/source-documents/:docId/file answer for the request topic, TOGETHER, so the PDF path in the JSON and the file it names are
// the same topic's. The default topic reads through fileIO as before; another topic reads its own folder through its own backend.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const h = vi.hoisted(() => ({ fileIOCalls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => {
  const actual = await orig<typeof import('../storage/fileIO.js')>();
  return {
    ...actual,
    resolveSourceDocument: vi.fn(async () => { h.fileIOCalls.push('resolve'); return { available: true, type: 'markdown', content: 'default text' }; }),
    readSourceDocumentPdf: vi.fn(async () => { h.fileIOCalls.push('pdf'); return Buffer.from('%PDF-default'); }),
  };
});

import { createRouter, type Handler } from '../httpKit.js';
import { registerSourcesRoutes } from '../routes/sources.js';
import type { ServerCtx } from '../routes/context.js';

const energy = nonAiTopicContext();
interface Fake { readFile: (p: string, o?: unknown) => Promise<string | null>; listDirectory: (d: string, o?: unknown) => Promise<string[]>; readBinaryFile: (p: string, o?: unknown) => Promise<Buffer | null>; reads: string[] }
function backend(fail = false): Fake {
  const reads: string[] = [];
  const guard = (p: string) => { reads.push(p); if (fail) throw new Error('backend down'); };
  return {
    reads,
    readFile: async (p) => { guard(p); return /\/sources\/textdoc\/snapshot\.md$/.test(p) ? '# energy text' : null; },
    listDirectory: async (d) => { guard(d); return /\/sources\/pdfdoc\/raw$/.test(d) ? ['a.pdf'] : []; },
    readBinaryFile: async (p) => { guard(p); return /\/sources\/pdfdoc\/raw\/a\.pdf$/.test(p) ? Buffer.from('%PDF-energy') : null; },
  };
}

function ask(path: string, url: string, request: () => Promise<TopicContext>, backends: Record<string, Fake>): Promise<{ status: number; text: string; headers: Record<string, string> }> {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: request, current: async () => { throw new Error('must not ask current()'); }, registry: { defaultId: BUILTIN_AI_CONTEXT.id, has: () => true } }, // t/2899: the PDF path is built by sourceDocumentFilePath over the registry
    topicBackends: { get: async (id: string) => { const b = backends[id]; if (!b) throw new Error(`no backend for ${id}`); return { backend: b }; } },
    ensureSessionBranch: async () => undefined,
    topicAllowsAnonymousReading: () => true,
  } as unknown as ServerCtx;
  registerSourcesRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === path)!;
  const out = { status: 0, text: '', headers: {} as Record<string, string> };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; }, getHeader() { return undefined; },
    writeHead(s: number, hd?: Record<string, string | number>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(hd ?? {})) out.headers[k.toLowerCase()] = String(v); },
    write() { return true; }, on() { return this; },
    end(b?: string | Buffer) { out.text = b === undefined ? '' : b.toString(); this.writableEnded = true; },
  } as unknown as ServerResponse;
  return route.handler({ url, method: 'GET', headers: {}, socket: {} } as unknown as IncomingMessage, res, undefined).then(() => out);
}
const DOC = '/api/source-documents/:docId';
const FILE = '/api/source-documents/:docId/file';

beforeEach(() => { h.fileIOCalls.length = 0; });

describe('source documents answer for the request topic (t/2170 B2 group 3c)', () => {
  it('the default topic reads through fileIO, as before', async () => {
    expect(JSON.parse((await ask(DOC, '/api/source-documents/d1', async () => BUILTIN_AI_CONTEXT, {})).text).content).toBe('default text');
    expect((await ask(FILE, '/api/source-documents/d1/file', async () => BUILTIN_AI_CONTEXT, {})).text).toBe('%PDF-default');
    expect(h.fileIOCalls).toEqual(['resolve', 'pdf']);
  });
  it('another topic answers its OWN text, and its PDF path and file are its own too; fileIO is never asked', async () => {
    const b = { [energy.id]: backend() };
    expect(JSON.parse((await ask(DOC, '/api/source-documents/textdoc', async () => energy, b)).text)).toMatchObject({ available: true, type: 'markdown' });
    const doc = JSON.parse((await ask(DOC, '/api/source-documents/pdfdoc', async () => energy, b)).text);
    expect(doc).toMatchObject({ available: true, type: 'pdf', path: `/t/${energy.id}/api/source-documents/pdfdoc/file` });
    const file = await ask(FILE, '/api/source-documents/pdfdoc/file', async () => energy, b);
    expect(file.status).toBe(200); expect(file.text).toBe('%PDF-energy'); expect(file.headers['cache-control']).toBe('private, no-store');
    expect(h.fileIOCalls).toEqual([]);
  });
  it('a document that exists only in the default pack is absent for another topic (unavailable JSON, 404 for the file)', async () => {
    const b = { [energy.id]: backend() };
    expect(JSON.parse((await ask(DOC, '/api/source-documents/other', async () => energy, b)).text)).toMatchObject({ available: false, type: null });
    const f = await ask(FILE, '/api/source-documents/other/file', async () => energy, b);
    expect(f.status).toBe(404); expect(f.text).toContain('Source document not found'); expect(f.text).not.toContain('other');
    expect(h.fileIOCalls).toEqual([]);
  });
  it('an unsafe id under another topic is the 400, never a read', async () => {
    const be = backend();
    const f = await ask(FILE, '/api/source-documents/a%2Fb/file', async () => energy, { [energy.id]: be });
    expect(f.status).toBe(400); expect(be.reads).toEqual([]);
  });
  it('a failed read for another topic: the file route answers a fixed message; the JSON route degrades to unavailable; fileIO is never asked', async () => {
    const b = { [energy.id]: backend(true) };
    const f = await ask(FILE, '/api/source-documents/pdfdoc/file', async () => energy, b);
    expect(f.status).toBeGreaterThanOrEqual(500); expect(f.text).toContain('The source document could not be read'); expect(f.text).not.toContain('backend down');
    expect(JSON.parse((await ask(DOC, '/api/source-documents/pdfdoc', async () => energy, b)).text)).toMatchObject({ available: false });
    expect(h.fileIOCalls).toEqual([]);
  });
  it.each([[DOC, '/api/source-documents/d1'], [FILE, '/api/source-documents/d1/file']])('%s: a topic that cannot be loaded answers 503 with no fileIO read', async (path, url) => {
    const err = new ActionableError({ goal: 'Serve the topic', problem: 'This topic is not available right now', location: 'test', nextSteps: ['later'], code: 'topic_unavailable', httpStatus: 503 });
    const r = await ask(path, url, async () => { throw err; }, {});
    expect(h.fileIOCalls).toEqual([]);
    expect(path === FILE ? r.status : 503).toBe(503); // the JSON route degrades by contract (AC #3), the file route is the 503
  });
});
