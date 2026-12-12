// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S2: broadcastTaxonomyUpdate moved here from server.ts, unchanged except that its two collaborators (the topic resolver and the WebSocket
// broadcast) are passed in, so it can be tested; server.ts binds them. The body is the Phase 5F (t/652) code verbatim, plus one resolution of the
// topic context per broadcast, which povKeyForPath now needs.

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { diffNodes } from './storage/editMeta.js';
import type { GitHubAPIBackend } from './storage/githubAPIBackend.js';
import { povKeyForPath } from './taxonomyPovKey.js';
import type { TopicContextResolver } from './topicContextResolver.js';

export interface BroadcastDeps {
  topic: TopicContextResolver;
  broadcastEvent: (type: string, data: unknown) => void;
}

/**
 * Best-effort Phase 5F broadcast (t/652): after a session save commits, tell other
 * web clients which POV files changed and a changed-node count. Affected POVs come
 * from the committed paths; the count diffs each written POV file against its cached
 * base. Never throws and never fires when no POV file changed — a broadcast failure
 * must not affect the save (web/container mode only; filesystem commits return early).
 */
export async function broadcastTaxonomyUpdate(
  backend: Pick<GitHubAPIBackend, 'readBaseFromCache'>,
  pending: { writes: { path: string; content: string }[]; deletes: string[] } | null,
  user: string,
  deps: BroadcastDeps,
): Promise<void> {
  try {
    if (!pending) return;
    const povs = new Set<string>();
    let nodeCount = 0;
    const topic = await deps.topic.current(); // once per broadcast (t/1969 S2)

    for (const w of pending.writes) {
      const key = povKeyForPath(w.path, topic);
      if (!key) continue;
      povs.add(key);
      try {
        const newNodes = (JSON.parse(w.content) as { nodes?: unknown[] }).nodes ?? [];
        const baseRaw = await backend.readBaseFromCache(w.path);
        const oldNodes = baseRaw ? ((JSON.parse(baseRaw.replace(/^﻿/, '')) as { nodes?: unknown[] }).nodes ?? []) : [];
        const diff = diffNodes(
          oldNodes as Parameters<typeof diffNodes>[0],
          newNodes as Parameters<typeof diffNodes>[1],
        );
        nodeCount += diff.added.length + diff.modified.length + diff.deleted.length;
      } catch { /* telemetry — silent by design: node count is best-effort */ }
    }
    for (const p of pending.deletes) {
      const key = povKeyForPath(p, topic);
      if (key) povs.add(key);
    }

    if (povs.size === 0) return; // not a taxonomy change — nothing to announce
    deps.broadcastEvent('taxonomy-updated', { user, nodeCount, povs: [...povs] });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'server',
      level: 'warn',
      message: 'taxonomy-updated broadcast failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}
