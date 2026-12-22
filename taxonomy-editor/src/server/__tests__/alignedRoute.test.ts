// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2511 (t/2509 'Aligned' tab): GET /api/nodes/:id/aligned. The route through the real router with a fake edges file and fake camp files, and the source on its own.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const h = vi.hoisted(() => ({ recorded: [] as unknown[], edgesReads: 0, edgesVersion: 'v1', edges: [] as unknown[], campReads: 0, campFiles: {} as Record<string, unknown> }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  readEdgesFileWithVersion: vi.fn(async () => { h.edgesReads++; return { data: { edges: h.edges }, version: h.edgesVersion }; }),
  readTaxonomyFile: vi.fn(async (stem: string) => { h.campReads++; if (!(stem in h.campFiles)) throw new Error('missing'); return h.campFiles[stem]; }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: unknown) => h.recorded.push(e) }) }));

import { createRouter, type Handler } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';
import { registerAlignedRoutes } from '../routes/aligned.js';
import { createAlignedSource } from '../alignedSource.js';
import { runWithUser } from '../security/userContext.js';
import { ANON_GET_ROUTES, isAnonGetAllowlisted } from '../security/anonGetAllowlist.js';

const node = (id: string, label: string, category = 'Beliefs') => ({ id, label, category });
const edge = (source: string, target: string, confidence = 0.95, over: Record<string, unknown> = {}) => ({ source, target, type: 'SUPPORTS', confidence, status: 'approved', rationale: 'because', ...over });

beforeEach(() => {
  h.recorded.length = 0; h.edgesReads = 0; h.campReads = 0; h.edgesVersion = 'v1';
  h.campFiles = {
    accelerationist: { nodes: [node('acc-beliefs-001', 'Acc one'), node('acc-beliefs-002', 'Acc two')] },
    safetyist: { nodes: [node('saf-beliefs-001', 'Saf one'), node('saf-beliefs-002', 'Saf two')] },
    skeptic: { nodes: [node('skp-beliefs-001', 'Skp one')] },
  };
  h.edges = [edge('acc-beliefs-001', 'saf-beliefs-001'), edge('skp-beliefs-001', 'acc-beliefs-001', 0.92), edge('acc-beliefs-001', 'saf-beliefs-002', 0.5)];
});

type Out = { status: number; body: unknown };
async function get(id: string, ctx?: Partial<ServerCtx>, signedIn = false): Promise<Out> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerAlignedRoutes(createRouter(routes), { topic: { forRequest: async () => BUILTIN_AI_CONTEXT }, defaultTopicId: BUILTIN_AI_CONTEXT.id, topicAllowsAnonymousReading: () => true, ...ctx } as ServerCtx);
  const route = routes.find(r => r.method === 'GET' && r.path === '/api/nodes/:id/aligned')!;
  const out: Out = { status: 200, body: null };
  const res = {
    writableEnded: false, headersSent: false, setHeader() { /* not asserted */ }, getHeader() { return undefined; },
    writeHead(s: number) { out.status = s; this.headersSent = true; return this; },
    end(b?: Buffer | string) { out.body = b === undefined ? null : JSON.parse(String(b)); this.writableEnded = true; },
  } as unknown as ServerResponse;
  const call = (): unknown => route.handler({ url: `/api/nodes/${id}/aligned`, headers: {}, method: 'GET' } as unknown as IncomingMessage, res, { id });
  await (signedIn ? runWithUser({ principalName: 'u', idp: 'github', storageUserId: 'u', isAnonymous: false }, call) : call());
  return out;
}

