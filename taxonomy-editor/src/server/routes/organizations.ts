// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1383 (route extraction, t/1347 follow-up): the /api/organizations route
// cluster (t/1225, read-only public taxonomy data), moved verbatim out of
// server.ts behind the registration seam. Handlers depend only on module-level
// imports, so ServerCtx is threaded but unused. No collision pairs — /:id is
// 3-segment, the by-* routes 4-segment (see routeTable.test.ts).

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param, query, statusForError } from '../httpKit.js';
import { topicReaders } from './topicReaders.js';
import { readOrganizationsFor, readOrganizationEdgesFor } from '../storage/topicPackFileReaders.js';
import { createTopicEvidenceIndexCache } from './topicEvidenceIndexCache.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import * as organizations from '../organizations.js';
import type { Pov } from '../organizations.js';
import { isCampKey } from '../topicCamps.js';
import { getOrganizationsReadStatus } from '../storage/fileIO.js';

export function registerOrganizationsRoutes(r: Router, ctx: ServerCtx): void {
  const { get } = r;
  const { isDefault, scopeOf } = topicReaders(ctx);
  // t/2170 B2 group 4: another topic's reverse indexes, built from ITS organizations and edge files (strict, base ref) and cached PER topic (the same cache shape as the evidence index:
  // one entry per topic id, concurrent misses share one read, a failed read is never cached). The default topic keeps organizations.ts's own cache untouched.
  const topicIndexes = createTopicEvidenceIndexCache();
  const indexesOf = async (topic: Parameters<typeof scopeOf>[0]): Promise<organizations.TopicOrgIndexes> => {
    const built = await topicIndexes.get(topic.id, async () => {
      const scope = await scopeOf(topic);
      return organizations.buildTopicOrgIndexes(await readOrganizationsFor(scope), await readOrganizationEdgesFor(scope));
    });
    return built as organizations.TopicOrgIndexes;
  };

  // GET /api/organizations?type=&pov=  — list all (optional type / pov-alignment filters)
  get('/api/organizations', async (req, res) => {
    try {
      // An unknown ?pov= is ignored (no filter), as before; whether it is a camp comes from the topic context (t/1969 S3), resolved once and only when a pov is asked for.
      const povParam = query(req, 'pov');
      const pov = povParam && isCampKey(await ctx.topic.current(), povParam) ? povParam : null;
      const rows = await organizations.listOrganizations({ type: query(req, 'type'), pov });
      // t/4584 (TL incident, root cause: GitHub App rate-limit exhaustion): an
      // empty list from a DEGRADED read must not render as "no organizations" —
      // that was the incident's actual symptom. 503, not 200 [].
      if (rows.length === 0) {
        const status = getOrganizationsReadStatus();
        if (status.degraded) {
          error(res, `Organizations registry temporarily unavailable: ${status.reason}`, 503);
          return;
        }
      }
      json(res, rows);
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to list organizations', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // GET /api/organizations/by-pov/:pov?direction=for|against&threshold=0.3
  get('/api/organizations/by-pov/:pov', async (req, res) => {
    try {
      const pov = param(req, 'pov', '/api/organizations/by-pov/:pov');
      if (!isCampKey(await ctx.topic.current(), pov)) { error(res, `Unknown POV camp: ${pov}`, 400); return; } // once per request (t/1969 S3)
      const direction = query(req, 'direction') === 'against' ? 'against' : 'for';
      json(res, await organizations.organizationsByPov(pov as Pov, direction));
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to query organizations by POV', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // GET /api/organizations/by-topic/:topicRef  — orgs engaged with a situation (sit-*)
  get('/api/organizations/by-topic/:topicRef', async (req, res) => {
    try {
      const topic = await ctx.topic.forRequest(); // t/2170 B2 group 4: the request topic, once
      const topicRef = param(req, 'topicRef', '/api/organizations/by-topic/:topicRef');
      if (!isDefault(topic)) res.setHeader('Cache-Control', 'private, no-store'); // another topic's answer is never shared (PA t/2170#63)
      json(res, isDefault(topic) ? await organizations.organizationsByTopic(topicRef) : organizations.organizationsByTopicIn(await indexesOf(topic), topicRef));
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to query organizations by topic', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, 'The organizations could not be read', statusForError(err), err); }
  });

  // GET /api/organizations/by-policy/:policyId  — orgs supporting/opposing a policy (pol-*)
  get('/api/organizations/by-policy/:policyId', async (req, res) => {
    try {
      json(res, await organizations.organizationsByPolicy(param(req, 'policyId', '/api/organizations/by-policy/:policyId')));
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to query organizations by policy', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });

  // GET /api/organizations/:id/edges  — actor-relationship edges incident to an org
  // (allies/competitors/funders derivable client-side by filtering on `type`). 4-segment
  // param-then-literal; registered after the by-* literals so /…/by-*/edges resolves to
  // the by-* handler, before the 3-segment :id below. (t/1530)
  get('/api/organizations/:id/edges', async (req, res) => {
    try {
      const topic = await ctx.topic.forRequest(); // t/2170 B2 group 4: the request topic, once
      const orgId = param(req, 'id', '/api/organizations/:id/edges');
      if (!isDefault(topic)) res.setHeader('Cache-Control', 'private, no-store'); // another topic's answer is never shared (PA t/2170#63)
      json(res, isDefault(topic) ? await organizations.organizationEdges(orgId) : organizations.organizationEdgesIn(await indexesOf(topic), orgId));
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to query organization edges', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, 'The organization edges could not be read', statusForError(err), err); }
  });

  // GET /api/organizations/:id  — single org (registered last; :id must not shadow the by-* literals)
  get('/api/organizations/:id', async (req, res) => {
    try {
      const org = await organizations.getOrganizationById(param(req, 'id', '/api/organizations/:id'));
      if (!org) { error(res, 'Organization not found', 404); return; }
      json(res, org);
    } catch (err) { getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'Failed to load organization', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); error(res, String(err), 500, err); }
  });
}
