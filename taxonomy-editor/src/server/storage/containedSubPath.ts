// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2553 (t/2158 residuals a, b, d; Security's finding, TL p/102#816): the ONE containment check for a path built from a root and a sub path, for `resolveDataPath` and
 * `resolveStatePath` to call (the wiring in `config.ts` is TaxonomyServer's). Pure: no fs, no environment, no logging.
 *
 * `containedSubPath(root, subPath)` returns the absolute path of `subPath` under `root`, or throws `PATH_NOT_CONTAINED`:
 *  - an empty sub path, a lone `.`, and any path that resolves to the root itself or outside it (`..`, `a/../../b`) are refused;
 *  - a NUL byte is refused;
 *  - a Windows drive path (`C:\x`, `C:x`) or UNC path (`\\srv\share`) is refused on every platform (on POSIX it is a legal file NAME, but never a path a caller means);
 *  - an ABSOLUTE path is accepted only when it already lies inside `root` (today's callers pass paths they built from the root); an absolute path outside it is refused, where the hosted
 *    backends used to map it INTO the repo or container with the leading slash stripped (residual b).
 * The comparison is case-insensitive on win32 and darwin (the filesystems are), exact elsewhere.
 *
 * LIMITS (Security, t/2158): the check is LEXICAL, not `realpath`. A symlink inside the root that points out of it is not caught. Trailing-dot and 8.3 short names on the desktop
 * (`PROGRA~1`, `x.`) are out of scope: the desktop app is single-user and reads local data. A caller that asks for the ROOT itself gets a refusal here; `config.ts` allows it before
 * calling this (it lists and validates the root).
 *
 * `findCaseTwin(id, existing)` is residual (d): the existing id that differs from `id` only by case, or undefined. On a case-insensitive filesystem two such ids are ONE file.
 */

import path from 'node:path';
import { ActionableError } from '../../../../lib/debate/errors.js';

export const PATH_NOT_CONTAINED = 'PATH_NOT_CONTAINED';

function refuse(problem: string): never {
  throw new ActionableError({
    goal: 'Resolve a path under its root', problem, location: 'server/storage/containedSubPath.ts',
    nextSteps: ['Build the path from a validated id (assertSafeId) and a relative sub path inside the root.'], code: PATH_NOT_CONTAINED, httpStatus: 400,
  });
}

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';
const norm = (p: string): string => (CASE_INSENSITIVE ? p.toLowerCase() : p);

/** True when `child` is strictly inside `root` (never the root itself). Both are absolute, resolved paths. */
function strictlyInside(root: string, child: string): boolean {
  const r = norm(root.endsWith(path.sep) ? root : root + path.sep);
  return norm(child).startsWith(r) && norm(child) !== norm(root);
}

export function containedSubPath(root: string, subPath: string): string {
  if (typeof root !== 'string' || root === '') refuse('the root is empty');
  if (typeof subPath !== 'string' || subPath === '') refuse('the sub path is empty');
  if (subPath.includes('\0')) refuse('the sub path holds a NUL byte');
  // A path the platform itself calls absolute goes to the inside check below; one that only LOOKS like a drive or UNC path here (a POSIX file name such as `C:x`) is refused.
  if (!path.isAbsolute(subPath) && (/^[A-Za-z]:/.test(subPath) || /^[\\/]{2}[^\\/]/.test(subPath) || path.win32.isAbsolute(subPath))) refuse('the sub path is a drive or UNC path');
  const rootAbs = path.resolve(root);
  const resolved = path.isAbsolute(subPath) ? path.resolve(subPath) : path.resolve(rootAbs, subPath);
  if (!strictlyInside(rootAbs, resolved)) refuse(path.isAbsolute(subPath) ? 'the absolute sub path is not inside the root' : 'the sub path is the root itself or leaves it');
  return resolved;
}

/** The id in `existing` that equals `id` ignoring case but is not `id` itself, or undefined. */
export function findCaseTwin(id: string, existing: Iterable<string>): string | undefined {
  const lower = id.toLowerCase();
  for (const e of existing) if (e !== id && e.toLowerCase() === lower) return e;
  return undefined;
}
