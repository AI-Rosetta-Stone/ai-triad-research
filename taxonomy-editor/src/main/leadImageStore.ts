// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2249, t/2278 (t/2243): the desktop store behind readLeadImage (lib/debate/leadImage.ts). It reads the stored copy of a debate's lead image,
// `<data root>/debates/<blob_key>`, and nothing else. Read-only: nothing is written, created or deleted here.
//
// store.read(blobKey, maxBytes) answers null when the file is absent. It THROWS an ActionableError (never a partial read) when the key is
// not `debate-<id>.lead.(jpg|png|webp)`, when the entry is not a plain file (a link or a junction is refused), when it is larger than
// maxBytes (checked by lstat BEFORE reading), or when its real path is outside the debates folder. The content checks (signature, sha256,
// the key belonging to THIS debate) are readLeadImage's: two layers.

import fs from 'fs';
import path from 'path';

import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

/** The same pattern lib/debate/leadImage.ts enforces on every read and write; checked here too, before any path is built. */
export const LEAD_IMAGE_BLOB_KEY = /^debate-[A-Za-z0-9_-]+\.lead\.(jpg|png|webp)$/;

/** The shape readLeadImage expects of a store (lib/debate/leadImage.ts LeadImageStore). */
export interface DesktopLeadImageStore {
  read(blobKey: string, maxBytes: number): Promise<Uint8Array | null>;
}

const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);

function refuse(problem: string, nextSteps: string[], op: 'read' | 'write' = 'read'): never {
  throw new ActionableError({
    goal: op === 'read' ? 'Read a debate lead image' : 'Store a debate lead image',
    problem,
    location: `main/leadImageStore.ts → ${op}`,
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

/**
 * Opens `file` read-only for ONE read whose checks all judge the open handle (CodeQL js/file-system-race). Answers null when it does not exist (a WARN is
 * recorded); refuses with the plain-file ActionableError when O_NOFOLLOW meets a link (ELOOP on Linux and macOS, EMLINK on some BSDs); any other error propagates.
 */
function openPlainForRead(file: string, blobKey: string): number | null {
  try {
    return fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      refuse(`"${blobKey}" is not a plain file (a link, junction or folder is refused)`, ['Replace it with a regular file inside the debates folder']);
    }
    if (code !== 'ENOENT') throw err;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'leadImageStore', level: 'warn', message: `Lead image ${blobKey} is not stored; answering null`, error: { name: (err as Error).name, message: (err as Error).message } });
    return null;
  }
}

export function createDesktopLeadImageStore(debatesDir: string): DesktopLeadImageStore {
  return {
    async read(blobKey: string, maxBytes: number): Promise<Uint8Array | null> {
      if (typeof blobKey !== 'string' || !LEAD_IMAGE_BLOB_KEY.test(blobKey)) {
        refuse(`The lead image key "${String(blobKey)}" is not debate-<id>.lead.(jpg|png|webp)`, ['Store lead images as debate-<id>.lead.jpg, .png or .webp beside the debate']);
      }
      const file = path.join(debatesDir, blobKey);
      // Open ONCE and judge the open handle (fstat), not the path: no check-then-use gap between the checks and the read (CodeQL js/file-system-race).
      // O_NOFOLLOW refuses a link at the last component where the platform has it; elsewhere the lstat and real-path checks after the open refuse it.
      const fd = openPlainForRead(file, blobKey);
      if (fd === null) return null; // no such file
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || fs.lstatSync(file).isSymbolicLink()) {
          refuse(`"${blobKey}" is not a plain file (a link, junction or folder is refused)`, ['Replace it with a regular file inside the debates folder']);
        }
        if (st.size > maxBytes) {
          refuse(`"${blobKey}" is ${st.size} bytes, over the ${maxBytes}-byte cap`, ['Store the original within the cap; an image over it is skipped, not resized']);
        }
        if (!realInside(file, debatesDir)) {
          refuse(`"${blobKey}" resolves outside the debates folder`, ['The lead image must live directly in <data root>/debates']);
        }
        // Read at most one byte more than the size the handle reported: more than that means the file grew while it was read.
        const buf = Buffer.alloc(st.size + 1);
        let got = 0;
        for (let n = 1; n > 0 && got < buf.length; got += n) n = fs.readSync(fd, buf, got, buf.length - got, null);
        if (got > st.size) {
          refuse(`"${blobKey}" grew past the ${st.size} bytes it had when opened while it was read`, ['Retry; the file must not change while it is read']);
        }
        return new Uint8Array(buf.buffer, buf.byteOffset, got);
      } finally {
        fs.closeSync(fd);
      }
    },
  };
}

/** The shape pickAndStoreLeadImage expects of a store (lib/debate/leadImagePick.ts LeadImageStoreWrite). */
export interface DesktopLeadImageWriter {
  write(blobKey: string, bytes: Uint8Array, meta: { contentType: string; width: number; height: number }): Promise<void>;
}

/** The byte cap of a stored copy; the same 2 MB lib/debate/leadImageCredit.ts LEAD_IMAGE_MAX_BYTES enforces. */
export const LEAD_IMAGE_WRITE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * t/2278: the one write of the desktop store, `<debatesDir>/<blob_key>`. It THROWS an ActionableError (code `lead_image_store`) when the key is
 * not `debate-<id>.lead.(jpg|png|webp)`, when the bytes are empty or over 2 MB, or when the target is a link, junction or folder. The write is
 * temp file + rename in the same folder, so a crash never leaves a half-written image under the key. pickAndStoreLeadImage turns a throw into
 * an attempt outcome; it never reaches the caller.
 */
export function createDesktopLeadImageWriter(debatesDir: string): DesktopLeadImageWriter {
  return {
    async write(blobKey: string, bytes: Uint8Array): Promise<void> {
      if (typeof blobKey !== 'string' || !LEAD_IMAGE_BLOB_KEY.test(blobKey)) {
        refuse(`The lead image key "${String(blobKey)}" is not debate-<id>.lead.(jpg|png|webp)`, ['Store lead images as debate-<id>.lead.jpg, .png or .webp beside the debate'], 'write');
      }
      if (bytes.length === 0 || bytes.length > LEAD_IMAGE_WRITE_MAX_BYTES) {
        refuse(`"${blobKey}" would be ${bytes.length} bytes, outside 1..${LEAD_IMAGE_WRITE_MAX_BYTES}`, ['Store only an image within the 2 MB cap'], 'write');
      }
      const file = path.join(debatesDir, blobKey);
      const existing = fs.lstatSync(file, { throwIfNoEntry: false });
      if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
        refuse(`"${blobKey}" exists and is not a plain file (a link, junction or folder is refused)`, ['Remove it, then retry'], 'write');
      }
      fs.mkdirSync(debatesDir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmp, bytes, { flag: 'wx' });
        fs.renameSync(tmp, file);
      } finally {
        fs.rmSync(tmp, { force: true }); // gone after a rename; removes a leftover after a failure
      }
    },
  };
}
