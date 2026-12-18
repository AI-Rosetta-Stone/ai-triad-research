// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2471 (PI UX t/2470: deleting debate entries can be undone): a debate that had entries deleted carries `restore_point`, a full snapshot of the debate as it was before
 * the first delete (types/session.ts). The snapshot is for the app's own "Restore original"; it must never leave in an export, where it would carry the deleted text.
 * Every export strips it first.
 */

/** The session without its `restore_point`. The same object when it has none (so an export of an ordinary debate is untouched); a shallow copy otherwise, never a mutation. */
export function stripRestorePoint<T extends object>(session: T): Omit<T, 'restore_point'> {
  if (!('restore_point' in session)) return session;
  const { restore_point: _dropped, ...rest } = session as T & { restore_point?: unknown };
  return rest as Omit<T, 'restore_point'>;
}
