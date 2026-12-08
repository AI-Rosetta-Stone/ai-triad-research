// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1623: the debate-glossary methods of the web bridge, extracted from web-bridge.ts (at its max-lines ceiling) so the link-target
// methods fit. Same behaviour as before for load, save, draft and similar entities (t/1531, t/1563); new: searchLinkTargets,
// getGlossaryLinkCapabilities, and the registry-add guards on save.

import { getClientConfig } from '../lib/clientConfig';
import { fromCommunityGlossaryResponse, saveGlossaryOverWeb, type CommunityGlossaryResponse } from './communityGlossary';
import { assertRegistryAddSupportedOnWeb, assertSingleRegistryAdd, searchLinkTargetsOverWeb, webGlossaryLinkCapabilities } from './linkTargets';
import type { AppAPI, DebateGlossary } from './types';
import type { LinkCards } from './debateGlossaryTypes';

export interface WebHttp {
  get: <T>(path: string) => Promise<T>;
  put: <T>(path: string, body?: unknown) => Promise<T>;
  post: <T>(path: string, body?: unknown) => Promise<T>;
}

type GlossaryMethods = Pick<AppAPI, 'loadDebateGlossary' | 'saveDebateGlossary' | 'draftGlossaryTerm' | 'findSimilarEntities' | 'searchLinkTargets' | 'getGlossaryLinkCapabilities'>;

export function webGlossaryMethods({ get, put, post }: WebHttp): GlossaryMethods {
  return {
    loadDebateGlossary: async (id, opts) => {
      const base = `/api/${opts?.community ? 'community/debates' : 'debates'}/${encodeURIComponent(id)}/glossary`;
      if (opts?.community) return fromCommunityGlossaryResponse(id, await get<CommunityGlossaryResponse>(base)); // its own shape (communityGlossary.ts)
      const res = await get<{ glossary: DebateGlossary | null; version: string | null; cards?: LinkCards }>(base);
      return { glossary: res.glossary ?? { schema_version: 1, debate_id: id, entries: [] }, version: res.version ?? '', ...(res.cards ? { cards: res.cards } : {}) };
    },
    // async: a refusal is a rejected promise, never a synchronous throw out of a Promise-returning method
    saveDebateGlossary: async (id, glossary, baseVersion, opts) => {
      assertSingleRegistryAdd(opts?.registryAdd);
      assertRegistryAddSupportedOnWeb(opts?.registryAdd);
      return saveGlossaryOverWeb(put, id, glossary, baseVersion, opts?.community === true);
    },
    draftGlossaryTerm: ({ debateId, ...body }) => post(`/api/debates/${encodeURIComponent(debateId)}/glossary/draft`, body),
    findSimilarEntities: (term) => get(`/api/entities/similar?q=${encodeURIComponent(term)}`),
    searchLinkTargets: async (req) => searchLinkTargetsOverWeb(get, req),
    getGlossaryLinkCapabilities: async () => webGlossaryLinkCapabilities(getClientConfig() as { glossaryLinkKinds?: boolean }),
  };
}
