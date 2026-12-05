// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1277: a repo tree seeded from the cache manifest (the tree fetch failed on a cache hit) is partial and
 * every listing from it is degraded. The poll loop only reloads the tree when the head commit MOVES, so a
 * replica whose manifest already names the head would keep the seeded tree until the next restart.
 * This builds the retry the poll tick runs: while the tree is manifest-seeded (`isPartial` is false for a
 * tree GitHub itself cut, which a reload cannot complete), try the full load of the same commit again, one
 * attempt at a time. Success replaces the tree and clears the flag (fetchRepoTree).
 */

import { log } from '../logger.js';

export interface PartialTreeRetryDeps {
  isPartial: () => boolean;
  commitSha: () => string | undefined;
  load: (commitSha: string) => Promise<boolean>;
  onRecovered: (commitSha: string) => void;
}

export function createPartialTreeRetry(deps: PartialTreeRetryDeps): () => Promise<void> {
  let inFlight = false;
  return async () => {
    const sha = deps.commitSha();
    if (inFlight || !sha || !deps.isPartial()) return;
    inFlight = true;
    try {
      if (await deps.load(sha)) deps.onRecovered(sha);
    } catch (err) {
      // A throw must never skip the ordinary poll that follows this retry in the tick.
      log.storage.warn({ err: String(err) }, 'poll: retry of the repo tree load threw; the ordinary poll continues (t/1277)');
    } finally {
      inFlight = false;
    }
  };
}
