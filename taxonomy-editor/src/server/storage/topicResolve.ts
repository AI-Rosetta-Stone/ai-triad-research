// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2161 (Phase 6, PR1 stage B2): the thin wrappers a store calls instead of `resolveDataPath` / `resolveStatePath` once it is topic-aware.
 *
 * For the DEFAULT topic (the registry's `defaultId`, the AI topic today) the answer is exactly today's: `resolveDataPath(rel)` / `resolveStatePath(rel)`, byte for byte
 * (the golden test pins a list of the AI topic's real paths). For ANY OTHER topic the relative path is classified by `topicRoots.ts` (a closed list): a blob kind gives
 * `{ kind, container class, blob name }` whose name `topicBlobName` has already checked; a root that is not a blob kind (pack content, a write into the pack repository,
 * the `_local` store) is refused, as is an unclassified root, so a non-default topic is NEVER resolved against the default topic's data root.
 *
 * The topic comes in as an ARGUMENT, with the default's id beside it (`server.ts` owns the registry; nothing here imports it). `requestTopicTarget` is the request-scoped
 * form. Nothing here reads the file system, and nothing calls it yet: wiring each store is its own PR.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { assertTopicId } from '../../../../lib/topic/topicId.js';
import { resolveDataPath, resolveStatePath } from '../config.js';
import { getRequestTopicId } from '../logger.js';
import { classifyTopicRoot, TOPIC_ROOT_NOT_BLOB } from './topicRoots.js';
import { topicBlobName } from './topicPaths.js';
import { TOPIC_BLOB_KIND_CLASS, type TopicBlobClass, type TopicBlobKind } from './topicBlobKinds.js';

export type TopicTarget =
  | { route: 'default'; path: string }
  /** A SITE-level root (the admin feedback inbox, the error list): every topic's address is the site's one location. */
  | { route: 'site'; path: string }
  | { route: 'blob'; kind: TopicBlobKind; blobClass: TopicBlobClass; name: string };

function resolveFor(topicId: string, defaultTopicId: string, rel: string, defaultPath: (rel: string) => string): TopicTarget {
  if (typeof defaultTopicId !== 'string' || defaultTopicId === '') throw new ActionableError({ goal: 'Resolve a data path for a topic', problem: 'the default topic id is missing', location: 'server/storage/topicResolve.ts', nextSteps: ["Pass the registry's defaultId."], code: 'TOPIC_DEFAULT_MISSING' });
  if (topicId === defaultTopicId) return { route: 'default', path: defaultPath(rel) }; // the default id may be a legacy id that assertTopicId would refuse (`ai`): it is compared, not built into a name
  assertTopicId(topicId);
  const r = classifyTopicRoot(rel); // refuses an unclassified root, `_local`, and any path that escapes
  if (r.route === 'not-blob') {
    throw new ActionableError({
      goal: 'Resolve a data path for a non-default topic',
      problem: `"${rel.split('/')[0]}" is not a topic blob root: ${r.why}`,
      location: 'server/storage/topicResolve.ts',
      nextSteps: ['Reach it through the topic\'s own backend/context (t/2173), not through a blob path; it is never resolved against the default topic.'],
      code: TOPIC_ROOT_NOT_BLOB,
    });
  }
  if (r.route === 'site') return { route: 'site', path: defaultPath(rel) };
  return { route: 'blob', kind: r.kind, blobClass: TOPIC_BLOB_KIND_CLASS[r.kind], name: topicBlobName(r.kind, topicId, ...r.parts) };
}

/** The target of a DATA path for `topicId`: the default topic's `resolveDataPath(rel)` unchanged, or the blob of a non-default topic. */
export function resolveTopicDataTarget(topicId: string, defaultTopicId: string, rel: string): TopicTarget {
  return resolveFor(topicId, defaultTopicId, rel, resolveDataPath);
}

/** The target of a STATE path for `topicId`: the default topic's `resolveStatePath(rel)` unchanged, or the blob of a non-default topic. */
export function resolveTopicStateTarget(topicId: string, defaultTopicId: string, rel: string): TopicTarget {
  return resolveFor(topicId, defaultTopicId, rel, resolveStatePath);
}

/** Is the current request's topic other than the default? For a caller that has no path to resolve but must not use a default-topic one (throws when the request has no topic). */
export function isRequestTopicOtherThan(defaultTopicId: string): boolean {
  return getRequestTopicId() !== defaultTopicId;
}

/** The request-scoped form: the topic of the current request (throws when the request has none, never a default). */
export function requestTopicTarget(defaultTopicId: string, rel: string): TopicTarget {
  return resolveTopicDataTarget(getRequestTopicId(), defaultTopicId, rel);
}
