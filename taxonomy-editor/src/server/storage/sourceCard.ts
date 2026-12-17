// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2401 (t/2400): the public card of ONE source document, for GET /api/source-card/:docId. Exported from fileIO.ts (one re-export line: fileIO is at its line limit);
 * the reads go through fileIO's own backend, sources directory and `duplicate_of` rule, so this adds no second way to reach a source.
 */

import path from 'path';
import { log } from '../logger.js';
import { assertSafeId, getBackend, getSourcesDir, resolveDuplicateOf } from './fileIO.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';

/** The fields a Sources panel row shows, and nothing else: no path, snapshot text, tags or provenance. */
export interface SourceCardPublic {
  /** The CANONICAL id (the requested id when it is not a `duplicate_of` copy). */
  id: string;
  title: string;
  authors: string[];
  date_published: string;
  url: string | null;
  source_type: string;
  one_liner: string | null;
}

/** The card fields of a parsed metadata.json, with the same defaults as the node-source index's card (nodeSourceIndex.ts buildCardMetaFromRawJson); every field is read defensively. */
export function sourceCardOf(id: string, meta: Record<string, unknown>): SourceCardPublic {
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  return {
    id,
    title: str(meta.title) || id,
    authors: Array.isArray(meta.authors) ? meta.authors.filter((a): a is string => typeof a === 'string') : [],
    date_published: str(meta.date_published) || str(meta.source_time),
    url: str(meta.url) || null,
    source_type: str(meta.source_type) || 'unknown',
    one_liner: str(meta.one_liner) || null,
  };
}

/**
 * `assertSafeId` first (a path-shaped id throws), then one `duplicate_of` hop, then `<sourcesDir>/<canonical>/metadata.json`, main-pinned. Null when sources are unavailable or
 * the file is absent or unusable (an unparseable file WARNs with a code only, never its text).
 */
/** No real document id is longer than this; a longer name can exceed a file name's limit (Linux: ENAMETOOLONG, which the backend reports as an escape), so it is simply absent. */
export const MAX_SOURCE_ID_LENGTH = 200;

export async function loadSourceCard(docId: string): Promise<SourceCardPublic | null> {
  assertSafeId(docId, 'document id');
  if (docId.length > MAX_SOURCE_ID_LENGTH) return null;
  const sourcesDir = getSourcesDir();
  if (!sourcesDir) return null;
  const id = (await resolveDuplicateOf(docId)) ?? docId;
  const raw = await getBackend().readFile(path.join(sourcesDir, id, 'metadata.json'), { ref: BASE_BRANCH_REF });
  if (raw === null) return null;
  let meta: unknown;
  try { meta = JSON.parse(raw); } catch { /* the WARN below names no content */
    log.server.warn({ component: 'source-card', code: 'SOURCE_CARD_METADATA_UNPARSEABLE' }, 'Source card: metadata.json could not be parsed');
    return null;
  }
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
    log.server.warn({ component: 'source-card', code: 'SOURCE_CARD_METADATA_NOT_AN_OBJECT' }, 'Source card: metadata.json is not an object');
    return null;
  }
  return sourceCardOf(id, meta as Record<string, unknown>);
}
