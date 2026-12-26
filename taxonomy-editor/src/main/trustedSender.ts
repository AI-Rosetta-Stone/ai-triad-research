// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/969 (Security t/966 review, p/129#17/#21): is an IPC message coming from one of the app's own
 * pages? Pure and electron-free so it unit-tests directly; ipc/trustedHandle.ts applies it.
 *
 * Trusted: the TOP frame of a page whose URL is, after parsing,
 *  - the packed renderer's index.html (file: URL, exact path; hash and query ignored), or
 *  - in a run that uses the Vite dev server (devServer.ts), http://localhost:5173 exactly, path `/`.
 * Everything else fails closed: a null/missing frame, a subframe, about:, data:, blob:, https:,
 * a UNC file host, or a URL that does not parse.
 */

import path from 'path';
import { fileURLToPath } from 'url';

export interface SenderFrameLike {
  url: string;
  /** null for a top frame (Electron's WebFrameMain.parent). */
  parent: unknown;
}

export interface TrustedPages {
  /** file: URL of taxonomy-editor/dist/renderer/index.html. */
  indexFileUrl: string;
  /** e.g. 'http://localhost:5173' when this run uses the dev server; null otherwise (the dev origin is then refused). */
  devOrigin: string | null;
}

function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isIndexFile(u: URL, indexFileUrl: string): boolean {
  if (u.host !== '') return false; // a UNC or remote file host is never ours
  try {
    return samePath(fileURLToPath(u), fileURLToPath(indexFileUrl));
  } catch {
    /* telemetry — silent by design; an unparseable file URL is simply untrusted (fail closed) */
    return false;
  }
}

function isDevPage(u: URL, devOrigin: string | null): boolean {
  if (devOrigin === null || u.protocol !== 'http:') return false;
  if (u.username !== '' || u.password !== '') return false;
  return u.origin === devOrigin && (u.pathname === '/' || u.pathname === '/index.html');
}

/** True only for the top frame of one of the app's own pages. */
export function isTrustedSenderFrame(frame: SenderFrameLike | null | undefined, pages: TrustedPages): boolean {
  if (!frame || typeof frame.url !== 'string') return false;
  if (frame.parent !== null) return false; // a subframe (or an unknown shape) is not trusted
  let u: URL;
  try {
    u = new URL(frame.url);
  } catch {
    /* telemetry — silent by design; an unparseable sender URL is untrusted (fail closed) */
    return false;
  }
  if (u.protocol === 'file:') return isIndexFile(u, pages.indexFileUrl);
  return isDevPage(u, pages.devOrigin);
}

/** The origin of a sender URL for logs: never the path or query (they can hold a file name). */
export function senderOriginForLog(frame: SenderFrameLike | null | undefined): string {
  if (!frame || typeof frame.url !== 'string') return '(no frame)';
  try {
    const u = new URL(frame.url);
    return u.protocol === 'file:' ? 'file:' : u.origin;
  } catch {
    /* telemetry — silent by design; used only to label a refusal */
    return '(unparseable)';
  }
}
