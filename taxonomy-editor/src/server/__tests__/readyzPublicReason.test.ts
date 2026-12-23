// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2933 (Security): /readyz is public, so a failed data root answers a reason CODE, never the boot error text. Through the real registerMetaRoutes handler.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerMetaRoutes } from '../routes/meta.js';
import { setDataRootFailed, __resetDataRootReadinessForTest } from '../routes/dataRootReadiness.js';

const routes: Array<{ method: string; path: string; handler: Handler }> = [];
registerMetaRoutes(createRouter(routes), { getGithubBackend: () => null } as never);
const readyz = routes.find((r) => r.method === 'GET' && r.path === '/readyz')!.handler;

async function call(): Promise<{ status: number; text: string }> {
  const out = { status: 200, text: '' };
  const res = { writeHead: (s: number) => { out.status = s; }, end: (t?: string) => { out.text = t ?? ''; }, setHeader: () => {}, writableEnded: false, headersSent: false } as unknown as ServerResponse;
  await readyz({ url: '/readyz', headers: {}, method: 'GET' } as unknown as IncomingMessage, res, null);
  return out;
}

beforeEach(() => __resetDataRootReadinessForTest());

describe('GET /readyz — the failed reason is a code (t/2933)', () => {
  it.each([
    "the default topic lists repo 'secret-org/secret-repo' but the process-wide repository (GITHUB_REPO) is 'other/x'",
    "Topic 'energy' data root sentinel 'topic.json' is missing or empty. dataRoot=/mnt/secret/share",
    'ENOENT: no such file or directory, open /mnt/secret/share/taxonomy',
  ])('leaks nothing of: %s', async (message) => {
    setDataRootFailed(message);
    const r = await call();
    expect(r.status).toBe(503);
    expect(JSON.parse(r.text)).toEqual({ status: 'failed', reason: expect.stringMatching(/^data-root-failed: [a-z_]+$/) });
    expect(r.text).not.toMatch(/secret|\/mnt|GITHUB_REPO|github-api/);
  });
});
