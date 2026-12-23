// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3054: the published diagnostics file (t/3052) mirrors the session's keys; these are the only keys it may set. */

import type { DebateSession } from '../../../types/debate';

const FILE_KEYS = ['diagnostics', 'convergence_signals', 'turn_validations', 'commitments', 'crux_tracker', 'extraction_summary', 'stage_models'] as const;

export type PublishedDiagnosticsFile = Record<string, unknown>;

/** The debate with the published file's keys on it. A key the file doesn't name can't reach the debate. */
export function mergePublishedDiagnostics(debate: DebateSession, file: PublishedDiagnosticsFile): DebateSession {
  const merged: Record<string, unknown> = { ...debate };
  for (const key of FILE_KEYS) if (file[key] !== undefined) merged[key] = file[key];
  const rounds = (file.config as { rounds?: unknown } | undefined)?.rounds;
  if (typeof rounds === 'number') merged.config = { ...(merged.config as object | undefined), rounds };
  return merged as unknown as DebateSession;
}

/** A pending submission still carries the publisher's raw, unscrubbed diagnostics. The reviewer must see only what would be
 *  published, so every key the file can set is removed before the preview is merged (t/3065). */
export function stripRawDiagnostics(debate: DebateSession): DebateSession {
  const stripped: Record<string, unknown> = { ...debate };
  for (const key of FILE_KEYS) delete stripped[key];
  return stripped as unknown as DebateSession;
}
