// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3054: reading a community debate's published diagnostics (t/3053's routes). "None published" is an answer, not a failure; every other failure throws.

import { getGlobalRecorder } from '@lib/flight-recorder/index';

export type PublishedDiagnostics = { published: true; file: Record<string, unknown> } | { published: false };

/** The files run to 25 MB. */
export const DIAGNOSTICS_TIMEOUT_MS = 120_000;

export async function readPublishedDiagnostics(read: () => Promise<unknown>): Promise<PublishedDiagnostics> {
  try {
    return { published: true, file: await read() as Record<string, unknown> };
  } catch (err) {
    const e = err as { httpStatus?: number; problem?: string } | null;
    const none = e?.httpStatus === 404 && e.problem?.includes('diagnostics_not_published');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'web-bridge', level: 'warn', message: none ? 'No published diagnostics for this debate' : 'Reading published diagnostics failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    if (none) return { published: false };
    throw err;
  }
}

/** The web build's two reads, over its own GET. */
export function publishedDiagnosticsReads(get: (path: string, opts: { timeoutMs: number }) => Promise<unknown>) {
  const read = (path: string) => readPublishedDiagnostics(() => get(path, { timeoutMs: DIAGNOSTICS_TIMEOUT_MS }));
  return {
    community: (id: string) => read(`/api/community/debates/${encodeURIComponent(id)}/diagnostics`),
    pending: (submissionId: string) => read(`/api/admin/submissions/${encodeURIComponent(submissionId)}/diagnostics`),
  };
}
