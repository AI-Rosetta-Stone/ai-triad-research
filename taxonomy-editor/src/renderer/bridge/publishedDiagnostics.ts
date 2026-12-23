// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3054: reading a community debate's published diagnostics (t/3053's routes). "None published" is an answer, not a failure; every other failure throws.

export type PublishedDiagnostics = { published: true; file: Record<string, unknown> } | { published: false };

/** The files run to 25 MB. */
export const DIAGNOSTICS_TIMEOUT_MS = 120_000;

export async function readPublishedDiagnostics(read: () => Promise<unknown>): Promise<PublishedDiagnostics> {
  try {
    return { published: true, file: await read() as Record<string, unknown> };
  } catch (err) {
    const e = err as { httpStatus?: number; problem?: string } | null;
    if (e?.httpStatus === 404 && e.problem?.includes('diagnostics_not_published')) return { published: false };
    throw err;
  }
}
