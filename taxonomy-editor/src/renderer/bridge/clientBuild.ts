// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/678 (Security p/246#41): every request carries the id of the bundle that sent it, so the server's
// would-deny log can say whether a hit came from the CURRENT bundle or a stale tab / pre-update service
// worker (prompt-mode PWA updates mean stale tabs exist indefinitely). The value is a short build hash only,
// no user data, and the server must never trust it for any decision: it is for the t/590 baseline read.

declare const __BUILD_SHA__: string;

export const CLIENT_BUILD_HEADER = 'X-Client-Build';

/** Short, header-safe build id, or 'unknown' when the build did not inject one (dev, tests). */
export function clientBuildId(): string {
  const raw = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : '';
  const id = raw.replace(/[^0-9A-Za-z._-]/g, '').slice(0, 12);
  return id || 'unknown';
}

/** `init` with the build header added (a caller-set value is left alone). A plain-object header bag stays a
 *  plain object, so existing callers and tests that read `init.headers[...]` keep working. */
export function withClientBuild(init: RequestInit): RequestInit {
  const h = init.headers;
  if (h instanceof Headers || Array.isArray(h)) {
    const headers = new Headers(h);
    if (!headers.has(CLIENT_BUILD_HEADER)) headers.set(CLIENT_BUILD_HEADER, clientBuildId());
    return { ...init, headers };
  }
  const bag = (h ?? {}) as Record<string, string>;
  const has = Object.keys(bag).some(k => k.toLowerCase() === CLIENT_BUILD_HEADER.toLowerCase());
  return { ...init, headers: has ? bag : { ...bag, [CLIENT_BUILD_HEADER]: clientBuildId() } };
}