describe('GET /api/nodes/:id/aligned: another topic, and the rationale cap (t/2511)', () => {
  const OTHER = { ...BUILTIN_AI_CONTEXT, id: 'energy' } as unknown as typeof BUILTIN_AI_CONTEXT;

  /** A backend holding ONE topic's pack: its camp files and its edges file, by the full path the topic context builds. */
  function packBackend(ctxOf: typeof BUILTIN_AI_CONTEXT, camps: Record<string, unknown>, edges: unknown[], version: string) {
    const files = new Map<string, string>();
    for (const c of ctxOf.camps) files.set(ctxOf.taxonomyFile(c.key), JSON.stringify(camps[c.key] ?? { nodes: [] }));
    files.set(ctxOf.resolve(`${ctxOf.taxonomyDir}/edges.json`), JSON.stringify({ edges }));
    return {
      readFile: async (p: string) => files.get(p) ?? null,
      readFileWithVersion: async (p: string) => { const c = files.get(p); return c === undefined ? null : { content: c, version }; },
    };
  }

  it('t/2569: a non-default topic reads ITS OWN backend and the default topic its fileIO data: each gets its own rows, and the default reads no registry backend', async () => {
    const backend = packBackend(OTHER, {
      accelerationist: { nodes: [node('acc-beliefs-001', 'Energy acc one')] },
      safetyist: { nodes: [node('saf-beliefs-001', 'Energy saf one')] },
      skeptic: { nodes: [] },
    }, [edge('acc-beliefs-001', 'saf-beliefs-001', 0.95, { rationale: 'energy edge' })], 'energy-v1');
    const get2 = vi.fn(async (id: string) => { if (id !== 'energy') throw new Error('the registry is asked only for non-default topics'); return { kind: 'filesystem', topicId: id, backend, sessionManager: null }; });
    const withRegistry = { topicBackends: { get: get2 } } as unknown as Partial<ServerCtx>;
    const energy = await get('acc-beliefs-001', { ...withRegistry, topic: { forRequest: async () => OTHER } as never });
    expect(energy.status).toBe(200);
    expect(energy.body).toMatchObject([{ id: 'saf-beliefs-001', label: 'Energy saf one', rationale: 'energy edge' }]);
    const dflt = await get('acc-beliefs-001', withRegistry);
    expect((dflt.body as { id: string; label: string }[]).map(x => `${x.id}:${x.label}`)).toEqual(['saf-beliefs-001:Saf one', 'skp-beliefs-001:Skp one']);
    expect(get2).toHaveBeenCalledTimes(4); // edges + 3 camp files, all for energy, none for the default
    expect(get2.mock.calls.every(c => c[0] === 'energy')).toBe(true);
    expect(h.edgesReads).toBe(1); // only the default topic read fileIO
  });

  it('t/2569 (Security p/93#532): a GATED non-default topic (anonymousReading false) is 404 "Unknown topic" for an anonymous caller, 200 for a signed-in one; an OPEN one is 200 for both; no reader is called for the refused caller', async () => {
    const backend = packBackend(OTHER, { accelerationist: { nodes: [node('acc-beliefs-001', 'E acc')] }, safetyist: { nodes: [node('saf-beliefs-001', 'E saf')] }, skeptic: { nodes: [] } }, [edge('acc-beliefs-001', 'saf-beliefs-001')], 'v');
    const get2 = vi.fn(async (id: string) => ({ kind: 'filesystem', topicId: id, backend, sessionManager: null }));
    const base = { topic: { forRequest: async () => OTHER } as never, topicBackends: { get: get2 } as never };
    const gated = { ...base, topicAllowsAnonymousReading: () => false };
    const open = { ...base, topicAllowsAnonymousReading: () => true };
    const anonGated = await get('acc-beliefs-001', gated);
    expect(anonGated.status).toBe(404);
    expect(anonGated.body).toEqual({ error: 'Unknown topic' });
    expect(get2).not.toHaveBeenCalled();
    expect((await get('acc-beliefs-001', gated, true)).status).toBe(200);
    expect((await get('acc-beliefs-001', open)).status).toBe(200);
    expect((await get('acc-beliefs-001', open, true)).status).toBe(200);
  });

  it('the DEFAULT topic is served to an anonymous caller whatever the gate says', async () => {
    expect((await get('acc-beliefs-001', { topicAllowsAnonymousReading: () => false })).status).toBe(200);
  });

  it('t/2569: a non-default topic whose backend cannot be had answers 500 fixed, never the default topic data', async () => {
    const r = await get('acc-beliefs-001', { topic: { forRequest: async () => OTHER } as never, topicBackends: { get: async () => { throw new Error('SECRET'); } } as never });
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('SECRET');
    expect(h.edgesReads).toBe(0);
    expect(h.campReads).toBe(0);
  });

  it('t/2738: an edges file of another topic that cannot be read answers its status (a transient failure is 503, a broken file 500), never an empty or degraded list', async () => {
    const transient = Object.assign(new Error('rate limited'), { kind: 'transient' });
    const failing = (err: Error) => ({ topic: { forRequest: async () => OTHER } as never, topicBackends: { get: async () => ({ backend: { readFile: async () => { throw err; }, readFileWithVersion: async () => { throw err; } } }) } as never });
    const r503 = await get('acc-beliefs-001', failing(transient));
    expect(r503.status).toBe(503);
    expect(JSON.stringify(r503.body)).not.toContain('rate limited');
    expect((await get('acc-beliefs-001', failing(new Error('EIO')))).status).toBe(500);
    expect(h.edgesReads).toBe(0);
  });

  it('the default topic still gets its rows (the guard compares with ctx.defaultTopicId)', async () => {
    expect((await get('acc-beliefs-001')).status).toBe(200);
  });

  it('t/2570: the cut never ends on half of a surrogate pair', async () => {
    const { ALIGNED_RATIONALE_MAX } = await import('../routes/aligned.js');
    h.edges = [edge('acc-beliefs-001', 'saf-beliefs-001', 0.95, { rationale: 'x'.repeat(ALIGNED_RATIONALE_MAX - 1) + '\u{1F600}tail' })];
    const rows = (await get('acc-beliefs-001')).body as { rationale: string }[];
    expect(rows[0].rationale).toBe('x'.repeat(ALIGNED_RATIONALE_MAX - 1));
  });

  it('a long rationale is cut to ALIGNED_RATIONALE_MAX, a short one is untouched', async () => {
    const { ALIGNED_RATIONALE_MAX } = await import('../routes/aligned.js');
    h.edges = [edge('acc-beliefs-001', 'saf-beliefs-001', 0.95, { rationale: 'x'.repeat(ALIGNED_RATIONALE_MAX + 200) }), edge('skp-beliefs-001', 'acc-beliefs-001', 0.92, { rationale: 'short' })];
    const rows = (await get('acc-beliefs-001')).body as { id: string; rationale: string }[];
    expect(rows.find(x => x.id === 'saf-beliefs-001')!.rationale).toHaveLength(ALIGNED_RATIONALE_MAX);
    expect(rows.find(x => x.id === 'skp-beliefs-001')!.rationale).toBe('short');
  });
});

