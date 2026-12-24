// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2172 PR2 slice 2a: the ONE place a per-user store asks "which backend, and which directory or blob name" for `users/<userId>/<folder>`.
 *
 *  - Not configured (desktop, tests, a server that has not wired the topic stores) or the DEFAULT topic: exactly today's answer, the store's own backend and
 *    `resolveDataPath('users/<userId>/<folder>')` (`_local`: `resolveDataPath('<folder>')`). The unconfigured form never reads the request topic.
 * t/2172 slice 2b: the same question for a share: the owner's registry file and the public copy (`publicShareTarget`).
 *
 *  - Another topic: its `users` blob backend (or the `blobKind` the store names) and '/'-joined blob names. `_local` is refused (`TOPIC_LOCAL_REFUSED`), and a request with no resolved topic throws:
 *    a non-default topic is NEVER answered from the default topic's directories.
 */

import path from 'path';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { resolveDataPath } from '../config.js';
import { isRequestTopicOtherThan, requestTopicTarget, resolveTopicDataTarget, type TopicTarget } from './topicResolve.js';
import { topicBlobName } from './topicPaths.js';
import type { TopicBlobKind } from './topicBlobKinds.js';
import type { StorageBackend } from './storageBackend.js';

export interface UserStoreConfig {
  defaultTopicId: string;
  blobs: { get(topicId: string, kind: TopicBlobKind): StorageBackend };
  /** Every topic id of the site, the default included: a per-user LIMIT is counted over all of them (t/2172#40). */
  topicIds: () => readonly string[];
}

let config: UserStoreConfig | null = null;

/** Called once by server.ts with the registry's default id and the per-topic blob stores. `null` restores today's behaviour (tests). */
export function configureUserStoreScopes(next: UserStoreConfig | null): void { config = next; }

/** True when the stores are wired and this request is for a non-default topic: a path built for the default topic must not be used. Throws if wired and the request has no topic. */
export function isOtherTopicRequest(): boolean {
  return config !== null && isRequestTopicOtherThan(config.defaultTopicId);
}

/** For a store whose files are in the DEFAULT topic's pack repository (harvests, calibration), until it goes through the topic's own backend (t/2172 slice 2c):
 *  under another topic it refuses, so that topic's request never reads or writes the default pack. */
export function assertDefaultTopicPack(what: string): void {
  if (!isOtherTopicRequest()) return;
  throw new ActionableError({
    goal: what,
    problem: 'This store reaches only the default topic\'s pack repository, and the request is for another topic.',
    location: 'storage/userStoreScope.ts assertDefaultTopicPack',
    nextSteps: ['Use the default topic\'s address.', 'Per-topic harvest and calibration storage is t/2172 slice 2c.'],
    code: 'TOPIC_PACK_STORE_DEFAULT_ONLY',
    httpStatus: 403,
  });
}

export interface UserStoreScope {
  readonly backend: StorageBackend;
  /** True for a non-default topic's blob folder; false for today's directory and backend. */
  readonly otherTopic: boolean;
  /** The folder itself (for `listDirectory`). */
  readonly dir: string;
  /** A name inside the folder. Use this, never `path.join`: a blob name is '/'-joined on every platform. */
  join(...parts: string[]): string;
}

/** The scope of `users/<userId>/<folder>` for the request topic. `defaultBackend` is the store's own backend, asked only for the default topic. `blobKind` is where a
 *  non-default topic keeps it (default `users`): a store whose default container has its own lifecycle rule names that container's kind, so the rule follows it. */
export function userStoreScope(userId: string, folder: string, defaultBackend: () => StorageBackend, blobKind?: TopicBlobKind): UserStoreScope {
  const cfg = config;
  if (cfg !== null) {
    const target = requestTopicTarget(cfg.defaultTopicId, `users/${userId}/${folder}`);
    if (target.route === 'blob') return blobScope(cfg, target, blobKind);
  }
  return defaultScope(userId, folder, defaultBackend);
}

/** The same folder of this user in EVERY topic of the site, for counting a per-user limit that must not grow with the number of topics (t/2172#40). Unconfigured, or
 *  `_local` (which only the default topic has): today's folder alone. Reads nothing; the request topic is not consulted. */
export function userStoreScopesAllTopics(userId: string, folder: string, defaultBackend: () => StorageBackend, blobKind?: TopicBlobKind): UserStoreScope[] {
  const cfg = config;
  if (cfg === null || userId === '_local') return [defaultScope(userId, folder, defaultBackend)];
  const others = cfg.topicIds().filter((id) => id !== cfg.defaultTopicId).map((id) => {
    const target = resolveTopicDataTarget(id, cfg.defaultTopicId, `users/${userId}/${folder}`);
    return blobScope(cfg, target as Extract<TopicTarget, { route: 'blob' }>, blobKind); // `users/...` of a non-default topic is always a blob root
  });
  return [defaultScope(userId, folder, defaultBackend), ...others];
}

