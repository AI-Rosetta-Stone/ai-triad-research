// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2840 (TL ruling t/2835#6): a source keyed by a URL (`https://arxiv.org/abs/2602.21012v1`) reaches the source routes intact (t/2835, #8251) but is not a document id, so `assertSafeId`
// refuses it. It is mapped to its document id through the node source index BEFORE any id check: exactly one canonical document carries that URL -> its id; none, or several (the
// canonical grouping already merges documents that share a URL, so several means their content hashes AND titles differ) -> NO guess: the caller answers "not available" and a WARN says
// which, counts only, never the URL. An id that is not an http(s) URL passes through untouched, byte for byte.

import { log } from './logger.js';
import { findDocIdsByUrl } from './storage/nodeSourceIndex.js';

const URL_ID = /^https?:\/\//i;

/** True for an id that is an http(s) URL. */
export function isUrlId(id: string): boolean { return URL_ID.test(id); }

/** An id as a log line may carry it: a URL is never logged, only its length (t/2835). */
export function loggableId(id: string | null): string | null { return id !== null && isUrlId(id) ? `(url, ${id.length} chars)` : id; }

/**
 * The document id for a route's id parameter: the id itself unless it is a URL; for a URL its one canonical document id, or null (and a WARN) when none or several carry it, or when the
 * index cannot be read, and for ANY topic but the default one (`defaultTopic` false): the index is the default topic's. `find` is a parameter only so a test can hand it the index's answer.
 */
export async function docIdForUrlId(raw: string, defaultTopic: boolean, find: (url: string) => Promise<string[]> = findDocIdsByUrl): Promise<string | null> {
  if (!isUrlId(raw)) return raw;
  if (!defaultTopic) { // the node source index is the DEFAULT topic's data: another topic never maps a URL id through it (Security p/93#704, the #7828 class)
    log.api.warn({ component: 'source-url-id', outcome: 'other_topic' }, 'a URL source id was not mapped: the request topic is not the default topic (t/2840)');
    return null;
  }
  let ids: string[];
  try { ids = await find(raw); } catch (err) {
    log.api.warn({ component: 'source-url-id', outcome: 'index_unreadable', err: String(err).slice(0, 120) }, 'a URL source id could not be mapped: the source index is not readable (t/2840)');
    return null;
  }
  if (ids.length === 1) return ids[0];
  log.api.warn({ component: 'source-url-id', outcome: ids.length === 0 ? 'unmapped' : 'ambiguous', candidates: ids.length }, 'a URL source id was not mapped to a document and is answered as not available (t/2840)');
  return null;
}
