// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3283: a sources folder is read through the safe path (`lib/topic/packFiles.ts`), so a link in a topic folder cannot make debate evidence
 * read files elsewhere. A refused path is skipped with a WARN, never followed.
 */
import fs from 'fs';
import path from 'path';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { listPackDirSync, readPackFileSync } from '../topic/packFiles.js';

function warn(what: string, err: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'source-files', level: 'warn',
    message: `${what}; skipped (t/3283). err=${String(err)}`,
  });
}

/** A sources folder inside a topic folder (one holding topic.json) may not itself link out of it. A configured folder elsewhere is the user's own choice. */
function folderNames(sourcesDir: string): string[] {
  const dir = path.resolve(sourcesDir);
  const parent = path.dirname(dir);
  if (readPackFileSync(parent, 'topic.json') === null) return fs.readdirSync(dir);
  return listPackDirSync(parent, path.basename(dir)) ?? [];
}

/** The document folders of a sources folder: every entry but the `_` ones. Empty, with a WARN, when the folder is refused. */
export function listSourceFolders(sourcesDir: string): string[] {
  try {
    return folderNames(sourcesDir).filter((name) => !name.startsWith('_'));
  } catch (err) {
    warn(`Sources folder ${sourcesDir} not read`, err);
    return [];
  }
}

/** A file inside the sources folder (`<document>/<file>`), or undefined when it is absent or refused. */
export function readSourceFile(sourcesDir: string, relative: string): string | undefined {
  try {
    return readPackFileSync(sourcesDir, relative)?.toString('utf-8');
  } catch (err) {
    // A loose file beside the document folders has no metadata.json inside it: not a refusal.
    if ((err as NodeJS.ErrnoException).code !== 'ENOTDIR') warn(`Source file ${JSON.stringify(relative)} not read`, err);
    return undefined;
  }
}
