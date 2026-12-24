// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2176 PR 1 (Phase 6, Community): the ONE place that answers "which backend, and which blob or file name" for a community collection of ONE topic.
 *
 * - The DEFAULT topic (the registry's `defaultId`, the AI topic today) is byte for byte today's: `getUserContentBackend()` and `path.join(communityXxxDir(), file)`.
 * - Any OTHER topic gets `topicBlobBackends.get(topicId, kind)` (a `TopicContainedBackend`) and names built by `resolveTopicPath`, always '/'-joined (a backslash
 *   is refused by the containment check). Published collections (chats, debates, opeds, inquiries) live in kind `community-published`; the moderation collections
 *   (`_submissions`, `_removals`, `_edits`) in `community-moderation`. The kinds' containers differ (`topics-published` vs `topics`), so a grant on one never reaches the other.
 *
 * Nothing here is called by the stores yet: PR 2 moves each store's call sites onto `communityStoreScope(...)`. The accessor and the default id are handed in once
 * by `configureCommunityTopicStores` (server.ts), so no store imports the server context.
 */

import path from 'node:path';
import { log } from '../logger.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getUserContentBackend } from '../storage/fileIO.js';
import { resolveTopicPath } from '../storage/topicPaths.js';
import { resolveDataPath } from '../config.js';
import type { TopicBlobKind } from '../storage/topicBlobKinds.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import {
  communityChatsDir, communityDebatesDir, communityOpedsDir, communityInquiriesDir, submissionsDir, removalsDir, editsDir,
} from './communityPaths.js';

export type CommunityCollection = 'chats' | 'debates' | 'opeds' | 'inquiries' | '_submissions' | '_removals' | '_edits';

const COLLECTION_KIND: Readonly<Record<CommunityCollection, TopicBlobKind>> = {
  chats: 'community-published', debates: 'community-published', opeds: 'community-published', inquiries: 'community-published',
  _submissions: 'community-moderation', _removals: 'community-moderation', _edits: 'community-moderation',
};

const DEFAULT_DIR: Readonly<Record<CommunityCollection, () => string>> = {
  chats: communityChatsDir, debates: communityDebatesDir, opeds: communityOpedsDir, inquiries: communityInquiriesDir,
  _submissions: submissionsDir, _removals: removalsDir, _edits: editsDir,
};

export interface CommunityTopicStoresConfig {
  defaultTopicId: string;
  blobs: { get(topicId: string, kind: TopicBlobKind): StorageBackend };
}

/** Only server.ts may import the built-in manifest (topicContextResolver.test.ts), so the id is named here and a test pins it to the manifest's. */
export const UNCONFIGURED_DEFAULT_TOPIC_ID = 'ai-policy';
/** Until server.ts configures the stores, only that topic resolves, to today's backend; any other topic is refused. */
const UNCONFIGURED: CommunityTopicStoresConfig = {
  defaultTopicId: UNCONFIGURED_DEFAULT_TOPIC_ID,
  blobs: { get(topicId: string): StorageBackend { throw unconfigured(topicId); } },
};
let config: CommunityTopicStoresConfig = UNCONFIGURED;
let warnedUnconfigured = false;

/** Called once by server.ts with the registry's default id and `ctx.topicBlobBackends`. `null` restores the unconfigured state (tests). */
export function configureCommunityTopicStores(next: CommunityTopicStoresConfig | null): void { config = next ?? UNCONFIGURED; warnedUnconfigured = false; }

/** The default topic's id (for the callers that are default-topic only until PR 3 moves shared links and exports). */
export function defaultCommunityTopicId(): string { return config.defaultTopicId; }

/** One topic's view of one community collection. `dir` and `file` are the names to pass to `backend` (both '/'-joined for a non-default topic). */
export interface CommunityStoreScope {
  readonly topicId: string;
  readonly isDefault: boolean;
  readonly collection: CommunityCollection;
  readonly backend: StorageBackend;
  /** The collection's directory (for `listDirectory`). */
  readonly dir: string;
  /** The name of one file in the collection (`debate-x.json`); a path segment with '/', '..' or a backslash is refused for a non-default topic. */
  file(fileName: string): string;
}

function unconfigured(topicId: string): ActionableError {
  return new ActionableError({
    goal: `Open a community store for topic '${topicId}'`, problem: 'the community topic stores are not configured, so only the default topic resolves',
    location: 'server/community/communityTopicStore.ts',
    nextSteps: ['Call configureCommunityTopicStores({ defaultTopicId, blobs: ctx.topicBlobBackends }) at server start.'], code: 'community_topic_stores_unconfigured',
  });
}

/** Where one topic keeps the admin glossary files (`debate-<id>-glossary.json`, read with `readGlossaryFile(backend, dir, id)`). The default topic keeps them beside
 *  the items; any other topic keeps them in the PRIVATE kind `community-glossary`, never `community-published`: the file holds admin ids (t/2161#24, t/2176). */
export function communityGlossaryScope(topicId: string): { readonly isDefault: boolean; readonly backend: StorageBackend; readonly dir: string } {
  if (topicId === config.defaultTopicId) {
    const { backend, dir } = communityStoreScope(topicId, 'debates');
    return { isDefault: true, backend, dir };
  }
  return { isDefault: false, backend: config.blobs.get(topicId, 'community-glossary'), dir: resolveTopicPath('community-glossary', topicId, 'debates') };
}

/** Where one topic keeps the community op-ed share registry. It holds share owners, so for a non-default topic it is in the private `community-moderation` kind. */
export function communityShareRegistryScope(topicId: string): { readonly backend: StorageBackend; readonly name: string } {
  if (topicId === config.defaultTopicId) return { backend: getUserContentBackend(), name: resolveDataPath('community/oped-shares.json') };
  return { backend: config.blobs.get(topicId, 'community-moderation'), name: resolveTopicPath('community-moderation', topicId, 'oped-shares.json') };
}

/** The scope of `collection` for `topicId`. A non-default topic never resolves against the default topic's directories or backend. */
export function communityStoreScope(topicId: string, collection: CommunityCollection): CommunityStoreScope {
  const cfg = config;
  if (topicId === cfg.defaultTopicId) {
    if (cfg === UNCONFIGURED && !warnedUnconfigured) { // a fallback is always logged: the server should have configured the stores at start (TL #8303 review)
      warnedUnconfigured = true;
      log.server.warn({ component: 'community', topicId }, 'Community topic stores are not configured: serving the built-in AI topic from the default backend');
    }
    const dir = DEFAULT_DIR[collection]();
    return { topicId, isDefault: true, collection, backend: getUserContentBackend(), dir, file: (fileName) => path.join(dir, fileName) };
  }
  const kind = COLLECTION_KIND[collection];
  const backend = cfg.blobs.get(topicId, kind); // throws for an unknown topic
  return {
    topicId, isDefault: false, collection, backend,
    dir: resolveTopicPath(kind, topicId, collection),
    file: (fileName) => resolveTopicPath(kind, topicId, `${collection}/${fileName}`),
  };
}
