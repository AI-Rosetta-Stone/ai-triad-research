// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S2: GET /api/sync/node-conflicts takes which committed files are taxonomy files from the TOPIC CONTEXT (it was a hard-coded regex of five names and a
// private copy of povKeyForPath). The context is resolved once per request. The real route runs; the GitHub backend, the session manager and the conflict
// computation are fakes that record what they were asked.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const { conflictsMock } = vi.hoisted(() => ({ conflictsMock: vi.fn(() => []) }));
vi.mock('../community/nodeConflicts.js', () => ({ computeNodeConflicts: conflictsMock }));
vi.mock('../storage/overlayCommitScheduler.js', () => ({ getOverlayCommitStatusShared: vi.fn() }));
vi.mock('../community/community.js', () => ({ isAdmin: () => false }));
vi.mock('../community/admin/reviewRegistry.js', () => ({ requireAdmin: vi.fn(() => true) }));
vi.mock('../security/userContext.js', () => ({ getCurrentUserId: () => 'alice', isAnonymousUser: () => false, isHostedAnonymousRequest: () => false }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../logger.js', () => { const l = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }); return { log: { server: l(), api: l() } }; });

import { registerSyncRoutes } from '../routes/sync.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { createTopicContext, type TopicContext } from '../../../../lib/topic/context.js';
import type { ServerCtx } from '../routes/context.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

function otherTopic(): TopicContext {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as { camps: { key: string; taxonomyFile: string }[] };
  m.camps[0].key = 'centrist'; m.camps[0].taxonomyFile = 'centrist.json';
  return createTopicContext(m as never, { packRoot: 'D:/other' });
}

const FILES = ['taxonomy/Origin/skeptic.json', 'taxonomy/Origin/centrist.json', 'taxonomy/Origin/accelerationist.json', 'taxonomy/Origin/topic.json', 'taxonomy/Origin/edges.json', 'skeptic.json', 'taxonomy/Origin/skeptic.txt'];

let reads: string[];
let currentCalls: number;
function run(topic: TopicContext): Promise<unknown> {
  reads = []; currentCalls = 0;
  conflictsMock.mockClear();
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, h: Handler) => { handlers[`${m} ${p}`] = h; };
  const backend = {
    compareBranches: vi.fn(async () => ({ files: FILES.map((filename) => ({ filename })), merge_base_sha: 'base', behind_by: 0 })),
    readFileAtRef: vi.fn(async (file: string, ref: string) => { reads.push(`${ref}:${file}`); return JSON.stringify({ nodes: [] }); }),
  };
  const ctx = {
    getGithubBackend: () => backend, getSessionManager: () => ({ getActiveBranch: () => 'api-session/alice' }),
    topic: { current: async () => { currentCalls++; return topic; }, stats: () => ({}) },
  } as unknown as ServerCtx;
  registerSyncRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never, ctx);
  let body: unknown;
  const res = { writableEnded: false, headersSent: false, setHeader() {}, getHeader() { return undefined; }, writeHead() { return this; }, end(b?: string) { body = b ? JSON.parse(b) : undefined; } } as unknown as ServerResponse;
  return Promise.resolve(handlers['GET /api/sync/node-conflicts']({ url: '/api/sync/node-conflicts', headers: {}, method: 'GET' } as IncomingMessage, res)).then(() => body);
}
const filesRead = () => [...new Set(reads.map((r) => r.slice(r.indexOf(':') + 1)))];

describe('GET /api/sync/node-conflicts takes the taxonomy files from the topic context (t/1969 S2)', () => {
  beforeEach(() => conflictsMock.mockClear());

  it('with the built-in AI pack it reads exactly the taxonomy files under a directory (skeptic, accelerationist), and never topic.json, edges.json, a bare root name or a non-JSON file', async () => {
    const body = await run(BUILTIN_AI_CONTEXT) as { enabled: boolean };
    expect(body.enabled).toBe(true);
    expect(filesRead().sort()).toEqual(['taxonomy/Origin/accelerationist.json', 'taxonomy/Origin/skeptic.json']);
    expect(conflictsMock.mock.calls.map((c) => c[3]).sort()).toEqual(['accelerationist', 'skeptic']);
  });

  it('with another topic the files come from THAT topic: centrist is read, the renamed accelerationist is not', async () => {
    await run(otherTopic());
    expect(filesRead().sort()).toEqual(['taxonomy/Origin/centrist.json', 'taxonomy/Origin/skeptic.json']);
    expect(conflictsMock.mock.calls.map((c) => c[3]).sort()).toEqual(['centrist', 'skeptic']);
  });

  it('resolves the context ONCE per request however many files there are', async () => {
    await run(BUILTIN_AI_CONTEXT);
    expect(currentCalls).toBe(1);
  });
});
