// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2907: how topicRouteContract.test.ts runs a data route for two topics. The default topic reads the process-wide readers, which the test file mocks to answer with
// `accelerationist` marks; the other topic reads its own backend (below), which answers with `utilities` marks. A route that reads the wrong side shows the wrong mark.

import type { IncomingMessage, ServerResponse } from 'http';
import { createRouter, type Handler } from '../httpKit.js';
import { registerEdgesRoutes } from '../routes/edges.js';
import { registerTaxonomyRoutes } from '../routes/taxonomy.js';
import { registerConflictsRoutes, invalidateConflictsCache } from '../routes/conflicts.js';
import { registerMentionsRoutes } from '../routes/mentions.js';
import { registerSourcesRoutes } from '../routes/sources.js';
import { registerOrganizationsRoutes } from '../routes/organizations.js';
import { registerEntityRoutes } from '../routes/entity.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

export const AI = 'accelerationist';
export const OTHER = 'utilities';

interface Rig {
  register: (router: ReturnType<typeof createRouter>, ctx: ServerCtx) => void;
  /** The request path for the default topic, and for the other one where the id or prefix differs. */
  url: string;
  otherUrl?: string;
  /** Only where the answer cannot hold a camp name. */
  markers?: { ai: string; other: string };
}

const edges = (url: string, otherUrl?: string): Rig => ({ register: registerEdgesRoutes, url, ...(otherUrl ? { otherUrl } : {}) });
const conflicts = (url: string): Rig => ({ register: registerConflictsRoutes, url });

export const DATA_RIGS: Readonly<Record<string, Rig>> = {
  'GET /api/data/available': { register: registerEdgesRoutes, url: '/api/data/available', markers: { ai: 'true', other: 'false' } }, // the other topic's folder is empty
  'GET /api/taxonomy/synthetic/:pov': { register: registerTaxonomyRoutes, url: '/api/taxonomy/synthetic/acc', otherUrl: '/api/taxonomy/synthetic/utl' },
  'GET /api/container-mentions/:containerId': { register: registerMentionsRoutes, url: '/api/container-mentions/c1' },
  'GET /api/lineage-categories': edges('/api/lineage-categories'),
  'GET /api/lineage-info': edges('/api/lineage-info'),
  'GET /api/source-evidence-index': { register: registerSourcesRoutes, url: '/api/source-evidence-index' },
  'GET /api/entity/:ref': { register: registerEntityRoutes, url: '/api/entity/org-1' },
  'GET /api/edges': edges('/api/edges'),
  'GET /api/edges/:index': edges('/api/edges/0'),
  'GET /api/organizations/by-topic/:topicRef': { register: registerOrganizationsRoutes, url: '/api/organizations/by-topic/sit-1' },
  'GET /api/organizations/:id/edges': { register: registerOrganizationsRoutes, url: '/api/organizations/org-1/edges' },
  'GET /api/conflicts': conflicts('/api/conflicts'),
  'GET /api/conflicts/clusters': conflicts('/api/conflicts/clusters'),
  'GET /api/cruxes': conflicts('/api/cruxes'),
  'GET /api/policy-registry': { ...conflicts('/api/policy-registry'), markers: { ai: AI, other: 'null' } }, // a topic with no policy module has none, never the default one
};

/** The other topic's own files. */
function otherFile(file: string): string | null {
  const body: Array<[RegExp, unknown]> = [
    [/organization_edges\.json$/, { edges: [{ source: 'org-1', target: OTHER, type: 'ALLIED_WITH' }] }],
    [/organizations\.json$/, { organizations: [{ id: 'org-1', name: OTHER, topic_engagement: [{ topic_ref: 'sit-1' }] }] }],
    [/\/edges\.json$/, { edges: [{ id: OTHER }] }],
    [/conflict-clusters/, { from: OTHER }],
    [/conflicts/, { conflicts: [{ id: OTHER }] }],
    [/cruxes/, { from: OTHER }],
    [/lineage_categories/, { from: OTHER }],
    [/lineage_enrichments|lineage-enrich/, { [OTHER]: { category: 'c' } }],
    [/entity_mentions/, { containers: { c1: { from: OTHER } } }],
    [/source_evidence_index/, { from: OTHER }],
    [/synthetic\/corpus_utl\.json$/, { from: OTHER }],
  ];
  const hit = body.find(([pattern]) => pattern.test(file));
  return hit ? JSON.stringify(hit[1]) : null;
}

const otherBackend = {
  readFile: async (p: string) => otherFile(p),
  readFileWithVersion: async (p: string) => { const content = otherFile(p); return content === null ? null : { content, version: 'own-v' }; },
  listDirectory: async () => [] as string[],
};

export interface RigOut { status: number; headers: Record<string, string>; body: string }

export async function runDataRoute(key: string, topic: TopicContext, open: boolean): Promise<RigOut> {
  const rig = DATA_RIGS[key];
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const isOther = topic.id !== BUILTIN_AI_CONTEXT.id;
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: async () => topic, current: async () => { throw new Error('a topic route must read forRequest(), never current()'); } },
    topicBackends: { get: async (id: string) => { if (id !== topic.id) throw new Error(`asked for the backend of ${id}`); return { backend: otherBackend }; } },
    topicAllowsAnonymousReading: () => open,
    ensureSessionBranch: async () => undefined,
  } as unknown as ServerCtx;
  rig.register(createRouter(routes), ctx);
  invalidateConflictsCache();
  const route = routes.find((r) => r.method === 'GET' && r.path === key.slice(key.indexOf(' ') + 1))!;
  const out: RigOut = { status: 200, headers: {}, body: '' };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; }, getHeader(k: string) { return out.headers[k.toLowerCase()]; },
    writeHead(s: number, h?: Record<string, string>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(h ?? {})) out.headers[k.toLowerCase()] = String(v); },
    write() { return true; }, on() { return this; },
    end(b?: string | Buffer) { out.body = b === undefined ? '' : b.toString(); this.writableEnded = true; },
  } as unknown as ServerResponse;
  await route.handler({ url: (isOther && rig.otherUrl) || rig.url, method: 'GET', headers: {} } as IncomingMessage, res, undefined);
  return out;
}
