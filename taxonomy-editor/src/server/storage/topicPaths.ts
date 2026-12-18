// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2161 (Phase 6, PR1): the one builder of a non-default topic's blob names, and the containment check every backend applies to a blob name.
 *
 * A name is `<kind>/<topicId>/<part>/...`: the kind from the fixed list (topicBlobKinds.ts), the topic id validated by `assertTopicId`/`topicKey` (lib/topic), each further
 * part ONE plain segment. `assertBlobNameInTopic` re-checks a finished name, so topic A can never address `<kind>/B/...` for any kind, an id that is a prefix of another's
 * (`energy`, `energy-policy`) never matches the other's names, and `..`, an absolute path, a backslash, a colon or an empty segment is refused with the stable code
 * `TOPIC_PATH_ESCAPE`. The AI (default) topic is not built here: its paths are today's, untouched, and `ai` is not a valid topic id, so it can never name a topic root.
 * Nothing here reads the file system or a store.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { assertTopicId, topicKey } from '../../../../lib/topic/topicId.js';
import { getRequestTopicId } from '../logger.js';
import {
  TOPIC_BLOB_KINDS, TOPIC_BLOB_KIND_CLASS, TOPIC_CONTAINERS, isTopicBlobKind,
  type TopicBlobKind, type TopicEnvironment,
} from './topicBlobKinds.js';

export const TOPIC_PATH_ESCAPE = 'TOPIC_PATH_ESCAPE';
export const TOPIC_KIND_INVALID = 'TOPIC_KIND_INVALID';

function escape(problem: string): never {
  throw new ActionableError({
    goal: 'Build a blob name under a topic',
    problem,
    location: 'server/storage/topicPaths.ts',
    nextSteps: ['Pass the kind from topicBlobKinds.ts and each path segment as its own argument; never a string that already holds "/" or "..".'],
    code: TOPIC_PATH_ESCAPE,
  });
}

/** The kind, or an ActionableError (`TOPIC_KIND_INVALID`) when it is not in the fixed list. */
export function assertTopicBlobKind(kind: unknown): TopicBlobKind {
  if (!isTopicBlobKind(kind)) {
    throw new ActionableError({
      goal: 'Use a blob kind', problem: `not a topic blob kind (got ${typeof kind === 'string' ? JSON.stringify(kind.slice(0, 40)) : typeof kind})`,
      location: 'server/storage/topicPaths.ts', nextSteps: [`Use one of: ${TOPIC_BLOB_KINDS.join(', ')}`], code: TOPIC_KIND_INVALID,
    });
  }
  return kind;
}

/** A relative path as plain segments, or `TOPIC_PATH_ESCAPE`: no empty, '.', '..', absolute, backslash, colon or NUL segment. A trailing '/' is refused. */
export function plainSegments(subPath: string): string[] {
  if (typeof subPath !== 'string' || subPath === '') return escape('the path is empty or not a string');
  if (subPath.startsWith('/') || /[\\:\0]/.test(subPath)) return escape('the path is absolute or holds a backslash, a colon or a NUL');
  const segments = subPath.split('/');
  for (const s of segments) if (s === '' || s === '.' || s === '..') return escape('the path has an empty, "." or ".." segment');
  return segments;
}

/** The blob name `<kind>/<topicId>/<part>/...` (`<kind>/<topicId>/` with no parts, the prefix of everything under the topic). */
export function topicBlobName(kind: TopicBlobKind, topicId: string, ...parts: readonly string[]): string {
  const name = `${assertTopicBlobKind(kind)}/${topicKey(topicId, ...parts)}`;
  assertBlobNameInTopic(name, kind, topicId);
  return name;
}

/** The containment check a backend applies to ANY blob name it is about to read, write, list or delete for this kind and topic: both leading segments must be exactly these. */
export function assertBlobNameInTopic(name: string, kind: TopicBlobKind, topicId: string): void {
  assertTopicBlobKind(kind);
  assertTopicId(topicId);
  if (typeof name !== 'string') return escape('the blob name is not a string');
  if (name.startsWith('/') || /[\\:\0]/.test(name)) return escape('the blob name is absolute or holds a backslash, a colon or a NUL');
  const segments = name.split('/');
  const trailingPrefix = segments.length === 3 && segments[2] === ''; // `<kind>/<id>/` is the prefix of a whole topic
  const inner = trailingPrefix ? segments.slice(0, 2) : segments;
  // Under the topic means `<kind>/<id>/` plus at least one segment (or exactly the prefix `<kind>/<id>/`): `<kind>/<id>` alone is a different blob NAME, outside it.
  if (!trailingPrefix && segments.length < 3) return escape(`the blob name is not under ${kind}/${topicId}/`);
  if (inner[0] !== kind || inner[1] !== topicId) return escape(`the blob name does not start with ${kind}/${topicId}/`);
  for (const s of inner) if (s === '' || s === '.' || s === '..') return escape('the blob name has an empty, "." or ".." segment');
}

/** `topicBlobName` from a relative sub-path string such as `debates/debate-x.json` (each segment checked as a plain segment first). */
export function resolveTopicPath(kind: TopicBlobKind, topicId: string, subPath: string): string {
  return topicBlobName(kind, topicId, ...plainSegments(subPath));
}

/** The container and blob name for a kind and topic in an environment: the container comes from the kind's CLASS, never from the name. */
export function topicBlobTarget(kind: TopicBlobKind, topicId: string, env: TopicEnvironment, ...parts: readonly string[]): { container: string; name: string } {
  return { container: TOPIC_CONTAINERS[env][TOPIC_BLOB_KIND_CLASS[assertTopicBlobKind(kind)]], name: topicBlobName(kind, topicId, ...parts) };
}

/** Every kind's prefix for one topic, `<kind>/<topicId>/`, with its container: what removing or handing over a topic must clear, one prefix per kind and none missed. */
export function topicKindPrefixes(topicId: string, env: TopicEnvironment): { kind: TopicBlobKind; container: string; prefix: string }[] {
  return TOPIC_BLOB_KINDS.map(kind => ({ kind, container: TOPIC_CONTAINERS[env][TOPIC_BLOB_KIND_CLASS[kind]], prefix: topicBlobName(kind, topicId) }));
}

/** The blob name for the CURRENT request's topic. Throws when the request has no topic resolution (never falls back to a default). */
export function requestTopicBlobName(kind: TopicBlobKind, ...parts: readonly string[]): string {
  return topicBlobName(kind, getRequestTopicId(), ...parts);
}
