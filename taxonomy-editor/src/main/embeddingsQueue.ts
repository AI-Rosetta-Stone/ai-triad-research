// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3709: one thing at a time touches embeddings.json from the main process (an update, or a data update), and
// updates that arrive while one runs are merged into the next. No Electron import.

let tail: Promise<unknown> = Promise.resolve();
let pending = 0;

/** Runs `run` after everything queued before it, whether or not that succeeded. */
export function withEmbeddingsTurn<T>(run: () => Promise<T>): Promise<T> {
  pending++;
  const result = tail.then(run).finally(() => { pending--; });
  // The caller gets the failure from `result`; this copy only keeps the queue going.
  tail = result.catch(() => undefined);
  return result;
}

export const embeddingsBusy = (): boolean => pending > 0;

/** Resolves when nothing is running or waiting. */
export async function embeddingsIdle(): Promise<void> {
  while (pending > 0) await tail;
}

/**
 * Wraps an update that returns the stale ids of the nodes it was given. Calls made while one is running share the
 * next run (a node given twice goes once, with its latest text), and each caller gets the stale ids of its own nodes.
 */
export function mergedUpdate<N extends { id: string }>(update: (nodes: N[]) => Promise<Set<string>>) {
  let waiting: { nodes: Map<string, N>; done: Promise<Set<string>> } | null = null;
  return async (nodes: N[]): Promise<{ staleNodeIds: string[] }> => {
    if (nodes.length === 0) return { staleNodeIds: [] };
    if (!waiting) {
      const batch = new Map<string, N>();
      const done = withEmbeddingsTurn(() => { waiting = null; return update([...batch.values()]); });
      waiting = { nodes: batch, done };
    }
    const mine = waiting;
    for (const node of nodes) mine.nodes.set(node.id, node);
    const stale = await mine.done;
    return { staleNodeIds: nodes.filter((n) => stale.has(n.id)).map((n) => n.id) };
  };
}
