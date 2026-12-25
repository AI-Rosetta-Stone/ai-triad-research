// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The registry and dictionary files are a topic's files, and a topic may come from someone else, so lib/linkTargets reads and
// writes them only through lib/topic/packFiles.ts (t/3282). Callers hold absolute paths; `root` is the data folder they belong to.

import path from 'node:path';
import { packReadPathSync, readPackFileSync, removePackFileSync, writePackFileSync } from '../topic/packFiles.js';

/** A file inside `root` as written is held to `root`; a folder configured elsewhere holds its own files. */
function inRoot(file: string, root: string): [root: string, packPath: string] {
  const base = path.resolve(root);
  const target = path.resolve(file);
  // path.relative, not a string prefix: Windows paths that differ only in letter case are the same folder (t/3297).
  const inside = path.relative(base, target);
  if (inside && inside.split(path.sep)[0] !== '..' && !path.isAbsolute(inside)) return [base, inside.split(path.sep).join('/')];
  return [path.dirname(target), path.basename(target)];
}

export const fileExists = (file: string, root = path.dirname(file)): boolean => packReadPathSync(...inRoot(file, root)) !== null;

/** The file's bytes. Throws ENOENT, as fs does, when nothing is there. */
export function readBytes(file: string, root = path.dirname(file)): Buffer {
  const bytes = readPackFileSync(...inRoot(file, root));
  if (bytes === null) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' });
  return bytes;
}

export const readText = (file: string, root = path.dirname(file)): string => readBytes(file, root).toString('utf-8');

/** `rename` moves the temporary file into place; see writePackFileSync for what it may do. */
export function writeText(file: string, text: string, root = path.dirname(file), rename?: (from: string, to: string) => void): void {
  writePackFileSync(...inRoot(file, root), text, rename);
}

export const removeFile = (file: string, root = path.dirname(file)): void => removePackFileSync(...inRoot(file, root));
