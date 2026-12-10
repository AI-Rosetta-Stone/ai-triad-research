// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The persistent relation cache for this trial (TL t/1272#8): JSON lines under <data root>/cache/claim-mapping/<prompt hash>/, derived
 * and rebuildable, git-ignored, never published. Every result is appended as it is made, so a stop or a crash keeps paid
 * results. The key already holds the model and the prompt hash (cache.ts); the folder is named by the prompt hash only to
 * keep one prompt's results apart from another's.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { CachedRelation, RelationCache } from './cache.js';
import { RELATIONS } from './relation.js';

export const RELATION_CACHE_FILE = 'relations.jsonl';

interface Line { key: string; relation: string; why: string }

export interface FileRelationCache extends RelationCache {
  readonly file: string;
  size(): number;
  /** Lines that could not be read when the file was loaded (kept in the file, ignored). */
  readonly skipped: number;
}

export function relationCacheDir(dataRoot: string, promptHash: string): string {
  return path.join(dataRoot, 'cache', 'claim-mapping', promptHash);
}

/** Open (and create) the cache folder, read the lines already there; a bad line is skipped and counted, never fatal. */
export function createFileRelationCache(dir: string, warn: (line: string) => void = line => console.warn(line)): FileRelationCache {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, RELATION_CACHE_FILE);
  const map = new Map<string, CachedRelation>();
  let skipped = 0;
  if (fs.existsSync(file)) {
    for (const text of fs.readFileSync(file, 'utf8').split('\n')) {
      if (text.trim() === '') continue;
      let l: Line | undefined;
      try { l = JSON.parse(text) as Line; } catch { l = undefined; }
      if (!l || typeof l.key !== 'string' || !(RELATIONS as readonly string[]).includes(l.relation)) { skipped++; continue; }
      map.set(l.key, { relation: l.relation as CachedRelation['relation'], why: typeof l.why === 'string' ? l.why : '' });
    }
    if (skipped > 0) warn(`WARN claim-mapping cache ${file}: ${skipped} unreadable line(s) skipped`);
  }
  return {
    file,
    skipped,
    size: () => map.size,
    get: key => map.get(key),
    set: (key, value) => {
      fs.appendFileSync(file, `${JSON.stringify({ key, relation: value.relation, why: value.why })}\n`);
      map.set(key, value);
    },
  };
}
