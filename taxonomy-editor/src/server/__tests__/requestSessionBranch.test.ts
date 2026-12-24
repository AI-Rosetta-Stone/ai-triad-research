// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3092: a signed-in editor's default-topic session branch is never used to read another topic's repository. The second topic here is served by a real GitHubAPIBackend
// over a fake GitHub that holds its files on the base branch only, so any read of another ref is a 404 (what a real repository does).

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'http';
import { isUndiciMajorAlignedWithRuntime } from '../storage/undiciInvariant.js';
import { requestSessionBranch } from '../requestSessionBranch.js';
import * as userContext from '../security/userContext.js';
import { createRouter, type Handler } from '../httpKit.js';
import { registerConflictsRoutes } from '../routes/conflicts.js';
import { registerEdgesRoutes } from '../routes/edges.js';
import type { ServerCtx } from '../routes/context.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn().mockReturnValue(null), FlightRecorder: vi.fn() }));

const BRANCH = 'api-session/jane';
const topic = nonAiTopicContext();
const calls: string[] = [];
const originalFetch = globalThis.fetch;
let cacheDir: string;

beforeAll(async () => { await import('../storage/githubAPIBackend.js'); }, 60_000);
beforeEach(() => {
  calls.length = 0;
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3092-'));
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = decodeURIComponent(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    calls.push(url);
    const headers = { 'x-ratelimit-remaining': '4999', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) };
    if (url.includes(BRANCH) || !url.includes('/contents/')) return new Response('{"message":"Not Found"}', { status: 404, headers });
    const text = /_conflict|conflicts\//.test(url) ? null : /edges\.json/.test(url) ? '{"edges":[],"marker":"edges-own"}' : '{"marker":"own"}';
    if (text === null) return new Response('[]', { status: 200, headers });
    return new Response(JSON.stringify({ type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64'), sha: 'sha1', size: text.length }), { status: 200, headers });
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; fs.rmSync(cacheDir, { recursive: true, force: true }); });

async function ask(branch: string | undefined, url: string): Promise<{ status: number; body: string }> {
  const { GitHubAPIBackend } = await import('../storage/githubAPIBackend.js');
  const backend = new GitHubAPIBackend({ cacheDir, dataRoot: 'D:/topics/energy', credentials: async () => ({ repo: 'o/energy-data', token: 't', mode: 'app' as const }) });
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = { defaultTopicId: 'ai-policy', topic: { forRequest: async () => topic }, topicBackends: { get: async () => ({ backend }) }, ensureSessionBranch: async () => undefined } as unknown as ServerCtx;
  registerConflictsRoutes(createRouter(routes), ctx);
  registerEdgesRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === url)!;
  const out = { status: 200, body: '' };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader() {}, getHeader() { return undefined; }, write() { return true; }, on() { return this; },
    writeHead(s: number) { out.status = s; this.headersSent = true; },
    end(b?: string | Buffer) { out.body = b === undefined ? '' : b.toString(); this.writableEnded = true; },
  } as unknown as ServerResponse;
  const user = { principalName: 'jane', idp: 'github', storageUserId: 'jane', isAnonymous: false, branchName: branch };
  await userContext.runWithUser(user, async () => { await route.handler({ url, method: 'GET', headers: {} } as IncomingMessage, res, undefined); });
  return out;
}

const own = (): Promise<string | undefined> => Promise.resolve(BRANCH);
const ROUTES = ['/api/conflicts', '/api/edges', '/api/cruxes', '/api/policy-registry'];

describe('requestSessionBranch (t/3092)', () => {
  it('the default topic keeps the caller\'s branch; another topic gets none, and the default topic\'s manager is not asked', async () => {
    const resolve = vi.fn(own);
    expect(await requestSessionBranch('ai-policy', 'ai-policy', resolve)).toBe(BRANCH);
    resolve.mockClear();
    expect(await requestSessionBranch(topic.id, 'ai-policy', resolve)).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('server.ts takes the request\'s branch through it (a source pin)', () => {
    const src = fs.readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
    expect(src).toContain('await requestSessionBranch(getRequestTopicId(), topicRegistry.defaultId,');
    expect(src.match(/sessionManager\.resolveBranch\(/g)).toHaveLength(1);
  });
});

describe.skipIf(!isUndiciMajorAlignedWithRuntime())('a repository-backed second topic answers the same with and without a default-topic branch (t/3092)', () => {
  it.each(ROUTES)('%s', async (url) => {
    const without = await ask(undefined, url);
    const branch = await requestSessionBranch(topic.id, 'ai-policy', own);
    const withBranch = await ask(branch, url);
    expect(withBranch).toEqual(without);
    expect(calls.filter((c) => c.includes(BRANCH))).toEqual([]);
  });

  it('the fake shows the defect: carrying the branch changes the answer', async () => {
    const without = await ask(undefined, '/api/edges');
    expect(without.body).toContain('edges-own');
    expect((await ask(BRANCH, '/api/edges')).body).not.toContain('edges-own');
  });
});
