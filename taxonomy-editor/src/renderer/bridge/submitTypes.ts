// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3055: the parts of POST /api/community/submit that the diagnostics acknowledgement adds.

/** Sent beside type/data/note. Only `true` publishes diagnostics. */
export interface SubmitOptions { publishDiagnosticsAck?: true }

export interface SubmitResult {
  submissionId: string;
  diagnostics_status?: 'published' | 'not_published' | 'over_cap';
}

export const DIAGNOSTICS_TOO_LARGE = 'Submitted without diagnostics: they were too large.';
