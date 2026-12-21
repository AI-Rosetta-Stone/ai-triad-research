// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2700: which backend a topic's MANIFEST is read through. The default topic keeps the process-wide backend, byte for byte as before; any other topic reads through ITS OWN
// backend (a topic with no repo: the filesystem at its dataRoot; a repo topic: its repo), the same one its validator and readers use. server.ts hands this to the topic resolver.

import type { StorageBackend } from './storage/storageBackend.js';

export interface TopicManifestBackends {
  defaultTopicId: string;
  /** The process-wide backend (fileIO's). */
  processBackend: () => Pick<StorageBackend, 'readFile'>;
  /** A topic's own backend (the registry's `get`). */
  topicBackend: (id: string) => Promise<{ backend: Pick<StorageBackend, 'readFile'> }>;
}

export function createTopicManifestReadFile(b: TopicManifestBackends): (fullPath: string, opts: { ref?: string }, topicId: string) => Promise<string | null> {
  return async (fullPath, opts, topicId) => {
    const backend = topicId === b.defaultTopicId ? b.processBackend() : (await b.topicBackend(topicId)).backend;
    return backend.readFile(fullPath, opts);
  };
}
