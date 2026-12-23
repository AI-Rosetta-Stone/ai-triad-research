// @vitest-environment node
// aipack-exempt: .aitriad.json is only a refused file name here (t/2807)
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2034 (t/1943, Platform Architect p/475#8): the proposals routes name a file at the DATA ROOT, so they take only proposal names, on every
// backend. A request must never write or read topic.json (the topic manifest) or any other root-level file. Real routes and fileIO over an
// in-memory backend (the filesystem-backend shape: no write allowlist).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import type { StorageBackend } from '../storage/storageBackend.js';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../community/community.js', async (importActual) => ({ ...(await importActual<typeof import('../community/community.js')>()), isAdmin: () => true }));

import * as fileIO from '../storage/fileIO.js';
import { assertProposalFilename } from '../routes/proposalFilename.js';
import { createRouter, type Handler } from '../httpKit.js';
import { registerSourcesRoutes } from '../routes/sources.js';
import type { ServerCtx } from '../routes/context.js';

class MemoryBackend implements StorageBackend {
  readonly backendName = 'memory';
  files = new Map<string, string>();
  reads: string[] = [];
  writes: string[] = [];
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string) { this.reads.push(this.norm(p)); return this.files.get(this.norm(p)) ?? null; }
  async readFileWithVersion(p: string) { this.reads.push(this.norm(p)); const c = this.files.get(this.norm(p)); return c === undefined ? null : { content: c, version: 'v1' }; }
  async writeFile(p: string, content: string) { this.writes.push(this.norm(p)); this.files.set(this.norm(p), content); return { version: 'v2' }; }
  async listDirectory() { return []; }
  async deleteFile() { /* unused */ }
  async fileExists(p: string) { return this.files.has(this.norm(p)); }
  async readBinaryFile() { return null; }
  async writeBinaryFile() { /* unused */ }
}

const PROPOSAL = {
  generated_at: '2026-11-25T00:00:00Z', model: 'gemini-3.5-flash', taxonomy_version: '1.0', summary_count: 1,
  proposals: [{ action: 'NEW', target_node_id: null, suggested_id: 'acc-beliefs-099', pov: 'accelerationist', category: 'Beliefs', label: 'Open weights', description: 'A belief node.', rationale: 'Seen.', evidence_doc_ids: ['d1'], evidence_count: 1, status: 'approved' }],
};

let dataRoot: string;
let mem: MemoryBackend;
const routes: { method: string; path: string; handler: Handler }[] = [];

function fakeRes() {
  const out = { status: 200, body: undefined as any };
  const res = { writableEnded: false, headersSent: false, setHeader() {}, getHeader() { return undefined; },
    writeHead(s: number) { out.status = s; this.headersSent = true; return this; },
    end(b?: string) { out.body = b ? JSON.parse(b) : undefined; this.writableEnded = true; } } as unknown as ServerResponse;
  return { out, res };
}
async function put(name: string) {
  const { out, res } = fakeRes();
  const route = routes.find((r) => r.method === 'PUT' && r.path === '/api/proposals/:filename')!;
  await route.handler({ url: `/api/proposals/${encodeURIComponent(name)}`, method: 'PUT', headers: { 'if-match': '"base"' }, socket: {} } as unknown as IncomingMessage, res, PROPOSAL);
  return out;
}
async function get(name: string) {
  const { out, res } = fakeRes();
  const route = routes.find((r) => r.method === 'GET' && r.path === '/api/proposals/:filename')!;
  try { await route.handler({ url: `/api/proposals/${encodeURIComponent(name)}`, method: 'GET', headers: {}, socket: {} } as unknown as IncomingMessage, res); }
  catch (e) { return { thrown: e as { statusCode?: number; code?: string; httpStatus?: number; message?: string } }; }
  return { out };
}

