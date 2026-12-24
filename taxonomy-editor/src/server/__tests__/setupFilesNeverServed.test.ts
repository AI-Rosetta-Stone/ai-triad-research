// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3171 (TL t/3148#4, change 5): the hosted site never serves a pack's `setup/**` or `camps/*.profile.json`, which hold drafts, costs and people's names.
// A route reaches a pack file in one of two ways: a path this server names, or a name the client sends. Both are closed here.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';
import { createRouter, type Handler } from '../httpKit.js';
import { registerSourcesRoutes } from '../routes/sources.js';
import type { ServerCtx } from '../routes/context.js';
import { PACK_FIXED_PATHS } from '../storage/topicPackFileReaders.js';
import { isSafeId, isSafePov } from '../storage/fileIO.js';

const PRIVATE = /(^|[\\/])setup[\\/]|\.profile\.json/;
const HOSTILE = ['setup/flow', '../setup/flow', '..%2Fsetup%2Fflow.json', 'camps/utilities.profile.json', '..%2F..%2Fcamps%2Futilities.profile.json', '..'];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === '__tests__' || e.name === 'node_modules') return [];
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.ts$/.test(e.name) && !/\.(test|d)\.ts$/.test(e.name) ? [p] : [];
  });
}

describe('setup files and camp profiles are never served (t/3171)', () => {
  it('no fixed pack path is a setup file or a camp profile', () => {
    for (const f of Object.values(PACK_FIXED_PATHS)) expect(`${f.path}/`).not.toMatch(PRIVATE);
  });

  it('no server source names a setup file or a camp profile in a path', () => {
    const root = path.resolve(__dirname, '..');
    const named = sourceFiles(root).filter((f) => /['"`](\.\.\/)?setup(\/|['"`])|\.profile\.json|camps\/\$\{/.test(fs.readFileSync(f, 'utf8')));
    expect(named.map((f) => path.relative(root, f))).toEqual([]);
  });

  it('the name checks on client-sent pack names refuse a path into them', () => {
    for (const name of HOSTILE) { expect(isSafeId(name)).toBe(false); expect(isSafePov(name)).toBe(false); }
  });

  it.each(['/api/source-documents/:docId', '/api/source-documents/:docId/file'])('%s reads neither for a hostile id, under a second topic', async (route) => {
    const reads: string[] = [];
    const read = vi.fn(async (p: string) => { reads.push(p); return null; });
    const backend = { readFile: read, readBinaryFile: read, listDirectory: async (d: string) => { reads.push(d); return []; } };
    const routes: Array<{ method: string; path: string; handler: Handler }> = [];
    registerSourcesRoutes(createRouter(routes), {
      defaultTopicId: BUILTIN_AI_CONTEXT.id,
      topic: { forRequest: async () => nonAiTopicContext(), registry: { defaultId: BUILTIN_AI_CONTEXT.id, has: () => true } },
      topicBackends: { get: async () => ({ backend }) },
      ensureSessionBranch: async () => undefined,
      topicAllowsAnonymousReading: () => true,
    } as unknown as ServerCtx);
    const handler = routes.find((r) => r.method === 'GET' && r.path === route)!.handler;
    // A valid id first proves the rig reaches the backend; without it the assertion below would hold even if nothing were read.
    for (const name of ['textdoc', ...HOSTILE]) {
      const res = { writableEnded: false, headersSent: false, setHeader() {}, getHeader() { return undefined; }, writeHead() {}, write() { return true; }, on() { return this; }, end() {} };
      const url = route.replace(':docId', encodeURIComponent(name));
      await handler({ url, method: 'GET', headers: {}, socket: {} } as unknown as IncomingMessage, res as unknown as ServerResponse, undefined);
    }
    expect(reads.some((p) => p.includes('textdoc'))).toBe(true);
    expect(reads.filter((p) => PRIVATE.test(p))).toEqual([]);
  });
});
