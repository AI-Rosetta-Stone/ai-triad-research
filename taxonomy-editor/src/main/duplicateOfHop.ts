// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1119 (t/1059 reader 1b): follow a source id's `duplicate_of` mark ONE hop for the desktop
// readers (loadSummary / loadSnapshot / resolveSourceDocument in fileIO.ts). Pure fs, no electron.

import { folderFiles } from './packDataFiles.js';
import path from 'path';
import { resolveRefsThroughDuplicateOf } from '../../../lib/sourceIndex/types.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

/** Validation is the shared resolver's (self / missing target / chain are left as-is). Reads only the
 *  metadata of the cited id and its target. Returns the id to read from and, if it moved, the cited id. */
export function followDuplicateOf(sourcesDir: string, docId: string): { id: string; citedAs?: string } {
  const lookup = (id: string): { duplicate_of?: string | null } | undefined => {
    if (!id || id !== path.basename(id) || id === '.' || id === '..') return undefined; // never leave sourcesDir
    const metaPath = path.join(sourcesDir, id, 'metadata.json');
    try {
      const files = folderFiles(sourcesDir);
      if (!files.exists(metaPath)) return undefined;
      const mark = JSON.parse(files.read(metaPath).toString('utf-8')).duplicate_of;
      return { duplicate_of: typeof mark === 'string' ? mark : null };
    } catch (err) { // unreadable metadata: the doc exists, no mark
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'file-io', level: 'warn',
        message: `followDuplicateOf: metadata unreadable for ${id}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { duplicate_of: null };
    }
  };
  const [resolved] = resolveRefsThroughDuplicateOf([docId], lookup);
  return resolved === docId ? { id: docId } : { id: resolved, citedAs: docId };
}
