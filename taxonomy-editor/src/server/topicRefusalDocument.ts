// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2715 (Design decision (a), t/2715#3): a person who opens the address of an unknown, closed or unavailable topic gets the web client's own document, so its error pages show,
// instead of a line of JSON. The STATUS stays what the server sends today (404 for an unknown or closed topic, 503 with Retry-After for an unavailable one); the document is the
// plain client shell with no topic content in it (it is the same file for every refused address); the unknown and the closed topic go through the SAME function, so they are
// byte for byte the same. Only a DOCUMENT request changes: a GET or HEAD that accepts text/html and is not an `api/` path keeps its JSON answer otherwise (monitors, scripts, fetch).

import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import { log } from './logger.js';
import { writeUnknownTopic } from './topicPrefix.js';
import { refuseTopicUnavailable, TOPIC_RETRY_AFTER_SECONDS } from './topicReadiness.js';

const API_PATH = /^(\/t\/[^/]+)?\/api(\/|$)/;

/** A document request: GET or HEAD, accepts text/html, and not an api/ path (with or without the /t/<id> prefix). */
export function isDocumentRequest(req: Pick<http.IncomingMessage, 'method' | 'url' | 'headers'>): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const accept = req.headers.accept;
  if (typeof accept !== 'string' || !accept.includes('text/html')) return false;
  const pathname = (req.url ?? '/').split('?')[0];
  return !API_PATH.test(pathname);
}

let cached: { file: string; mtimeMs: number; body: Buffer } | null = null;

/** The client's index.html, held in memory and re-read only when the file changes (a refused address must not cost a disk read each time). Null when it cannot be read. */
function clientDocument(staticDir: string): Buffer | null {
  const file = path.join(staticDir, 'index.html');
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r'); // one descriptor for the stat and the read, so the file cannot change between them (CodeQL js/file-system-race)
    const mtimeMs = fs.fstatSync(fd).mtimeMs;
    if (cached === null || cached.file !== file || cached.mtimeMs !== mtimeMs) cached = { file, mtimeMs, body: fs.readFileSync(fd) };
    return cached.body;
  } catch (err) {
    log.server.warn({ component: 'topic-refusal', err: String(err) }, 'the client document could not be read; a refused topic address answers the fixed JSON instead (t/2715)'); // no client build here (a test, an API-only run)
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function sendDocument(req: Pick<http.IncomingMessage, 'method'>, res: http.ServerResponse, status: number, extra: Record<string, string>, body: Buffer): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept', 'Content-Length': String(body.length), ...extra });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** The unknown-topic refusal (also the gated topic's): the client document with 404 for a document request, else the fixed JSON. */
export function refuseUnknownTopic(req: http.IncomingMessage, res: http.ServerResponse, staticDir: string): void {
  const doc = isDocumentRequest(req) ? clientDocument(staticDir) : null;
  if (doc === null) { writeUnknownTopic(res); return; }
  sendDocument(req, res, 404, {}, doc);
}

/** The unavailable-topic refusal: the client document with 503 and Retry-After for a document request, else the fixed JSON. */
export function refuseUnavailableTopic(req: http.IncomingMessage, res: http.ServerResponse, staticDir: string): void {
  const doc = isDocumentRequest(req) ? clientDocument(staticDir) : null;
  if (doc === null) { refuseTopicUnavailable(res); return; }
  sendDocument(req, res, 503, { 'Retry-After': String(TOPIC_RETRY_AFTER_SECONDS) }, doc);
}
