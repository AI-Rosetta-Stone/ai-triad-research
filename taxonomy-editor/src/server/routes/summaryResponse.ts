// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3967: a summary file keeps the sentences a check removed in `fidelity.removed`, for a person to review (t/3960).
 *  The website's response leaves them out; the rest of the block and the `shortened` marks stay. */
export function withoutRemovedSentences(summary: unknown): unknown {
  const fidelity = (summary as { fidelity?: unknown } | null)?.fidelity;
  if (!fidelity || typeof fidelity !== 'object' || !('removed' in fidelity)) return summary;
  const { removed: _removed, ...rest } = fidelity as Record<string, unknown>;
  return { ...(summary as Record<string, unknown>), fidelity: rest };
}
