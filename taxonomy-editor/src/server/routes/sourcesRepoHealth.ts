// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2038 (D-146 C): the /health block for the private sources repo the hosted evidence reader reads canonical.txt from.
// Counts and flags only, public like githubRateLimitRemaining (an unauthenticated monitor can watch it): never a repo name,
// token, document id or path. `configured:false` means SOURCES_* is unset and canonical.txt comes from the legacy data path.
// `cacheHits` counts memory hits AND remembered 404s, so it is not a text hit rate.

import { getSourcesReader } from '../storage/hostedEvidenceReader.js';
import type { SourcesReaderStats } from '../storage/sourcesRepoReader.js';

export type SourcesRepoHealth = SourcesReaderStats | { configured: false };

export function sourcesRepoHealth(): SourcesRepoHealth {
  const reader = getSourcesReader();
  return reader ? reader.stats() : { configured: false };
}
