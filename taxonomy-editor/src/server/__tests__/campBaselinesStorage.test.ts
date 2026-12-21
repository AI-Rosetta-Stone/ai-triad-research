// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1954 (platform separation, phase 0, t/1931): response baselines for the taxonomy routes and loaders that key on a camp, over the real
// fileIO and an in-memory backend. Recorded BEFORE phase 2 replaces the hard-coded sets. A real request answers today with exactly these
// statuses, bodies and file names. No AI call, no network.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import type { StorageBackend } from '../storage/storageBackend.js';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../featureFlags.js', () => ({ getFlag: () => false }));
vi.mock('../groundingReconcileHook.js', () => ({ enqueueGroundingReconcile: vi.fn() }));
vi.mock('../security/userContext.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/userContext.js')>()),
  isAnonymousUser: () => false,
  getCurrentUserId: () => 'tester',
}));

import * as fileIO from '../storage/fileIO.js';
import { registerTaxonomyRoutes, __resetTaxonomyGetCacheForTest } from '../routes/taxonomy.js';
import { loadPublishedTaxonomyIds } from '../community/publishedTaxonomyIds.js';
import type { ServerCtx } from '../routes/context.js';
import { log } from '../logger.js';
import { aiTopic } from './communityTopics.js';
import { setDefaultTopicCampPrefixes, clearDefaultTopicCampPrefixesForTests } from '../storage/defaultTopicCamps.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

class MemoryBackend implements StorageBackend {
  readonly backendName = 'memory';
  files = new Map<string, string>();
  reads: string[] = [];
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  private version(c: string) { return crypto.createHash('sha1').update(c).digest('hex'); }
  async readFile(p: string) { this.reads.push(this.norm(p)); return this.files.get(this.norm(p)) ?? null; }
  async readFileWithVersion(p: string) {
    this.reads.push(this.norm(p));
    const content = this.files.get(this.norm(p));
    return content === undefined ? null : { content, version: this.version(content) };
  }
  async writeFile(p: string, content: string) { this.files.set(this.norm(p), content); return { version: this.version(content) }; }
  async listDirectory() { return []; }
  async deleteFile() { /* unused */ }
  async fileExists(p: string) { return this.files.has(this.norm(p)); }
  async readBinaryFile() { return null; }
  async writeBinaryFile() { /* unused */ }
}

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
type FakeRes = ServerResponse & { _status: number; _text: string };
function fakeRes(): FakeRes {
  const res = {
    writableEnded: false, headersSent: false, _status: 200, _text: '',
    writeHead(code: number) { res._status = code; res.headersSent = true; },
    end(b?: string | Buffer) { res._text = b === undefined ? '' : String(b); res.writableEnded = true; },
    setHeader() { /* unused */ },
    getHeader() { return undefined; }, // t/2023: GET /api/taxonomy/:pov merges Vary (taxonomyConditional.ts), so a response double needs getHeader
  };
  return res as unknown as FakeRes;
}

let dataRoot: string;
let mem: MemoryBackend;
let taxDir: string;
let handlers: Record<string, Handler>;
const f = (name: string) => `${taxDir}/${name}`;
const nodes = (...ids: string[]) => JSON.stringify({ nodes: ids.map((id) => ({ id, label: id })) });

