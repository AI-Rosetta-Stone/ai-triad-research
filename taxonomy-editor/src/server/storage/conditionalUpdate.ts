// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2540 (K3b part 2, t/2319): a read-modify-write of ONE file that cannot lose another writer's change. The backends already support what it needs: `readFileWithVersion` returns the
 * content's version, and `writeFile(path, text, { baseSha })` writes only against that version (AzureBlobBackend: atomically, one `download()` supplies both the hash and the `If-Match`
 * ETag, t/4191; FilesystemBackend: serialized per path in this process, check-then-write across processes) and refuses with a `WRITE_CONFLICT` otherwise. This helper is the loop around
 * them: read with the version, let the caller compute the next text from the CURRENT text, write against that version, and on a `WRITE_CONFLICT` read again and recompute. Nothing is
 * retried on any other error. A backend with no `readFileWithVersion` is refused (an unconditional write is exactly what this exists to avoid).
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import type { StorageBackend } from './storageBackend.js';

export const CONDITIONAL_UPDATE_UNSUPPORTED = 'CONDITIONAL_UPDATE_UNSUPPORTED';
export const CONDITIONAL_UPDATE_EXHAUSTED = 'CONDITIONAL_UPDATE_EXHAUSTED';
const DEFAULT_ATTEMPTS = 5;

export interface ConditionalUpdateResult { readonly written: boolean; readonly attempts: number }

function isWriteConflict(err: unknown): boolean { return (err as { code?: string } | null)?.code === 'WRITE_CONFLICT'; }

/**
 * `mutate` gets the current text (null when the file does not exist) and returns the next text, or null to leave the file as it is (nothing is written). It may run several times
 * (once per attempt), so it must be a pure function of its argument. Resolves `{ written, attempts }`; throws `CONDITIONAL_UPDATE_EXHAUSTED` when every attempt lost a race.
 */
export async function updateFileConditionally(
  backend: StorageBackend, filePath: string, mutate: (current: string | null) => string | null, opts: { maxAttempts?: number } = {},
): Promise<ConditionalUpdateResult> {
  if (!backend.readFileWithVersion) {
    throw new ActionableError({
      goal: 'Update a file conditionally', problem: `the ${backend.backendName} backend has no readFileWithVersion, so a conditional write is not possible`, location: 'server/storage/conditionalUpdate.ts',
      nextSteps: ['Use a backend that versions its reads (filesystem, azure-blob, github-api), or do not use a read-modify-write here.'], code: CONDITIONAL_UPDATE_UNSUPPORTED,
    });
  }
  const maxAttempts = opts.maxAttempts ?? DEFAULT_ATTEMPTS;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const read = await backend.readFileWithVersion(filePath, { ref: undefined });
    const next = mutate(read?.content ?? null);
    if (next === null) return { written: false, attempts: attempt };
    try {
      await backend.writeFile(filePath, next, { baseSha: read?.version ?? '' }); // '' = the file must not exist yet
      return { written: true, attempts: attempt };
    } catch (err) { /* telemetry — silent by design: a lost race is the expected, retried case; every other error is rethrown to the caller, who records it */
      if (!isWriteConflict(err)) throw err;
    }
  }
  throw new ActionableError({
    goal: 'Update a file conditionally', problem: `${maxAttempts} attempts each lost a race to another writer`, location: 'server/storage/conditionalUpdate.ts',
    nextSteps: ['Retry the operation; if it keeps happening, find the writer that is hot on this file.'], code: CONDITIONAL_UPDATE_EXHAUSTED,
  });
}
