// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

// --- Taxonomy data loading (extracted from loadTaxonomyData for complexity) ---
export async function loadTaxNodesData(
  signal: { cancelled: boolean },
): Promise<{ nodeMap: Map<string, Record<string, unknown>>; labels: Map<string, string> } | null> {
  try {
    const files = await Promise.all([
      api.loadTaxonomyFile('accelerationist').catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'diagnostics-window', level: 'warn', message: 'Failed to load accelerationist taxonomy', error: { name: (err as Error).name ?? 'Error', message: String(err) } }); return null; }),
      api.loadTaxonomyFile('safetyist').catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'diagnostics-window', level: 'warn', message: 'Failed to load safetyist taxonomy', error: { name: (err as Error).name ?? 'Error', message: String(err) } }); return null; }),
      api.loadTaxonomyFile('skeptic').catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'diagnostics-window', level: 'warn', message: 'Failed to load skeptic taxonomy', error: { name: (err as Error).name ?? 'Error', message: String(err) } }); return null; }),
      api.loadTaxonomyFile('situations').catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'diagnostics-window', level: 'warn', message: 'Failed to load situations taxonomy', error: { name: (err as Error).name ?? 'Error', message: String(err) } }); return null; }),
    ]);
    if (signal.cancelled) return null;
    const m = new Map<string, Record<string, unknown>>();
    for (const f of files) {
      const nodes = (f as { nodes?: Record<string, unknown>[] } | null)?.nodes;
      if (!Array.isArray(nodes)) continue;
      for (const n of nodes) {
        const id = (n as { id?: string }).id;
        if (typeof id === 'string') m.set(id, n);
      }
    }
    const labels = new Map<string, string>();
    for (const [id, n] of m) {
      const label = (n as { label?: string }).label;
      if (typeof label === 'string') labels.set(id, label);
    }
    return { nodeMap: m, labels };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'diagnostics-window', level: 'warn',
      message: 'Failed to load taxonomy files for node lookup',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}
