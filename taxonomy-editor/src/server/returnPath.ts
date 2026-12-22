// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1230: the return target carried through the login page's "Browse without an account" link
// (GET /.auth/anonymous?next=<path>). It is an open-redirect surface, so only a same-origin
// RELATIVE path is accepted; anything else falls back to '/' (the caller WARNs).

import { log } from './logger.js';

const MAX_LEN = 2048;
// A control character, or any whitespace other than a plain space, in the target.
const CONTROL = /[\u0000-\u001f\u007f]/;

const NON_ASCII = /[^ -~]/;

/** t/2383: a path under /t/<id>/ (or exactly /t/<id>) is a return target only when <id> is the request's OWN topic; any other topic's prefix, an unlisted id and a request with no topic prefix of its own refuse it. */
function topicPathAllowed(raw: string, ownTopicId: string | undefined): boolean {
  if (!/^\/t(\/|$)/.test(raw)) return true; // not a topic address
  const segment = raw.split(/[/?#]/)[2] ?? '';
  return ownTopicId !== undefined && segment === ownTopicId;
}

/** t/2383: the topic rule judged on the text AND on its dot-segment-normalised path, so '/./t/other/', '/x/../t/other/' and '/t/own/../other/' (which a browser resolves to /t/other/) are refused like the plain form. */
function topicPathJudged(candidate: string, ownTopicId: string | undefined): boolean {
  let normalised: string;
  try { normalised = new URL(candidate, 'http://local.invalid').pathname; } catch {
    log.server.warn({ component: 'anon-session', reason: 'return_path_unparseable' }, 'return path not parseable; refused (t/2383)');
    return false;
  }
  return topicPathAllowed(candidate, ownTopicId) && topicPathAllowed(normalised, ownTopicId);
}

function unsafeShape(p: string): boolean {
  if (!p.startsWith('/')) return true;            // absolute URL, scheme, or bare word
  if (p.startsWith('//')) return true;            // scheme-relative
  if (p.includes('\\')) return true;              // browsers treat \ as /
  if (NON_ASCII.test(p)) return true;             // a char above U+00FF makes writeHead throw (Security p/93#289)
  if (CONTROL.test(p)) return true;               // CR/LF/TAB are stripped by URL parsers: '/\t/evil'
  return false;
}

/** The path when it is a safe same-origin relative path, else null. Checks the raw text and every
 *  percent-decoding of it (up to 3 rounds), so '/%2Fevil.com', '/%5Cevil.com' and '%2F%2Fevil.com' are refused. */
export function sanitizeReturnPath(raw: unknown, ownTopicId?: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_LEN) return null;
  let cur = raw;
  for (let i = 0; i < 4; i++) {
    if (unsafeShape(cur) || !topicPathJudged(cur, ownTopicId)) return null; // the topic rule on the raw text AND on every percent-decoding, each also dot-segment-normalised (Security p/93#656)
    let next: string;
    try { next = decodeURIComponent(cur); } catch { log.server.warn({ component: 'anon-session', reason: 'return_path_bad_escape' }, 'return path has a malformed percent escape; refused (t/1230)'); return null; }
    if (next === cur) break;
    cur = next;
  }
  // The auth endpoints and API are never a page to land on (and would loop).
  // Judged on the dot-segment-normalised path too, so '/x/../.auth/anonymous' is refused (SO p/252#201).
  let norm: URL;
  try { norm = new URL(raw, 'http://local.invalid'); } catch { log.server.warn({ component: 'anon-session', reason: 'return_path_unparseable' }, 'return path not parseable; refused (t/1230)'); return null; }
  if (norm.origin !== 'http://local.invalid') return null;
  for (const path of [raw, norm.pathname]) {
    if (path === '/.auth' || path.startsWith('/.auth/') || path.startsWith('/api/')) return null;
  }
  return raw;
}
