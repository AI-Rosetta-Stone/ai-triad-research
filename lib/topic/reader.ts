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

/**
 * A reader that can also read BYTES (t/2204, ADR-0004 section 4 condition 2): the taxonomy loader reads binary files too (the synthetic embeddings,
 * `embeddings_<prefix>.npy`), and every file of a pack passes the same containment check whether it is text or bytes. The text-only `TopicReader` stays the
 * type the manifest loader needs; the two readers this module makes are both byte readers.
 */
export interface TopicByteReader extends TopicReader {
  /** The bytes of a pack-relative path, or null when it does not exist. Same containment and the same refusal codes as `readText`. */
  readBytes(packPath: string, opts?: { ref?: string }): Promise<Uint8Array | null>;
}

/** The real path of a file, or { exists: false } when it is not there (an observable result, not a silent default). Any other failure throws. */
async function realpathOrMissing(file: string): Promise<{ exists: true; real: string } | { exists: false }> {
  try { return { exists: true, real: await fs.realpath(file) }; } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false };
    throw err;
  }
}

/**
 * The real path of a pack file after the checks every file-system read of a pack shares, text or bytes: the lexical check (assertPackPath), then a real-path
 * containment check (a link cannot leave the pack: pack_path_escapes), then a refusal of a resolved '.git' segment (pack_path_forbidden). null when the file is absent.
 */
async function containedRealPath(packRoot: string, packPath: string): Promise<string | null> {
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
  return real;
}

/** Reads a pack from a directory, as text or bytes. Lexical check first, then a realpath containment check (a symlink cannot leave the pack). */
export function createFsTopicReader(packRoot: string): TopicByteReader {
  return {
    async readText(packPath) {
      const real = await containedRealPath(packRoot, packPath);
      return real === null ? null : fs.readFile(real, 'utf-8');
    },
    async readBytes(packPath) {
      const real = await containedRealPath(packRoot, packPath);
      return real === null ? null : new Uint8Array(await fs.readFile(real));
    },
  };
}

/**
 * Reads a pack through a storage backend (`read(fullPath, { ref })`, for example StorageBackend.readFile). `base` is the
 * pack's path inside the store, prefixed to every request so the backend sees the full path. Lexical containment only: there is
 * no file system to resolve, so the segment pattern in assertPackPath is the whole guard. `opts.readBytes` is the backend's bytes read (the same path and ref);
 * without it `readBytes` refuses with `pack_bytes_unsupported` rather than reading text as bytes.
 */
export function createBackendTopicReader(
  read: (fullPath: string, opts: { ref?: string }) => Promise<string | null>,
  opts: { base?: string; readBytes?: (fullPath: string, opts: { ref?: string }) => Promise<Uint8Array | null> } = {},
): TopicByteReader {
  const base = (opts.base ?? '').replace(/^[\\/]+|[\\/]+$/g, '');
  const full = (packPath: string): string => (base === '' ? packPath : `${base}/${packPath}`);
  const refOf = (o?: { ref?: string }): { ref?: string } => (o?.ref === undefined ? {} : { ref: o.ref });
  return {
    readText(packPath, o) {
      assertPackPath(packPath);
      return read(full(packPath), refOf(o));
    },
    readBytes(packPath, o) {
      assertPackPath(packPath);
      if (!opts.readBytes) {
        throw new ActionableError({
          goal: 'Read a binary file of a topic pack',
          problem: `this reader was made without a bytes read, so "${packPath}" cannot be read as bytes`,
          location: 'lib/topic/reader.ts',
          nextSteps: ['Pass the storage backend\'s bytes read as `readBytes` when making the reader.'],
          code: 'pack_bytes_unsupported',
        });
      }
      return opts.readBytes(full(packPath), refOf(o));
    },
  };
}
