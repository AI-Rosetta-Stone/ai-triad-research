// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3720: which ideas' search data is not known to be up to date, kept across a restart so the next save retries them.
// An id is added before it is sent and removed when the update says it worked, so closing mid-update counts as a failure.

import { getGlobalRecorder } from '@lib/flight-recorder/index';

const UNSENT_EMBEDDINGS_KEY = 'aitriad.unsentEmbeddings';

const errorOf = (err: unknown) => ({ name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack });

export function unsentEmbeddings(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(UNSENT_EMBEDDINGS_KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'unsent-embeddings', level: 'warn', message: 'Reading the unsent search data list failed; nothing will be retried', error: errorOf(err) });
    return [];
  }
}

function store(ids: Iterable<string>): void {
  try {
    localStorage.setItem(UNSENT_EMBEDDINGS_KEY, JSON.stringify([...ids]));
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'unsent-embeddings', level: 'warn', message: 'Saving the unsent search data list failed; a restart will not retry it', error: errorOf(err) });
  }
}

export function noteUnsent(ids: readonly string[]): void {
  store(new Set([...unsentEmbeddings(), ...ids]));
}

export function noteSent(ids: readonly string[]): void {
  const done = new Set(ids);
  store(unsentEmbeddings().filter(id => !done.has(id)));
}

/** Send through `send`, remembering each idea until the answer says its search data was updated. */
export async function sendRemembering<R extends { staleNodeIds?: readonly string[] } | undefined>(
  ids: readonly string[], send: () => Promise<R>,
): Promise<R> {
  noteUnsent(ids);
  try {
    const result = await send();
    const stale = new Set(result?.staleNodeIds ?? []);
    noteSent(ids.filter(id => !stale.has(id)));
    return result;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'unsent-embeddings', level: 'warn', message: 'Search data update failed; kept to retry', error: errorOf(err) });
    noteUnsent(ids); // a later batch for the same idea may have removed it meanwhile
    throw err;
  }
}
