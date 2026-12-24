// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2403 (t/2400): the desktop mirror of GET /api/source-card/:docId. One source's public metadata for a row of the debate Sources panel, read from
// `<sourcesDir>/<canonical id>/metadata.json` after following a `duplicate_of` mark ONE hop (duplicateOfHop.ts). Same fields, same defaults as the
// card helper in fileIO.ts (loadSourceMetaAndIdentity), and `{ available: false }` for an unknown, unsafe or unreadable id: never a throw, no path, no text.

import { folderFiles } from './packDataFiles.js';
import path from 'path';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { followDuplicateOf } from './duplicateOfHop.js';

export type SourceCardAnswer =
  | { available: true; id: string; title: string; authors: string[]; date_published: string | null; url: string | null; source_type: string | null; one_liner: string | null }
  | { available: false };

const UNAVAILABLE: SourceCardAnswer = { available: false };

/** A doc id is one folder name: no separators (slash or backslash, on every platform: the character class below is the one guard, not path.basename, which on POSIX does not split on a backslash), no dot names, no drive or control characters. Anything else is unknown, never a path. */
function isSafeDocId(docId: unknown): docId is string {
  return typeof docId === 'string' && docId !== '' && docId !== '.' && docId !== '..' && !/[\\\/:\u0000-\u001f]/.test(docId);
}

/** The card of `docId` under `sourcesDir` (null = no sources folder), or `{ available: false }`. Never throws. */
export function readSourceCard(sourcesDir: string | null, docId: unknown): SourceCardAnswer {
  if (!sourcesDir || !isSafeDocId(docId)) return UNAVAILABLE;
  const { id } = followDuplicateOf(sourcesDir, docId);
  if (!isSafeDocId(id)) return UNAVAILABLE;
  const metaPath = path.join(sourcesDir, id, 'metadata.json');
  try {
    const files = folderFiles(sourcesDir);
    if (!files.exists(metaPath)) return UNAVAILABLE;
    const raw = JSON.parse(files.read(metaPath).toString('utf-8')) as Record<string, unknown>;
    const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
    return {
      available: true,
      id,
      title: str(raw.title) ?? id,
      authors: Array.isArray(raw.authors) ? raw.authors.filter((a): a is string => typeof a === 'string') : [],
      date_published: str(raw.date_published) ?? str(raw.source_time) ?? '',
      url: str(raw.url),
      source_type: str(raw.source_type) ?? 'unknown',
      one_liner: str(raw.one_liner),
    };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'source-card', level: 'warn',
      message: `get-source-card: the metadata of ${id} is unreadable; answering available:false`,
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    return UNAVAILABLE;
  }
}