beforeAll(() => { dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'proposal-guard-')); process.env.AI_TRIAD_DATA_ROOT = dataRoot; registerSourcesRoutes(createRouter(routes), {} as ServerCtx); });
afterAll(() => { fs.rmSync(dataRoot, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });
beforeEach(() => { mem = new MemoryBackend(); fileIO.setBackend(mem); });

const REFUSED = ['topic.json', 'TOPIC.json', 'Topic.JSON', 'topic.json.', 'taxonomy-editor.json', '.aitriad.json', 'edges.json', 'proposal-2026-11-25.json', 'Taxonomy-Proposal-1.json', 'taxonomy-proposal-1.txt', 'taxonomy-proposal', 'taxonomy-proposal-1.json.bak', 'taxonomy-proposal..json', 'topic-proposal-1.json',
  // Quality (p/17#229): path-separator forms; the pattern's ^ anchor and the absence of / in its class are what refuse these
  'sub/taxonomy-proposal.json', 'x/y/taxonomy-proposal-1.json', 'taxonomy-proposal/x.json', 'taxonomy-proposal\\x.json', '../taxonomy-proposal.json', '..\\taxonomy-proposal.json', 'C:taxonomy-proposal.json'];
const ACCEPTED = ['taxonomy-proposal.json', 'taxonomy-proposal-2026-11-25.json', 'taxonomy-proposal_a.b-c.json', 'taxonomy-proposal-2026-12-11.json'];

describe('t/2034: PUT /api/proposals/:filename takes only proposal names', () => {
  it.each(REFUSED)('refuses %s with 400 INVALID_PROPOSAL_FILENAME and writes nothing', async (name) => {
    const r = await put(name);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('INVALID_PROPOSAL_FILENAME');
    expect(mem.writes).toEqual([]);
  });
  it.each(ACCEPTED)('still saves %s at the data root', async (name) => {
    const r = await put(name);
    expect(r.status).toBe(200);
    expect(mem.writes).toEqual([path.join(dataRoot, name).replace(/\\/g, '/')]);
  });
  it('refuses a path-like or dotted name (no traversal)', async () => {
    const r = await put('../topic.json');
    expect(r.status).toBe(400);
    expect(mem.writes).toEqual([]);
  });
});

describe('t/2034: GET /api/proposals/:filename reads only proposal names', () => {
  it.each(REFUSED)('refuses %s with a 400 INVALID_PROPOSAL_FILENAME error and reads nothing', async (name) => {
    mem.files.set(path.join(dataRoot, name).replace(/\\/g, '/'), JSON.stringify({ secret: 'root file' }));
    const r = await get(name);
    expect(r.thrown?.code).toBe('INVALID_PROPOSAL_FILENAME');
    expect(r.thrown?.statusCode).toBe(400);
    expect(r.thrown?.httpStatus).toBe(400);
    expect(mem.reads).toEqual([]);
  });
  it.each(ACCEPTED)('still reads %s', async (name) => {
    mem.files.set(path.join(dataRoot, name).replace(/\\/g, '/'), JSON.stringify(PROPOSAL));
    const r = await get(name);
    expect(r.out?.status).toBe(200);
    expect(r.out?.body.proposals).toHaveLength(1);
  });
  it('a proposal name with no file is 404', async () => {
    expect((await get('taxonomy-proposal-none.json')).out?.status).toBe(404);
  });
});

describe('t/2034: the allowlist pin: topic.json is never a committable data-repo path', () => {
  it('the proposal name pattern and the data-repo allowlist agree on the root files', async () => {
    const { isCommittableDataRepoPath } = await import('../storage/dataRepoWriteAllowlist.js');
    for (const name of ACCEPTED) {
      expect(() => assertProposalFilename(name)).not.toThrow();
      expect(isCommittableDataRepoPath(name)).toBe(true);
    }
    for (const name of REFUSED) {
      expect(() => assertProposalFilename(name)).toThrow(/Invalid proposal filename/);
      expect(isCommittableDataRepoPath(name)).toBe(false);
    }
  });
});
