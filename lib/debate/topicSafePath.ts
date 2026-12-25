// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3284: a file inside a topic folder (one holding topic.json) is read only if it really is inside it, so a link in a topic folder
 * cannot make a debate read files elsewhere. A path outside every topic folder is the user's own choice and is left as it is.
 */
import fs from 'fs';
import path from 'path';
import { packReadPathSync } from '../topic/packFiles.js';

/** The outermost folder above `file` that holds topic.json: the outermost, so a linked folder cannot bring its own and become the root. */
function topicFolderOf(file: string): string | undefined {
  let found: string | undefined;
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'topic.json'))) found = dir;
    if (path.dirname(dir) === dir) return found;
  }
}

/** The path to read `file` by. A missing file comes back unchanged; one that leads out of its topic folder throws. */
export function topicSafePath(file: string): string {
  const resolved = path.resolve(file);
  const root = topicFolderOf(resolved);
  if (root === undefined) return file;
  return packReadPathSync(root, path.relative(root, resolved).split(path.sep).join('/')) ?? file;
}
