// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/966 (t/428): reading a user-chosen document from disk for extraction, shared by
 * `pick-document-file` (the OS dialog) and `pick-document-by-path` (a dropped File whose path the
 * preload resolved with webUtils.getPathForFile). No `electron` import, so it unit-tests directly.
 *
 * One size cap for both: 10 MB, matching the UI hint ("up to 10 MB") and the web extract route
 * (TL t/271#3). The size check and the read go through ONE open descriptor (fstat then read), so
 * there is no stat-then-read race on the path.
 */

import fs from 'fs';
import path from 'path';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** Extensions the drop path accepts (the dialog's "Documents" filter). */
export const DOCUMENT_EXTENSIONS = ['md', 'txt', 'pdf', 'docx', 'html'] as const;

export type DocumentRefusalReason = 'no-path' | 'unsupported-type' | 'not-a-file' | 'too-large' | 'unreadable';

export type DocumentRead =
  | { ok: true; fileName: string; bytes: Uint8Array }
  | { ok: false; reason: DocumentRefusalReason };

function statRefusal(st: fs.Stats): DocumentRefusalReason | null {
  if (!st.isFile()) return 'not-a-file';
  return st.size > MAX_DOCUMENT_BYTES ? 'too-large' : null;
}

function extensionAllowed(p: string): boolean {
  return (DOCUMENT_EXTENSIONS as readonly string[]).includes(path.extname(p).slice(1).toLowerCase());
}

/** Read up to `size` bytes from an open descriptor (the size came from fstat on the same fd). */
function readExactly(fd: number, size: number): Uint8Array {
  const buf = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const n = fs.readSync(fd, buf, read, size - read, read);
    if (n === 0) break;
    read += n;
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, read);
}

/**
 * Read `filePath` as bytes, enforcing the size cap and (optionally) the extension allowlist.
 * Never throws for an expected refusal; returns { ok:false, reason }.
 */
export function readDocumentBytes(
  filePath: unknown,
  opts: { restrictExtensions?: boolean } = {},
): DocumentRead {
  if (typeof filePath !== 'string' || filePath.trim() === '') return { ok: false, reason: 'no-path' };
  // fileName stays as dropped; everything that decides what we read uses the RESOLVED path.
  const fileName = path.basename(filePath);
  let fd: number | undefined;
  try {
    // Security (t/966#3): resolve links first, check the extension on the resolved name, and open
    // the resolved path, so a hostile `x.txt` -> `secret.exe` link cannot be read through its
    // allowed name. O_NONBLOCK keeps a FIFO from hanging main on open (absent on Windows: 0).
    const resolved = fs.realpathSync(filePath);
    if (opts.restrictExtensions && !extensionAllowed(resolved)) return { ok: false, reason: 'unsupported-type' };
    fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const st = fs.fstatSync(fd);
    const refusal = statRefusal(st);
    if (refusal) return { ok: false, reason: refusal };
    return { ok: true, fileName, bytes: readExactly(fd, st.size) };
  } catch (err) {
    // A directory or a file we cannot open. Say so with a WARN; the caller surfaces the reason.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'documentFileReader', level: 'warn',
      message: `could not read the document (${(err as NodeJS.ErrnoException).code ?? 'error'}); refused as unreadable (t/966)`,
      error: { name: (err as Error).name ?? 'Error', message: (err as NodeJS.ErrnoException).code ?? 'error' },
    });
    console.warn(`[documentFileReader] WARN could not read the document (${(err as NodeJS.ErrnoException).code ?? 'error'}); refusing as unreadable (t/966)`);
    return { ok: false, reason: 'unreadable' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function countWords(text: string): number {
  const t = text.trim();
  return t === '' ? 0 : t.split(/\s+/).length;
}
