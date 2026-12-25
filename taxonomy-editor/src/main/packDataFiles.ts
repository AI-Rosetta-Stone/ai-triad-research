// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3217: the main process reads and writes a topic's files through lib/topic/packFiles.ts, which refuses a link that leaves the
// topic folder or reaches into .git. The callers here hold absolute paths, so this maps one to (data root, path in it).
//
// A path outside the data root exists only when the app's own .aitriad.json puts a folder elsewhere. That file is the
// person's, not the topic's, so the built-in AI topic reads and writes it directly. A topic pack is refused.

import fs from 'fs';
import path from 'path';
import { packReadPathSync, writePackFileSync, removePackFileSync, PACK_PATH_ESCAPES, PACK_PATH_FORBIDDEN } from '../../../lib/topic/packFiles.js';
import { ActionableError } from '../../../lib/debate/errors.js';

/** True for the safe path's refusal of a link or a path. A caller that degrades on a bad file must still let this through. */
export function isPackPathRefusal(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === PACK_PATH_ESCAPES || code === PACK_PATH_FORBIDDEN;
}

export interface DataRoot {
  root: () => string;
  isPack: () => boolean;
  /** t/3407: throws when the open topic takes no writes (still in setup, or refused). */
  assertWritable?: () => void;
}

export interface DataFiles {
  /** True when something is there. A link that leaves the topic folder throws; it does not read as absent. */
  exists(file: string): boolean;
  /** Where to read `file`, or null when nothing is there; for a caller that reads or stats it itself. */
  realPath(file: string): string | null;
  /** Deletes a file; a missing one is not an error. A link on the way throws. */
  remove(file: string): void;
  /** The file's bytes. A missing file throws with code ENOENT, as fs.readFileSync does. */
  read(file: string): Buffer;
  /** The names in a folder, or null when there is none. Read each one through `read`. */
  list(dir: string): string[] | null;
  /** Replaces the file whole through a temporary file; missing folders are made. A link anywhere on the way throws. */
  write(file: string, data: string | Uint8Array, rename: (from: string, to: string) => void): void;
}

/**
 * True when `file` is `root` or under it. On Windows a path on another drive has an absolute "relative" path, which does not start
 * with '..'. `paths` is for tests of the Windows rules on any machine.
 */
export function isInside(root: string, file: string, paths: typeof path.posix = path): boolean {
  const relative = paths.relative(root, file);
  return relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative);
}

export function createDataFiles(data: DataRoot): DataFiles {
  /** The path inside the data root, or null for the built-in topic's folder elsewhere. A pack's outside path throws. */
  const inRoot = (file: string): string | null => {
    if (isInside(data.root(), file)) return path.relative(data.root(), file).split(path.sep).join('/');
    if (!data.isPack()) return null;
    throw new ActionableError({
      goal: 'Read or write a file of a topic',
      problem: `${JSON.stringify(file.slice(0, 200))} is outside the topic folder`,
      location: 'main/packDataFiles.ts',
      nextSteps: ['Move the file into the topic folder.'],
      code: PACK_PATH_ESCAPES,
    });
  };
  const realPath = (file: string): string | null => {
    const relative = inRoot(file);
    if (relative === null) return fs.existsSync(file) ? file : null;
    return packReadPathSync(data.root(), relative);
  };
  return {
    exists: (file) => realPath(file) !== null,
    realPath,
    remove(file) {
      data.assertWritable?.();
      const relative = inRoot(file);
      if (relative === null) fs.rmSync(file, { force: true });
      else if (fs.existsSync(data.root())) removePackFileSync(data.root(), relative);
    },
    write(file, text, rename) {
      data.assertWritable?.();
      const relative = inRoot(file);
      if (relative !== null) {
        fs.mkdirSync(data.root(), { recursive: true }); // the safe path resolves the root, so it must exist
        writePackFileSync(data.root(), relative, text, rename);
        return;
      }
      const temporary = `${file}.tmp`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        fs.writeFileSync(temporary, text, 'utf-8');
        rename(temporary, file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    },
    list(dir) {
      const real = realPath(dir);
      return real === null ? null : fs.readdirSync(real);
    },
    read(file) {
      const real = realPath(file);
      if (real === null) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT', path: file });
      return fs.readFileSync(real);
    },
  };
}

/**
 * A folder that is its own root: a link under it may not leave it. For the sources folder, which may sit outside the data root
 * (AI_TRIAD_SOURCES_ROOT, sources_root). List the folder itself with fs; this checks what is under it.
 */
export function folderFiles(dir: string): DataFiles {
  return createDataFiles({ root: () => dir, isPack: () => true });
}

/**
 * For a log at the top of the data root that is read or appended in place: throws when the file is a link, which could point
 * anywhere. A missing file is fine.
 */
export function assertNotLink(file: string): void {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  throw new ActionableError({
    goal: 'Read or write a file of a topic',
    problem: `${path.basename(file)} is a link, and nothing is read or written through a link there`,
    location: 'main/packDataFiles.ts',
    nextSteps: ['Replace the link with a regular file.'],
    code: PACK_PATH_ESCAPES,
  });
}
