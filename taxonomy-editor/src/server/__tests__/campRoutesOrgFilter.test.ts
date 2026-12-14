// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S3 (Quality p/17#262): GET /api/organizations?pov= on a topic whose camps are NOT the AI camps. campRoutesTopic.test.ts mocks listOrganizations and so cannot see the
// filter itself; this file runs the REAL route and the REAL organizations module over a mocked registry read, with a two-camp topic (pro, con). A filter that still tested the
// AI camp literals would leave a custom camp unfiltered and answer every organization.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const { readOrganizationsMock, readOrganizationEdgesMock } = vi.hoisted(() => ({ readOrganizationsMock: vi.fn(), readOrganizationEdgesMock: vi.fn() }));
vi.mock('../storage/fileIO.js', () => ({
  readOrganizations: readOrganizationsMock, readOrganizationEdges: readOrganizationEdgesMock,
  getOrganizationsReadStatus: () => ({ degraded: false, reason: null }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import * as orgs from '../organizations.js';
import { createRouter, type Handler } from '../httpKit.js';
import { registerOrganizationsRoutes } from '../routes/organizations.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { createTopicContext, type TopicContext } from '../../../../lib/topic/context.js';

/** A topic with two camps, pro and con, neither of them an AI camp. */
function twoCampTopic(): TopicContext {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as { camps: { key: string; prefix: string; taxonomyFile: string }[] };
  m.camps = [{ ...m.camps[0], key: 'pro', prefix: 'pro', taxonomyFile: 'pro.json' }, { ...m.camps[1], key: 'con', prefix: 'con', taxonomyFile: 'con.json' }];
  return createTopicContext(m as never, { packRoot: 'D:/two-camps' });
}

const ORGS = [
  { id: 'org-pro-1', name: 'Pro One', type: 'advocacy', pov_alignment: { pro: { tier: 'champions' } } },
  { id: 'org-pro-2', name: 'Pro Two', type: 'think_tank', pov_alignment: { pro: { tier: 'leans_toward' }, con: { tier: 'opposes' } } },
  { id: 'org-con-1', name: 'Con One', type: 'advocacy', pov_alignment: { con: { tier: 'champions' } } },
  { id: 'org-none', name: 'Neither', type: 'corporate', pov_alignment: { pro: { tier: 'mixed_or_silent' } } },
];

async function list(topic: TopicContext, qs: string): Promise<{ status: number; ids: string[] }> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerOrganizationsRoutes(createRouter(routes), { topic: { current: async () => topic, stats: () => ({}) } } as unknown as ServerCtx);
  const route = routes.find((r) => r.method === 'GET' && r.path === '/api/organizations')!;
  const req = { url: `/api/organizations${qs}`, method: 'GET', headers: {} } as unknown as IncomingMessage;
  let status = 200; let out: unknown;
  const res = { writableEnded: false, headersSent: false, req, writeHead(s: number) { status = s; this.headersSent = true; }, end(b?: string) { out = b ? JSON.parse(b) : undefined; this.writableEnded = true; }, setHeader() {} } as unknown as ServerResponse;
  await route.handler(req, res);
  return { status, ids: (out as { id: string }[]).map((o) => o.id) };
}

beforeEach(() => {
  readOrganizationsMock.mockReset().mockResolvedValue({ organizations: ORGS });
  readOrganizationEdgesMock.mockReset().mockResolvedValue([]);
  orgs.resetOrganizationsCache();
});

describe('GET /api/organizations ?pov= on a topic with its own camps (t/1969 S3)', () => {
  it('?pov=pro returns only the organizations leaning toward or championing pro', async () => {
    const r = await list(twoCampTopic(), '?pov=pro');
    expect(r.status).toBe(200);
    expect(r.ids).toEqual(['org-pro-1', 'org-pro-2']);
  });
  it('?pov=con returns only con\'s (an opposing tier is not alignment)', async () => {
    expect((await list(twoCampTopic(), '?pov=con')).ids).toEqual(['org-con-1']);
  });
  it('?pov=skeptic is NOT a camp of this topic: it is ignored and every organization is returned, as an unknown pov always was', async () => {
    expect((await list(twoCampTopic(), '?pov=skeptic')).ids).toEqual(['org-pro-1', 'org-pro-2', 'org-con-1', 'org-none']);
  });
  it('no ?pov= returns every organization, and ?type= still composes with a camp filter', async () => {
    expect((await list(twoCampTopic(), '')).ids).toHaveLength(4);
    expect((await list(twoCampTopic(), '?pov=pro&type=think_tank')).ids).toEqual(['org-pro-2']);
  });
  it('on the built-in topic the AI camps still filter and a custom camp name is ignored', async () => {
    readOrganizationsMock.mockResolvedValue({ organizations: [
      { id: 'o-skp', name: 'S', type: 'advocacy', pov_alignment: { skeptic: { tier: 'champions' } } },
      { id: 'o-acc', name: 'A', type: 'advocacy', pov_alignment: { accelerationist: { tier: 'champions' } } },
    ] });
    orgs.resetOrganizationsCache();
    expect((await list(BUILTIN_AI_CONTEXT, '?pov=skeptic')).ids).toEqual(['o-skp']);
    expect((await list(BUILTIN_AI_CONTEXT, '?pov=pro')).ids).toEqual(['o-skp', 'o-acc']);
  });
});