beforeAll(() => {
  setDefaultTopicCampPrefixes(BUILTIN_AI_CONTEXT.camps.map((c) => c.prefix)); // what server.ts does at startup (t/1969 S5 (i))
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'camp-baselines-'));
  process.env.AI_TRIAD_DATA_ROOT = dataRoot;
});
afterAll(() => { fs.rmSync(dataRoot, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });
beforeEach(() => {
  mem = new MemoryBackend();
  fileIO.setBackend(mem);
  __resetTaxonomyGetCacheForTest();
  taxDir = fileIO.getTaxonomyDir().replace(/\\/g, '/');
  const reg: Record<string, Handler> = {};
  const add = (m: string) => (p: string, h: Handler) => { reg[`${m} ${p}`] = h; };
  registerTaxonomyRoutes(
    { get: add('GET'), put: add('PUT'), post: add('POST'), patch: add('PATCH'), del: add('DELETE') } as never,
    { ensureSessionBranch: vi.fn(async () => undefined), defaultTopicId: BUILTIN_AI_CONTEXT.id, topic: { forRequest: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx,
  );
  handlers = reg;
});

describe('t/1954: resolveTaxonomyFilePath maps a camp to its file', () => {
  it.each(['accelerationist', 'safetyist', 'skeptic'])('%s is <taxonomy dir>/%s.json', async (camp) => {
    expect((await fileIO.resolveTaxonomyFilePath(camp)).replace(/\\/g, '/')).toBe(f(`${camp}.json`));
  });
  it('situations is situations.json when it exists, else cross-cutting.json when that exists, else situations.json', async () => {
    expect((await fileIO.resolveTaxonomyFilePath('situations')).replace(/\\/g, '/')).toBe(f('situations.json'));
    mem.files.set(f('cross-cutting.json'), nodes('cc-001'));
    expect((await fileIO.resolveTaxonomyFilePath('situations')).replace(/\\/g, '/')).toBe(f('cross-cutting.json'));
    mem.files.set(f('situations.json'), nodes('sit-001'));
    expect((await fileIO.resolveTaxonomyFilePath('situations')).replace(/\\/g, '/')).toBe(f('situations.json'));
  });
  it('is NOT a camp-set check: any lowercase name (a-z, - and _) maps to <name>.json, even an unknown one', async () => {
    expect((await fileIO.resolveTaxonomyFilePath('centrist')).replace(/\\/g, '/')).toBe(f('centrist.json'));
    expect((await fileIO.resolveTaxonomyFilePath('cross-cutting')).replace(/\\/g, '/')).toBe(f('cross-cutting.json'));
  });
  it.each(['', 'Skeptic', 'acc1', '../x', 'a/b', 'a.b', 'a b'])('refuses the unsafe name %j with "Invalid POV name"', async (name) => {
    await expect(fileIO.resolveTaxonomyFilePath(name)).rejects.toThrow(/Invalid POV name: must be lowercase alpha\/hyphens\/underscores/);
  });
});

describe('t/1954: GET /api/taxonomy/:pov answers per camp', () => {
  const ask = (pov: string) => {
    const res = fakeRes();
    const req = { url: `/api/taxonomy/${pov}`, headers: {} } as unknown as IncomingMessage;
    return handlers['GET /api/taxonomy/:pov'](req, res).then(() => ({ status: res._status, text: res._text }));
  };
  it.each(['accelerationist', 'safetyist', 'skeptic', 'situations'])('%s answers 200 with its file', async (camp) => {
    mem.files.set(f(`${camp}.json`), nodes(`${camp}-n1`));
    const r = await ask(camp);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ nodes: [{ id: `${camp}-n1`, label: `${camp}-n1` }] });
  });
  it('situations falls back to cross-cutting.json when situations.json is absent', async () => {
    mem.files.set(f('cross-cutting.json'), nodes('cc-1'));
    expect(JSON.parse((await ask('situations')).text)).toEqual({ nodes: [{ id: 'cc-1', label: 'cc-1' }] });
  });
  // t/2000: baseline changed on purpose (was 500 "Taxonomy file not found"): a client-chosen safe name with no
  // file is a 404 with a generic body (no file path), logged at WARN with the route pattern only.
  it.each(['centrist', 'cross-cutting', 'cc'])('a safe name with no file (%s) answers 404 "Unknown taxonomy file", WARN, no path or name logged', async (name) => {
    const warn = vi.spyOn(log.api, 'warn').mockImplementation(() => undefined);
    const errLog = vi.spyOn(log.server, 'error').mockImplementation(() => undefined);
    try {
      const r = await ask(name);
      expect(r.status).toBe(404);
      expect(JSON.parse(r.text)).toMatchObject({ error: 'Unknown taxonomy file', code: 'TAXONOMY_FILE_NOT_FOUND' });
      expect(r.text).not.toMatch(/\.json|Taxonomy file not found/);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls[0])).toContain('/api/taxonomy/:pov');
      expect(JSON.stringify(warn.mock.calls[0])).not.toContain(name === 'cc' ? 'cc"' : name);
      expect(errLog).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); errLog.mockRestore(); }
  });
  it('the 404 body carries no file path in production either (error() prints an ActionableError cause in production; the route withholds it)', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const r = await ask('centrist');
      expect(r.status).toBe(404);
      expect(r.text).toMatch(/Unknown taxonomy file/);
      expect(r.text).not.toMatch(/\.json|Taxonomy file not found/);
    } finally { vi.unstubAllEnvs(); }
  });
  it('an unsafe name answers 500 with the fixed message (the error text is never echoed)', async () => {
    const r = await ask('Skeptic');
    expect(r.status).toBe(500);
    expect(r.text).toMatch(/The taxonomy file could not be read/);
    expect(r.text).not.toMatch(/Invalid POV name/);
  });
});