describe('GET /api/nodes/:id/aligned', () => {
  it('200 with the rows of the other camps this item agrees with, best first', async () => {
    const r = await get('acc-beliefs-001');
    expect(r.status).toBe(200);
    expect((r.body as { id: string }[]).map(x => x.id)).toEqual(['saf-beliefs-001', 'skp-beliefs-001']);
    expect((r.body as { label: string; pov: string; sameCamp: boolean }[])[0]).toMatchObject({ label: 'Saf one', pov: 'safetyist', sameCamp: false });
  });

  it('200 with an empty array for a known item that nothing agrees with', async () => {
    const r = await get('saf-beliefs-002');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
  });

  it('404 for a well-formed id that is not an item of the topic', async () => {
    expect((await get('acc-beliefs-999')).status).toBe(404);
  });

  // A slash or a dot-segment never reaches the handler (the router does not match the pattern); these are the ids that do.
  it.each(['a b', 'a.b', 'a:b', 'x'.repeat(129)])('400 for a bad id %j, with no read of the edges', async (bad) => {
    const r = await get(bad);
    expect(r.status).toBe(400);
    expect(h.edgesReads).toBe(0);
  });

  it('a failure reading the edges is a 500 with no detail', async () => {
    const fileIO = await import('../storage/fileIO.js');
    vi.mocked(fileIO.readEdgesFileWithVersion).mockRejectedValueOnce(new Error('SECRET-PATH'));
    const r = await get('acc-beliefs-001');
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('SECRET-PATH');
  });
});