/** One file a share store reads and writes: the backend, and the path or blob name on it. */
export interface ShareTarget {
  readonly backend: StorageBackend;
  /** True for a non-default topic's blob; false for today's path and backend. */
  readonly otherTopic: boolean;
  readonly path: string;
}

/** The owner's share registry `users/<userId>/<file>` for the request topic. The default topic keeps today's path, `_local` included (it is `users/_local/<file>`
 *  there, not the data root). Another topic: `users/<topicId>/<userId>/<file>` on its `users` backend. */
export function shareRegistryTarget(userId: string, file: string, defaultBackend: () => StorageBackend): ShareTarget {
  return shareTarget(`users/${userId}`, file, defaultBackend);
}

/** A public share copy `public/<kind>/<name>` for the request topic. Another topic: under its published blob kind, so a link made in one topic is not found in another. */
export function publicShareTarget(dir: `public/${string}`, name: string, defaultBackend: () => StorageBackend): ShareTarget {
  return shareTarget(dir, name, defaultBackend);
}

/** One topic's side of a user's shares: the owner's registry there, and that topic's public copy by file name. */
export interface TopicShares {
  readonly registry: ShareTarget;
  publicCopy(name: string): ShareTarget;
}

/** The owner's shares in EVERY topic of the site, default first, for a per-user cap that must not grow with the number of topics (t/2172#72). A caller that
 *  prunes expired entries before counting uses the same topic's `publicCopy`. Unconfigured, or `_local`: today's alone. The request topic is not consulted. */
export function userSharesAllTopics(userId: string, file: string, publicDir: `public/${string}`, defaultBackend: () => StorageBackend): TopicShares[] {
  const today: TopicShares = {
    registry: defaultShare(`users/${userId}`, file, defaultBackend),
    publicCopy: (name) => defaultShare(publicDir, name, defaultBackend),
  };
  const cfg = config;
  if (cfg === null || userId === '_local') return [today];
  const at = (topicId: string, key: string): ShareTarget => blobShare(cfg, resolveTopicDataTarget(topicId, cfg.defaultTopicId, key) as Extract<TopicTarget, { route: 'blob' }>);
  const others = cfg.topicIds().filter((id) => id !== cfg.defaultTopicId).map((id): TopicShares => ({
    registry: at(id, `users/${userId}/${file}`), // `users/...` and `public/...` of a non-default topic are always blob roots
    publicCopy: (name) => at(id, `${publicDir}/${name}`),
  }));
  return [today, ...others];
}

function shareTarget(dir: string, name: string, defaultBackend: () => StorageBackend): ShareTarget {
  const cfg = config;
  if (cfg !== null) {
    const target = requestTopicTarget(cfg.defaultTopicId, `${dir}/${name}`);
    if (target.route === 'blob') return blobShare(cfg, target);
  }
  return defaultShare(dir, name, defaultBackend);
}

function blobShare(cfg: UserStoreConfig, target: Extract<TopicTarget, { route: 'blob' }>): ShareTarget {
  const [, topicId] = target.name.split('/') as [string, string];
  return { backend: cfg.blobs.get(topicId, target.kind), otherTopic: true, path: target.name };
}

function defaultShare(dir: string, name: string, defaultBackend: () => StorageBackend): ShareTarget {
  return { backend: defaultBackend(), otherTopic: false, path: path.join(resolveDataPath(dir), name) };
}

function blobScope(cfg: UserStoreConfig, target: Extract<TopicTarget, { route: 'blob' }>, blobKind: TopicBlobKind = target.kind): UserStoreScope {
  const [, topicId, ...rest] = target.name.split('/') as [string, string, ...string[]]; // `<kind>/<topicId>/...`, built and checked by topicBlobName
  const dir = topicBlobName(blobKind, topicId, ...rest);
  return { backend: cfg.blobs.get(topicId, blobKind), otherTopic: true, dir, join: (...parts) => path.posix.join(dir, ...parts) };
}

function defaultScope(userId: string, folder: string, defaultBackend: () => StorageBackend): UserStoreScope {
  const dir = resolveDataPath(userId === '_local' ? folder : `users/${userId}/${folder}`);
  return { backend: defaultBackend(), otherTopic: false, dir, join: (...parts) => path.join(dir, ...parts) };
}
