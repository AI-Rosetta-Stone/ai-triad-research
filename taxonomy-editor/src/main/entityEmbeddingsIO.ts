// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Reader for entity_embeddings.json (vectors + `_src_hashes`) in the active taxonomy dir, for the
// debate glossary's similar-entity search (t/1530). Returns null when the file is absent or
// unreadable; the caller falls back to alias-only matching and WARNs. Never throws.

import path from 'path';

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { dataFiles, getActiveTaxonomyDirPath } from './fileIO.js';
import type { EntityEmbeddingsFile } from './glossarySimilarEntities.js';

export function readEntityEmbeddings(): EntityEmbeddingsFile | null {
  const filePath = path.join(getActiveTaxonomyDirPath(), 'entity_embeddings.json');
  if (!dataFiles.exists(filePath)) return null;
  try {
    return JSON.parse(dataFiles.read(filePath).toString('utf-8').replace(/^﻿/, '')) as EntityEmbeddingsFile;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'entityEmbeddingsIO', level: 'warn',
      message: 'entity_embeddings.json could not be parsed; similar-entity search is alias-only',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}
