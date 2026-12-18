// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2488 (t/2485): the `nodeTitle` option of chatToPrintHtml for the desktop chat PDF. The renderer sends chat entries that carry node ids (and a label when the
// model gave one); a function cannot cross IPC, so main builds the id -> label lookup from the active taxonomy. Only camp files are read, because only a
// camp reference (acc-, saf-, skp-, ...) becomes a link and needs a title. Lazy and cached for one export; a camp file that cannot be read is skipped with a
// WARN, so a missing title never fails an export.

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export type ReadCampFile = (campKey: string) => unknown;

/** The node-title lookup of `campKeys`, reading each camp file at most once and only when a reference first needs it. */
export function createNodeTitleLookup(campKeys: readonly string[], readCampFile: ReadCampFile): (nodeId: string) => string | undefined {
  let titles: Map<string, string> | null = null;
  const load = (): Map<string, string> => {
    const map = new Map<string, string>();
    for (const key of campKeys) {
      try {
        const nodes = (readCampFile(key) as { nodes?: unknown } | null)?.nodes;
        if (!Array.isArray(nodes)) continue;
        for (const n of nodes as { id?: unknown; label?: unknown }[]) {
          if (typeof n?.id === 'string' && typeof n.label === 'string' && n.label.trim() !== '') map.set(n.id, n.label.trim());
        }
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'chat-node-titles', level: 'warn',
          message: `Chat PDF: the ${key} taxonomy file could not be read; its references keep their ids without a title`,
          error: { name: (err as Error).name ?? 'Error', message: String(err) },
        });
      }
    }
    return map;
  };
  return (nodeId) => {
    titles ??= load();
    return titles.get(nodeId);
  };
}
