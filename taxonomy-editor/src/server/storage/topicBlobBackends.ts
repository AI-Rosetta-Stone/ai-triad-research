// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2172 PR3 (ADR-0004 section 4; Community's t/2176): the accessor of the PER-TOPIC BLOB STORES. `get(topicId, kind)` is a `StorageBackend` for ONE topic and ONE blob kind
 * (`topicBlobKinds.ts`): a `TopicContainedBackend` over the container that kind's CLASS names (`topics` for a private kind, `topics-published` for the one published kind, per
 * environment), so a name outside `<kind>/<topicId>/` is refused before storage sees it, a `ref` is dropped, and a listing is filtered. The caller builds every name with
 * `resolveTopicPath(kind, topicId, 'debates/x.json')` and passes the FULL blob name.
 *
 * Where the bytes live: with blob storage configured (`AZURE_STORAGE_ACCOUNT_URL`) in the class's container, one `AzureBlobBackend` per class; without it (local, tests, a topic
 * with no blob account) on disk under `<topic stateRoot>/topic-blobs/`, never inside the pack's data root (a pack holds no private data) and never the process-wide data root.
 * The two never mix for one process: the choice is made once from the environment.
 *
 * Refused, never defaulted: an id that is not in the site's list (`unknown_topic`), a kind that is not in the fixed list, and THE DEFAULT TOPIC (it keeps its own paths and backends,
 * byte for byte; a caller that reaches here with the default topic has a bug, not a fallback). A backend is built on the first `get` and kept per (topic, kind).
 */

import path from 'path';
import { ActionableError } from '../../../../lib/debate/errors.js';
import type { TopicRegistry } from '../topicRegistry.js';
import { AzureBlobBackend } from './azureBlobBackend.js';
import { FilesystemBackend } from './filesystemBackend.js';
import { TopicContainedBackend } from './topicContainedBackend.js';
import { assertTopicBlobKind } from './topicPaths.js';
import { TOPIC_BLOB_KIND_CLASS, TOPIC_CONTAINERS, type TopicBlobClass, type TopicBlobKind, type TopicEnvironment } from './topicBlobKinds.js';
import type { StorageBackend } from './storageBackend.js';

export const TOPIC_BLOB_DEFAULT_REFUSED = 'topic_blob_default_topic';

export interface TopicBlobBackendsOptions {
  topics: Pick<TopicRegistry, 'forTopic' | 'defaultId'>;
  env: TopicEnvironment;
  /** `AZURE_STORAGE_ACCOUNT_URL`; absent means every topic's blobs live on disk. */
  accountUrl?: string | undefined;
  /** Test seams. */
  makeAzure?: (container: string, accountUrl: string) => StorageBackend;
  makeFilesystem?: (root: string) => StorageBackend;
}

export interface TopicBlobBackends {
  /** The backend of one topic's one blob kind. Throws for an unknown topic, an unknown kind, or the default topic. */
  get(topicId: string, kind: TopicBlobKind): StorageBackend;
}

function defaultTopicRefused(topicId: string): ActionableError {
  return new ActionableError({
    goal: `Open the blob store of topic '${topicId}'`, problem: 'the default topic keeps its own paths and backends; it has no per-topic blob store',
    location: 'storage/topicBlobBackends.ts', nextSteps: ['Branch on the default topic before asking for a topic blob backend (as routes/aligned.ts does with isDefault).'], code: TOPIC_BLOB_DEFAULT_REFUSED,
  });
}

export function createTopicBlobBackends(opts: TopicBlobBackendsOptions): TopicBlobBackends {
  const makeAzure = opts.makeAzure ?? ((container: string, accountUrl: string): StorageBackend => new AzureBlobBackend({ accountUrl, userContentContainer: container, communityContainer: container }));
  const makeFs = opts.makeFilesystem ?? ((root: string): StorageBackend => new FilesystemBackend({ root }));
  const azureByClass = new Map<TopicBlobClass, StorageBackend>();
  const built = new Map<string, TopicContainedBackend>();

  function inner(klass: TopicBlobClass, stateRoot: string): StorageBackend {
    if (!opts.accountUrl) return makeFs(path.join(stateRoot, 'topic-blobs'));
    let b = azureByClass.get(klass);
    if (!b) { b = makeAzure(TOPIC_CONTAINERS[opts.env][klass], opts.accountUrl); azureByClass.set(klass, b); }
    return b;
  }

  return {
    get(topicId: string, kind: TopicBlobKind): StorageBackend {
      const checkedKind = assertTopicBlobKind(kind);
      const topic = opts.topics.forTopic(topicId); // throws unknown_topic for an id not in the list
      if (topic.id === opts.topics.defaultId) throw defaultTopicRefused(topic.id);
      const key = `${checkedKind}\u0000${topic.id}`;
      let b = built.get(key);
      if (!b) {
        b = new TopicContainedBackend(inner(TOPIC_BLOB_KIND_CLASS[checkedKind], topic.stateRoot), checkedKind, topic.id);
        built.set(key, b);
      }
      return b;
    },
  };
}
