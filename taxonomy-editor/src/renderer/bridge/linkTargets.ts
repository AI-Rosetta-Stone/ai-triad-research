// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1623 (t/1616 E; HLD §4, §9-§11): the web side of the glossary link-target bridge. The search is TaxonomyServer's admin-only route
// (GET /api/link-targets/search); registry-add (creating a registry entry from a term) is desktop-only in v1, so on web the bridge
// refuses it BEFORE any network call with a typed error, never silently dropping the request or saving the plain text term.
// The desktop answers the same shapes over IPC (electron-bridge.ts). The input limits are the route's (q 1-200, at most 10 aliases of 1-80).

import { ActionableError } from '@lib/debate/errors';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { GlossaryLinkCapabilities, LinkTargetSearchRequest, LinkTargetSearchResult, RegistryAddRequest } from './debateGlossaryTypes';

export const REGISTRY_ADD_UNSUPPORTED_REASON = 'Adding to a registry is available in the desktop app for now';

const MAX_QUERY = 200;
const MAX_ALIASES = 10;
const MAX_ALIAS = 80;

/** The route's query, from the term and its aliases: trimmed, blanks and duplicates dropped, over-long aliases skipped, at most 10. An empty or over-long term is refused. */
export function prepareLinkSearch(req: LinkTargetSearchRequest): { q: string; aliases: string[]; limit?: number } {
  const q = (req.term ?? '').trim();
  if (q === '' || q.length > MAX_QUERY) {
    throw new ActionableError({
      goal: 'Search the registries for a link target',
      problem: q === '' ? 'The term to search for is empty' : `The term to search for is longer than ${MAX_QUERY} characters`,
      location: 'bridge/linkTargets.ts (prepareLinkSearch)',
      nextSteps: ['Type the term (1 to 200 characters) and search again'],
      code: 'link_search_term_invalid',
    });
  }
  const seen = new Set<string>([q.toLowerCase()]);
  const aliases: string[] = [];
  for (const raw of req.aliases ?? []) {
    const a = (raw ?? '').trim();
    if (a === '' || a.length > MAX_ALIAS || seen.has(a.toLowerCase())) continue;
    seen.add(a.toLowerCase());
    aliases.push(a);
    if (aliases.length === MAX_ALIASES) break;
  }
  return { q, aliases, ...(typeof req.limit === 'number' && req.limit > 0 ? { limit: Math.floor(req.limit) } : {}) };
}

type Get = <T>(path: string) => Promise<T>;

export function searchLinkTargetsOverWeb(get: Get, req: LinkTargetSearchRequest): Promise<LinkTargetSearchResult> {
  const { q, aliases, limit } = prepareLinkSearch(req);
  const params = [`q=${encodeURIComponent(q)}`, ...aliases.map((a) => `alias=${encodeURIComponent(a)}`), ...(limit ? [`limit=${limit}`] : [])];
  return get<LinkTargetSearchResult>(`/api/link-targets/search?${params.join('&')}`);
}

/** A save carries at most ONE registryAdd (desktop contract). Refused here so the caller gets a plain error, on both builds. */
export function assertSingleRegistryAdd(list: readonly RegistryAddRequest[] | undefined): void {
  if (list && list.length > 1) {
    throw new ActionableError({
      goal: 'Save a glossary term and add it to a registry',
      problem: `A save can add one term to a registry, not ${list.length}`,
      location: 'bridge/linkTargets.ts (assertSingleRegistryAdd)',
      nextSteps: ['Save the terms one at a time'],
      code: 'registry_add_limit',
    });
  }
}

/** Web v1: creating registry entries is a write to the production corpus and needs its own review (HLD §11.3). Refuse before any request. */
export function assertRegistryAddSupportedOnWeb(list: readonly RegistryAddRequest[] | undefined): void {
  if (!list || list.length === 0) return;
  const err = new ActionableError({
    goal: 'Add a glossary term to a registry',
    problem: REGISTRY_ADD_UNSUPPORTED_REASON,
    location: 'bridge/linkTargets.ts (assertRegistryAddSupportedOnWeb)',
    nextSteps: ['Save the term without adding it to a registry, or use the desktop app'],
    code: 'registry_add_unsupported',
  });
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'web-bridge', level: 'warn',
    message: 'Registry add refused on web (unsupported in v1); the save was not sent',
    error: { name: err.name, message: err.problem, stack: err.stack },
  });
  throw err;
}

/** What the editor may offer on web: non-entity links follow the server flag (client config), registry-add is off with its reason. */
export function webGlossaryLinkCapabilities(clientConfig: { glossaryLinkKinds?: boolean }): GlossaryLinkCapabilities {
  return { nonEntityLinks: clientConfig.glossaryLinkKinds === true, registryAdd: false, registryAddReason: REGISTRY_ADD_UNSUPPORTED_REASON };
}
