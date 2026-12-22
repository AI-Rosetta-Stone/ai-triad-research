// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2160 Phase 6 F2: the request names its topic. ONE pure function turns `/t/<id>/rest?query` into the topic id and the stripped URL
// `/rest?query`. It is called once at the top of handleRequest and of the WebSocket upgrade handler, so the auth gate, isPublicPath, the rate
// limiter, CORS, static serving and the router all read the SAME stripped path (t/2160#2 criterion 3).
//
// Rules (t/2160#2, #5; Security's bad-id table t/2155#4 item 2):
//  - only a path that starts with the exact lowercase `/t/` is a prefix; anything else is not parsed (`/t` and `/tasks` are ordinary paths);
//  - the id is the next segment, tested with isTopicId on the RAW text BEFORE any registry lookup and without decoding it first, so `%2e`,
//    `%2f`, `%00`, an upper-case letter, a trailing dot or space, an empty segment (`/t//x`) and every reserved or device name are refused;
//  - an id that passes the pattern but is not in the site's list is refused too: never the default topic;
//  - the prefix is stripped ONCE: `/t/a/t/b/` leaves `/t/b/`, an ordinary path that the router will 404;
//  - what is left must start with a single `/`: a `//` or `/\` start would read as a protocol-relative host to the URL parser, so it is refused;
//  - the topic never comes from a header or body field: with no prefix the topic is the site's default topic (byte for byte as before).

import { isTopicId } from '../../../lib/topic/topicId.js';

export type TopicPrefixResult =
  /** No `/t/` prefix: the URL is untouched and the topic is the default topic. */
  | { kind: 'none'; url: string }
  /** A valid prefix of a topic on the site's list; `url` has the prefix stripped, query kept. */
  | { kind: 'topic'; topicId: string; url: string }
  /** A malformed or unknown id. `shown` is the raw segment cut to 40 characters, JSON-escaped, for the log only; never put it in a response. */
  | { kind: 'refused'; shown: string };

export const UNKNOWN_TOPIC_BODY = { error: 'Unknown topic' } as const;

/** The ONE writer of the unknown-topic answer (status, headers, body): the prefix step and the gated-topic check both call it, so a gated topic cannot be told from an absent one (t/2170 #31). */
export function writeUnknownTopic(res: { writeHead(status: number, headers: Record<string, string>): unknown; end(body: string): unknown }): void {
  res.writeHead(404, { 'Content-Type': 'application/json', Vary: 'Accept' }); // Vary: Accept, because a document request for the same address gets the client document (t/2715; SO p/252#351)
  res.end(JSON.stringify(UNKNOWN_TOPIC_BODY));
}

const PREFIX = '/t/';
const SHOWN_MAX = 40;

function refused(raw: string): TopicPrefixResult {
  return { kind: 'refused', shown: JSON.stringify(raw.slice(0, SHOWN_MAX)) };
}

export function parseTopicPrefix(rawUrl: string, registry: { has(id: string): boolean }): TopicPrefixResult {
  const q = rawUrl.indexOf('?');
  const path = q === -1 ? rawUrl : rawUrl.slice(0, q);
  const query = q === -1 ? '' : rawUrl.slice(q);
  if (!path.startsWith(PREFIX)) return { kind: 'none', url: rawUrl };
  const afterPrefix = path.slice(PREFIX.length);
  const slash = afterPrefix.indexOf('/');
  const segment = slash === -1 ? afterPrefix : afterPrefix.slice(0, slash);
  if (!isTopicId(segment) || !registry.has(segment)) return refused(segment);
  const rest = slash === -1 ? '/' : afterPrefix.slice(slash);
  if (rest.length > 1 && (rest[1] === '/' || rest[1] === '\\')) return refused(segment);
  return { kind: 'topic', topicId: segment, url: rest + query };
}

/** The topic a request means: the prefix's topic, or the site's default when there is no prefix. */
export function topicIdForRequest(result: Exclude<TopicPrefixResult, { kind: 'refused' }>, defaultTopicId: string): string {
  return result.kind === 'topic' ? result.topicId : defaultTopicId;
}
