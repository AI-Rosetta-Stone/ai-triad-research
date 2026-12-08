// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1621 (t/1616 C, HLD §4, §10): GET /api/link-targets/search?q=<term>&alias=<a>&alias=<b>
// One search across the linkable registries (entities, organizations, vocabulary, intellectual lineage), grouped by kind, for the
// admin's "link to an existing item" picker. Admin only: a hosted anonymous caller is refused in the handler (403 anon_route_blocked),
// then requireAdminOrOperator (the local operator server has no admin, TL t/1621); the anonymous GET allowlist also denies it.
// While glossary.linkKinds is off only the entity group is searched and offered (the PUT would refuse the rest). A registry that
// will not load is { kind, error } for that group, never an empty list; all four failing is still a 200. The ranking is Shared Lib's
// searchLinkTargets (t/1620); the registries are loaded through the storage backend (ai/linkRegistries.ts).

import { createHash } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error } from '../httpKit.js';
import { requireAdminOrOperator } from './adminGate.js';
import { refuseAnonymous } from './glossary.js';
import { getConfig } from '../runtimeConfig.js';
import { log } from '../logger.js';
import { loadServerRegistries, productionLinkRegistryReaders, type LinkRegistryReaders } from '../ai/linkRegistries.js';
import { productionSimilarityDeps } from '../ai/entitySimilarity.js';
import { searchLinkTargets, type EntityVectorInputs } from '../../../../lib/linkTargets/searchLinkTargets.js';
import { LINK_KINDS, type LinkKind, type SearchGroup, type LinkRow } from '../../../../lib/linkTargets/types.js';

const MAX_QUERY_CHARS = 200;
const MAX_ALIASES = 10;
const MAX_ALIAS_CHARS = 80;

export interface LinkTargetsDeps {
  readers?: LinkRegistryReaders;
  /** Embedding inputs for the entity group, or undefined (alias/exact hits only, with a WARN). */
  entityVectors?: (query: string) => Promise<EntityVectorInputs | undefined>;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

async function productionEntityVectors(query: string): Promise<EntityVectorInputs | undefined> {
  const deps = productionSimilarityDeps();
  try {
    const envelope = await deps.readVectors();
    if (!envelope) return undefined;
    const queryVector = await deps.embedQuery(query);
    return { queryVector, getVector: (id) => envelope.vectors?.[id], getSrcHash: (id) => envelope._src_hashes?.[id], digest: sha256 };
  } catch (err) {
    log.api.warn({ component: 'link-targets', reason: 'entity_vectors_unavailable', err: String(err).slice(0, 200) }, 'Link-target search: entity embeddings are unavailable; entity hits are by name and alias only');
    return undefined;
  }
}

/** The one row to highlight: the only 'exact' row if exactly one exists, else the only 'alias' row if there is no exact one and exactly one alias row. Otherwise none. */
export function preselectOf(groups: SearchGroup[]): { kind: LinkKind; id: string } | null {
  const rows: LinkRow[] = groups.flatMap((g) => ('rows' in g ? g.rows : []));
  for (const reason of ['exact', 'alias'] as const) {
    const hits = rows.filter((r) => r.matchReason === reason);
    if (hits.length === 1) return { kind: hits[0].kind, id: hits[0].id };
    if (hits.length > 1) return null;
  }
  return null;
}

function bad(res: ServerResponse, message: string, field: string): void {
  error(res, message, 400, undefined, { field });
}

function parseParams(req: IncomingMessage, res: ServerResponse): { q: string; aliases: string[] } | null {
  const params = new URL(req.url ?? '/', 'http://x').searchParams;
  const q = (params.get('q') ?? '').trim();
  if (q.length < 1 || q.length > MAX_QUERY_CHARS) { bad(res, `q must be 1 to ${MAX_QUERY_CHARS} characters`, 'q'); return null; }
  const aliases = params.getAll('alias').map((a) => a.trim()).filter((a) => a !== '');
  if (aliases.length > MAX_ALIASES) { bad(res, `at most ${MAX_ALIASES} aliases`, 'alias'); return null; }
  if (aliases.some((a) => a.length > MAX_ALIAS_CHARS)) { bad(res, `an alias must be at most ${MAX_ALIAS_CHARS} characters`, 'alias'); return null; }
  return { q, aliases };
}

async function search(d: Required<LinkTargetsDeps>, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (refuseAnonymous(res)) return;
  if (!requireAdminOrOperator(res)) return;
  const params = parseParams(req, res);
  if (params === null) return;
  const kinds: readonly LinkKind[] = getConfig().glossary.linkKinds ? LINK_KINDS : ['entity'];
  try {
    const registries = await loadServerRegistries(d.readers, kinds);
    const entityVectors = kinds.includes('entity') && !('error' in (registries.search.entity ?? { error: '' })) ? await d.entityVectors(params.q) : undefined;
    const groups = searchLinkTargets(params.q, params.aliases, registries.search, { entityVectors });
    res.setHeader('Cache-Control', 'no-store');
    json(res, { groups, preselect: preselectOf(groups), linkKinds: [...kinds] });
  } catch (err) {
    log.api.warn({ component: 'link-targets', op: 'search', err: String(err).slice(0, 200) }, 'Link-target search failed');
    error(res, 'Link-target search failed', 500, err);
  }
}

export function registerLinkTargetsRoutes(r: Router, _ctx: ServerCtx, deps: LinkTargetsDeps = {}): void {
  const d: Required<LinkTargetsDeps> = {
    readers: deps.readers ?? productionLinkRegistryReaders(),
    entityVectors: deps.entityVectors ?? productionEntityVectors,
  };
  const { get } = r;
  get('/api/link-targets/search', (req, res) => search(d, req, res));
}
