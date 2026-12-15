// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2249 (t/2243): the desktop store behind readLeadImage (lib/debate/leadImage.ts). It reads the stored copy of a debate's lead image,
// `<data root>/debates/<blob_key>`, and nothing else. Read-only: nothing is written, created or deleted here.
//
// store.read(blobKey, maxBytes) answers null when the file is absent. It THROWS an ActionableError (never a partial read) when the key is
// not `debate-<id>.lead.(jpg|png|webp)`, when the entry is not a plain file (a link or a junction is refused), when it is larger than
// maxBytes (checked by lstat BEFORE reading), or when its real path is outside the debates folder. The content checks (signature, sha256,
// the key belonging to THIS debate) are readLeadImage's: two layers.

import fs from 'fs';
import path from 'path';

import { ActionableError } from '../../../lib/debate/errors.js';

/** The same pattern lib/debate/leadImage.ts enforces on every read and write; checked here too, before any path is built. */
export const LEAD_IMAGE_BLOB_KEY = /^debate-[A-Za-z0-9_-]+\.lead\.(jpg|png|webp)$/;

/** The shape readLeadImage expects of a store (lib/debate/leadImage.ts LeadImageStore). */
export interface DesktopLeadImageStore {
  read(blobKey: string, maxBytes: number): Promise<Uint8Array | null>;
}

const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);

function refuse(problem: string, nextSteps: string[]): never {
  throw new ActionableError({
    goal: 'Read a debate lead image',
    problem,
    location: 'main/leadImageStore.ts → read',
    nextSteps,
    code: 'lead_image_store',
  });
}

/** True when `file` really lives inside `dir` (links and junctions resolved). Both must exist. */
function realInside(file: string, dir: string): boolean {
  const base = norm(fs.realpathSync.native(dir));
  const real = norm(fs.realpathSync.native(file));
  const rel = path.relative(base, real);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function createDesktopLeadImageStore(debatesDir: string): DesktopLeadImageStore {
  return {
    async read(blobKey: string, maxBytes: number): Promise<Uint8Array | null> {
      if (typeof blobKey !== 'string' || !LEAD_IMAGE_BLOB_KEY.test(blobKey)) {
        refuse(`The lead image key "${String(blobKey)}" is not debate-<id>.lead.(jpg|png|webp)`, ['Store lead images as debate-<id>.lead.jpg, .png or .webp beside the debate']);
      }
      const file = path.join(debatesDir, blobKey);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
      if (st.isSymbolicLink() || !st.isFile()) {
        refuse(`"${blobKey}" is not a plain file (a link, junction or folder is refused)`, ['Replace it with a regular file inside the debates folder']);
      }
      if (st.size > maxBytes) {
        refuse(`"${blobKey}" is ${st.size} bytes, over the ${maxBytes}-byte cap`, ['Store the original within the cap; an image over it is skipped, not resized']);
      }
      if (!realInside(file, debatesDir)) {
        refuse(`"${blobKey}" resolves outside the debates folder`, ['The lead image must live directly in <data root>/debates']);
      }
      const bytes = fs.readFileSync(file);
      if (bytes.length > maxBytes) {
        refuse(`"${blobKey}" grew to ${bytes.length} bytes while it was read, over the ${maxBytes}-byte cap`, ['Retry; the file must not change while it is read']);
      }
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    },
  };
}
