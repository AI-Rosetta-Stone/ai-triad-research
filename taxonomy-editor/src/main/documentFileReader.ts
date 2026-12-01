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
  const fileName = path.basename(filePath);
  if (opts.restrictExtensions) {
    const ext = path.extname(fileName).slice(1).toLowerCase();
    if (!(DOCUMENT_EXTENSIONS as readonly string[]).includes(ext)) return { ok: false, reason: 'unsupported-type' };
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: 'not-a-file' };
    if (st.size > MAX_DOCUMENT_BYTES) return { ok: false, reason: 'too-large' };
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