describe('t/1954: the synthetic corpus keys on the SHORT camp keys acc, saf and skp', () => {
  const corpus = (key: string) => JSON.stringify({ pov: key, nodes: [] });
  it.each(['acc', 'saf', 'skp'])('loadSyntheticCorpus(%s) reads <taxonomy dir>/synthetic/corpus_%s.json', async (key) => {
    mem.files.set(f(`synthetic/corpus_${key}.json`), corpus(key));
    expect(await fileIO.loadSyntheticCorpus(key)).toEqual({ pov: key, nodes: [] });
  });
  it('t/1969 S5 (i): the keys are the ones handed over at startup (the default topic camps); a prefix of ANOTHER topic is refused without a read', async () => {
    for (const c of BUILTIN_AI_CONTEXT.camps) {
      mem.files.set(f(`synthetic/corpus_${c.prefix}.json`), corpus(c.prefix));
      expect(await fileIO.loadSyntheticCorpus(c.prefix)).toEqual({ pov: c.prefix, nodes: [] });
    }
    mem.files.set(f('synthetic/corpus_wst.json'), corpus('wst')); // a camp prefix of a non-AI topic: not this topic's
    mem.reads.length = 0;
    expect(await fileIO.loadSyntheticCorpus('wst')).toBeNull();
    expect(mem.reads).toEqual([]);
    setDefaultTopicCampPrefixes(['wst']); // the startup value is what decides, not a literal in fileIO
    try {
      expect(await fileIO.loadSyntheticCorpus('wst')).toEqual({ pov: 'wst', nodes: [] });
      expect(await fileIO.loadSyntheticCorpus('acc')).toBeNull();
    } finally { setDefaultTopicCampPrefixes(BUILTIN_AI_CONTEXT.camps.map((c) => c.prefix)); }
  });
  it('t/1969 S5 (i): before startup sets the prefixes, a synthetic read fails loudly instead of answering empty', async () => {
    clearDefaultTopicCampPrefixesForTests();
    try {
      await expect(fileIO.loadSyntheticCorpus('acc')).rejects.toMatchObject({ problem: expect.stringMatching(/never set/) });
      await expect(fileIO.loadSyntheticEmbeddings()).rejects.toMatchObject({ problem: expect.stringMatching(/never set/) });
    } finally { setDefaultTopicCampPrefixes(BUILTIN_AI_CONTEXT.camps.map((c) => c.prefix)); }
  });
  it.each(['accelerationist', 'safetyist', 'skeptic', 'cc', 'situations', 'ACC', '', '../acc'])('loadSyntheticCorpus(%j) is null and reads nothing', async (key) => {
    mem.files.set(f('synthetic/corpus_accelerationist.json'), corpus('x'));
    mem.reads.length = 0;
    expect(await fileIO.loadSyntheticCorpus(key)).toBeNull();
    expect(mem.reads).toEqual([]);
  });
  it('GET /api/taxonomy/synthetic/:pov answers 200 with the corpus for a short key and 200 null for any other', async () => {
    mem.files.set(f('synthetic/corpus_saf.json'), corpus('saf'));
    const ok = fakeRes();
    await handlers['GET /api/taxonomy/synthetic/:pov']({ url: '/api/taxonomy/synthetic/saf', headers: {} } as unknown as IncomingMessage, ok);
    expect(ok._status).toBe(200);
    expect(JSON.parse(ok._text)).toEqual({ pov: 'saf', nodes: [] });
    const other = fakeRes();
    await handlers['GET /api/taxonomy/synthetic/:pov']({ url: '/api/taxonomy/synthetic/safetyist', headers: {} } as unknown as IncomingMessage, other);
    expect(other._status).toBe(200);
    expect(other._text).toBe('null');
  });
});

describe('t/1954: the published node ids are read from the four files, in this order', () => {
  it('asks for accelerationist, safetyist, skeptic, situations and unions their ids', async () => {
    const asked: string[] = [];
    const files: Record<string, string[]> = { accelerationist: ['acc-1'], safetyist: ['saf-1', 'saf-2'], skeptic: ['skp-1'], situations: ['sit-1'] };
    const ids = await loadPublishedTaxonomyIds(aiTopic, async (pov) => { asked.push(pov); return { nodes: (files[pov] ?? []).map((id) => ({ id })) }; }, () => 1_000_000);
    expect(asked).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations']);
    expect([...ids!].sort()).toEqual(['acc-1', 'saf-1', 'saf-2', 'sit-1', 'skp-1']);
  });
  it('fails closed (null) when any one of the four files has no nodes, and stops asking at that file', async () => {
    const asked: string[] = [];
    const ids = await loadPublishedTaxonomyIds(aiTopic, async (pov) => { asked.push(pov); return { nodes: pov === 'safetyist' ? [] : [{ id: `${pov}-1` }] }; }, () => 2_000_000);
    expect(ids).toBeNull();
    expect(asked).toEqual(['accelerationist', 'safetyist']);
  });
});
