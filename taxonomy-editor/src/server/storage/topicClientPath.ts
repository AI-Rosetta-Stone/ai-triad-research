// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2899 (design t/2889#2; Security's conditions t/2889#3): the ONE function that builds a path a response hands the client to fetch (a source-document file, a PDF, an image). A path for a
 * non-default topic carries that topic's prefix (`/t/<id>/api/...`), so the client loads THIS topic's file; the default topic's path keeps the exact shape it has always had (no prefix).
 *
 *  - The topic id is a VALIDATED topic of the registry (`registry.has`), passed in by the caller from the topic the request already resolved to: it is never request text.
 *  - The path is judged BEFORE any prefix is added, and it is REFUSED, never repaired: it must be exactly one canonical `/api/...` path. Each segment is decoded once and must not be empty, `.` or
 *    `..` (so `%2e%2e` is refused), must not carry a separator or a control character after decoding (`%2f`, `%5c`, a backslash), and must not be decoded again to something different (a
 *    double-encoded `%252e%252e`). A leading `//` or a query, a fragment or a scheme is refused. The path the URL parser gives back must equal the path given, so nothing is normalised away
 *    silently (the dot-segment rule of t/2383's return paths, applied to the path itself).
 *  - The finished path is parsed back with the site's own prefix parser and must name the same topic and the same path.
 *
 * Every builder of such a path moves onto this function (t/2899): `sourceDocumentFilePath` is the source-document builder.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { isTopicId } from '../../../../lib/topic/topicId.js';
import { parseTopicPrefix } from '../topicPrefix.js';
import { topicUrlPrefix } from '../topicReturn.js';

export const TOPIC_CLIENT_PATH_REFUSED = 'topic_client_path_refused';

export interface TopicClientPathRegistry {
  readonly defaultId: string;
  has(id: string): boolean;
}

const MAX_PATH = 2000;
const CONTROL = /[\u0000-\u001f\u007f]/;

function refuse(why: string): never {
  throw new ActionableError({
    goal: 'Build a path for the client to fetch', problem: `refused: ${why}`, location: 'server/storage/topicClientPath.ts → topicClientPath',
    nextSteps: ['Build the path from plain segments (encodeURIComponent of an id); never pass request text as a path'], code: TOPIC_CLIENT_PATH_REFUSED,
  });
}

/** One path segment of the given path: decoded once, and refused when it is empty, a dot segment, holds a separator or a control character, or is itself encoded again. */
function checkSegment(raw: string): void {
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { /* telemetry — silent by design: the refusal carries the reason and never the text */ return refuse('a segment is not valid percent-encoding'); }
  if (decoded === '' || decoded === '.' || decoded === '..') refuse('an empty or dot segment');
  if (decoded.includes('/') || decoded.includes('\\') || CONTROL.test(decoded)) refuse('a segment holds a separator or a control character');
  if (decoded.includes('%')) {
    let again = decoded;
    try { again = decodeURIComponent(decoded); } catch { /* telemetry — silent by design: the refusal carries the reason */ return refuse('a segment is encoded twice'); }
    if (again !== decoded) refuse('a segment is encoded twice');
  }
}

/** The shape rules of the path itself, before any topic is considered. */
function checkPath(apiPath: unknown): asserts apiPath is string {
  if (typeof apiPath !== 'string' || apiPath.length > MAX_PATH) refuse('the path is not a string of a sane length');
  if (!apiPath.startsWith('/api/') || apiPath.startsWith('//')) refuse('the path is not an /api/ path');
  if (/[?#\\]/.test(apiPath) || CONTROL.test(apiPath)) refuse('the path holds a query, a fragment, a backslash or a control character');
  for (const segment of apiPath.slice(1).split('/')) checkSegment(segment);
  let canonical: string;
  try { canonical = new URL(apiPath, 'http://local.invalid').pathname; } catch { /* telemetry — silent by design: the refusal carries the reason */ return refuse('the path cannot be parsed'); }
  if (canonical !== apiPath) refuse('the path is not in canonical form');
}

/** The path the client is handed for `apiPath` under `topicId`: unchanged for the default topic, `/t/<id>` + the path for another listed topic. Throws `topic_client_path_refused`. */
export function topicClientPath(registry: TopicClientPathRegistry, topicId: string, apiPath: string): string {
  if (typeof topicId !== 'string' || !isTopicId(topicId) || !registry.has(topicId)) refuse('the topic is not a listed topic');
  checkPath(apiPath);
  if (topicId === registry.defaultId) return apiPath; // the default topic: the same string as before, no prefix
  const out = `${topicUrlPrefix(topicId)}${apiPath}`;
  const back = parseTopicPrefix(out, registry);
  if (back.kind !== 'topic' || back.topicId !== topicId || back.url !== apiPath) refuse('the finished path does not read back as this topic');
  return out;
}

/** `GET /api/source-documents/:docId/file` for a document of a topic: the PDF path of a resolution (t/2170 B2 group 3c). The id is encoded as ONE segment. */
export function sourceDocumentFilePath(registry: TopicClientPathRegistry, topicId: string, docId: string): string {
  return topicClientPath(registry, topicId, `/api/source-documents/${encodeURIComponent(docId)}/file`);
}
