// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2038 (D-146 C): boot wiring of the private sources repo reader (hosted mode only). With SOURCES_APP_ID,
// SOURCES_APP_INSTALLATION_ID and a private-key source set (the repo defaults to AI-Rosetta-Stone/ai-triad-sources; SOURCES_REPO overrides it
// and a malformed override means 'not configured'), the hosted evidence reader serves canonical.txt from
// the sources repo (legacy data path only on a real 404); with any of them missing nothing changes and one WARN says so
// (configureSourcesReader(null)). A reader that cannot be built is logged and the server still boots on the legacy path: the
// reader is an added source, and the evidence route's own fail-closed rules cover an outage once it IS configured.

import { getSourcesRepoSlug, getSourcesTokenMinter } from './security/githubAppAuth.js';
import { configureSourcesReader } from './storage/hostedEvidenceReader.js';
import { createSourcesRepoReader, type SourcesRepoReader, type SourcesTokenMinter } from './storage/sourcesRepoReader.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { log } from './logger.js';

export interface SourcesBootDeps {
  getMinter?: () => SourcesTokenMinter | null;
  /** The repo slug, or null when it is not configured (a malformed SOURCES_REPO). Defaults to getSourcesRepoSlug(). */
  getRepo?: () => string | null;
  create?: typeof createSourcesRepoReader;
  configure?: (reader: SourcesRepoReader | null) => void;
}

/** Configures the sources reader from the environment; returns it, or null when it is not configured. */
export function bootSourcesReader(deps: SourcesBootDeps = {}): SourcesRepoReader | null {
  const getMinter = deps.getMinter ?? getSourcesTokenMinter;
  const configure = deps.configure ?? configureSourcesReader;
  const create = deps.create ?? createSourcesRepoReader;
  const repo = (deps.getRepo ?? getSourcesRepoSlug)();
  const minter = getMinter();
  if (!minter || !repo) { configure(null); return null; }
  try {
    const reader = create({ minter, repo });
    configure(reader);
    log.server.info({ component: 'sources-boot' }, 'sources repo reader configured: canonical.txt is read from the sources repo, legacy data path only on a 404 (t/2038)');
    return reader;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'sources-boot', level: 'error',
      message: 'The sources repo reader could not be built; canonical.txt stays on the legacy data path',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    log.server.error({ component: 'sources-boot', err: (err as Error).name }, 'The sources repo reader could not be built; canonical.txt stays on the legacy data path (t/2038)');
    configure(null);
    return null;
  }
}
