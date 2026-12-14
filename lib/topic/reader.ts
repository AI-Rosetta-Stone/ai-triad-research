// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * How the loader reads pack files (design t/1943#7 section C, TaxonomyServer t/1943#4): through a READER, not a path, because
 * the hosted server reads pack data through the GitHub API (a virtual root plus a ref) while desktop and tests read the file
 * system. Both readers apply the same lexical check (assertPackPath); only the fs reader can also check symlinks.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../debate/errors.js';
import { assertPackPath } from './context.js';

export interface TopicReader {
  /** The text of a pack-relative path, or null when it does not exist. Throws when the store cannot be reached. */
  readText(packPath: string, opts?: { ref?: string }): Promise<string | null>;
}

/** The real path of a file, or { exists: false } when it is not there (an observable result, not a silent default). Any other failure throws. */
async function realpathOrMissing(file: string): Promise<{ exists: true; real: string } | { exists: false }> {
  try { return { exists: true, real: await fs.realpath(file) }; } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false };
    throw err;
  }
}

/** Reads a pack from a directory. Lexical check first, then a realpath containment check (a symlink cannot leave the pack). */
export function createFsTopicReader(packRoot: string): TopicReader {
  return {
    async readText(packPath) {
      assertPackPath(packPath);
      const file = path.join(packRoot, ...packPath.split('/'));
      const found = await realpathOrMissing(file);
      if (!found.exists) return null;
      const real = found.real;
      const rootReal = await fs.realpath(packRoot);
      if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
        throw new ActionableError({
          goal: 'Read a file of a topic pack',
          problem: `"${packPath}" resolves outside the pack (a symbolic link or junction)`,
          location: 'lib/topic/reader.ts',
          nextSteps: ['Remove the link from the pack, or copy the file into the pack.'],
          code: 'pack_path_escapes',
        });
      }
      // A link that stays inside a pack root which is a repository checkout can still reach the repository's own control files
      // (taxonomy/skeptic.json -> ../.git/config would put remote URLs into a prompt): refuse any resolved '.git' segment (t/2144).
      const below = real === rootReal ? [] : real.slice(rootReal.length + 1).split(path.sep);
      // '.git' also has a Windows 8.3 short name (GIT~1) that fs.realpath may leave unexpanded (Security, p/232#63): refuse that form too.
      if (below.some((segment) => /^(\.git|git~\d+)$/i.test(segment))) {
        throw new ActionableError({
          goal: 'Read a file of a topic pack',
          problem: `"${packPath}" resolves into a .git directory (a symbolic link or junction)`,
          location: 'lib/topic/reader.ts',
          nextSteps: ['Remove the link from the pack, or copy the file into the pack.'],
          code: 'pack_path_forbidden',
        });
      }
      return fs.readFile(real, 'utf-8');
    },
  };
}

/**
 * Reads a pack through a storage backend (`read(fullPath, { ref })`, for example StorageBackend.readFile). `base` is the
 * pack's path inside the store, prefixed to every request so the backend sees the full path. Lexical containment only: there is
 * no file system to resolve, so the segment pattern in assertPackPath is the whole guard.
 */
export function createBackendTopicReader(read: (fullPath: string, opts: { ref?: string }) => Promise<string | null>, opts: { base?: string } = {}): TopicReader {
  const base = (opts.base ?? '').replace(/^[\\/]+|[\\/]+$/g, '');
  return {
    readText(packPath, o) {
      assertPackPath(packPath);
      return read(base === '' ? packPath : `${base}/${packPath}`, o?.ref === undefined ? {} : { ref: o.ref });
    },
  };
}