describe('the source holds the edges per topic and does not parse the file per request', () => {
  const deps = () => ({
    readEdges: async () => { h.edgesReads++; return { data: { edges: h.edges }, version: h.edgesVersion }; },
    readCampNodes: async (_ctx: unknown, camp: { fileStem: string }) => { h.campReads++; return h.campFiles[camp.fileStem]; },
    warn: vi.fn(),
  });

  it('two requests inside the window read the edges and each camp file once', async () => {
    let t = 0;
    const s = createAlignedSource({ ...deps(), now: () => t, ttlMs: 60_000 });
    await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001');
    t = 30_000;
    await s.rowsFor(BUILTIN_AI_CONTEXT, 'saf-beliefs-001');
    expect(h.edgesReads).toBe(1);
    expect(h.campReads).toBe(3);
  });

  it('after the window it re-reads the edges and the camp files; with the same version and the same nodes it keeps the rows', async () => {
    let t = 0;
    const s = createAlignedSource({ ...deps(), now: () => t, ttlMs: 60_000 });
    const first = await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001');
    t = 61_000;
    const second = await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001');
    expect(h.edgesReads).toBe(2);
    expect(h.campReads).toBe(6);
    expect(second).toBe(first);
  });

  it('t/2570: a relabelled node and a new node show after the window with the edges version UNCHANGED', async () => {
    let t = 0;
    const s = createAlignedSource({ ...deps(), now: () => t, ttlMs: 60_000 });
    const before = (await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001')) as { id: string; label: string }[];
    expect(before.find(x => x.id === 'saf-beliefs-001')!.label).toBe('Saf one');
    expect(await s.rowsFor(BUILTIN_AI_CONTEXT, 'saf-beliefs-009')).toBeNull();
    h.campFiles.safetyist = { nodes: [node('saf-beliefs-001', 'Saf one RELABELLED'), node('saf-beliefs-002', 'Saf two'), node('saf-beliefs-009', 'Saf nine')] };
    h.edges = [...h.edges, edge('saf-beliefs-009', 'acc-beliefs-002', 0.9)];
    h.edgesVersion = 'v1'; // unchanged on purpose
    t = 61_000;
    const after = (await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001')) as { id: string; label: string }[];
    expect(after.find(x => x.id === 'saf-beliefs-001')!.label).toBe('Saf one RELABELLED');
    expect(await s.rowsFor(BUILTIN_AI_CONTEXT, 'saf-beliefs-009')).not.toBeNull();
  });

  it('a new edges version drops the cached rows and shows the edited edges', async () => {
    let t = 0;
    const s = createAlignedSource({ ...deps(), now: () => t, ttlMs: 60_000 });
    expect(((await s.rowsFor(BUILTIN_AI_CONTEXT, 'saf-beliefs-002')) as unknown[]).length).toBe(0);
    h.edges = [...h.edges, edge('saf-beliefs-002', 'acc-beliefs-002', 0.97)];
    h.edgesVersion = 'v2';
    t = 61_000;
    expect(((await s.rowsFor(BUILTIN_AI_CONTEXT, 'saf-beliefs-002')) as { id: string }[]).map(x => x.id)).toEqual(['acc-beliefs-002']);
  });

  it('an empty version (a path that cannot say) always rebuilds', async () => {
    let t = 0;
    h.edgesVersion = '';
    const s = createAlignedSource({ ...deps(), now: () => t, ttlMs: 60_000 });
    await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001');
    t = 61_000;
    await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001');
    expect(h.campReads).toBe(6);
  });

  it('the cache is keyed by topic: another topic id has its own state and does not see this topic rows', async () => {
    const s = createAlignedSource({ ...deps(), now: () => 0 });
    await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001');
    const other = { ...BUILTIN_AI_CONTEXT, id: 'other-topic' } as unknown as typeof BUILTIN_AI_CONTEXT;
    await s.rowsFor(other, 'acc-beliefs-001');
    expect(h.edgesReads).toBe(2);
  });

  it('a camp file that cannot be read is a WARN, and the items of the other camps still answer', async () => {
    delete h.campFiles.skeptic;
    const d = deps();
    d.readCampNodes = async (_ctx: unknown, camp: { fileStem: string }) => { const stem = camp.fileStem; if (!(stem in h.campFiles)) throw Object.assign(new Error('x'), { code: 'ENOENT' }); return h.campFiles[stem]; };
    const s = createAlignedSource({ ...d, now: () => 0 });
    expect(await s.rowsFor(BUILTIN_AI_CONTEXT, 'skp-beliefs-001')).toBeNull();
    expect(JSON.stringify(h.recorded)).toContain("camp 'skeptic'");
    expect(JSON.stringify(h.recorded)).toContain('ENOENT');
    expect(((await s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001')) as unknown[]).length).toBe(1);
  });

  it('concurrent first requests share one load', async () => {
    const s = createAlignedSource({ ...deps(), now: () => 0 });
    await Promise.all([s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-001'), s.rowsFor(BUILTIN_AI_CONTEXT, 'saf-beliefs-001'), s.rowsFor(BUILTIN_AI_CONTEXT, 'acc-beliefs-002')]);
    expect(h.edgesReads).toBe(1);
  });
});

describe('the anonymous allowlist entry', () => {
  it('is a classified shared route and answers an anonymous GET', () => {
    expect(ANON_GET_ROUTES['/api/nodes/:id/aligned'].class).toBe('shared');
    expect(isAnonGetAllowlisted('/api/nodes/acc-beliefs-001/aligned').allowed).toBe(true);
  });
});
