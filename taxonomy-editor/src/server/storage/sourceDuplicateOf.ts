// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1118 (t/1059, PI choice c-minus): follow a source folder's `duplicate_of` mark ONE hop to the
 * canonical document, so an old copy id still resolves.
 *
 * The mark is followed only when it is valid: a safe id, not the document itself, and a canonical folder that
 * exists (has metadata.json) and is not itself marked as a copy (one hop, never a chain). An invalid or
 * unreadable mark is logged and ignored, so the copy keeps serving its own content as before.
 *
 * Pure of storage: the caller supplies `readMetadata`, so this file does not import fileIO.
 */

import { log } from '../logger.js';
import { resolveRefsThroughDuplicateOf, type ScopedDocLookup } from '../../../../lib/sourceIndex/types.js';

/** Raw metadata.json text for a source id, or null when the folder has none. */
export type ReadSourceMetadata = (sourceId: string) => Promise<string | null>;

const SAFE_ID = /^[A-Za-z0-9._-]+$/;

/**
 * Short-lived in-process memo of each source's metadata.json text (null = absent), keyed by source id.
 * Every summary, snapshot and source-document load now needs the mark, and in hosted mode a pinned-main read
 * is a local disk-cache hit only after the first fetch: a cold id costs a remote read, and an ABSENT file is
 * never negative-cached by the backend, so it would cost one on every call. A minute is short enough that a
 * newly written mark shows up promptly, and the map is bounded so it cannot grow without limit.
 */
const METADATA_TTL_MS = 60_000;
const METADATA_MAX_ENTRIES = 2000;
const metadataMemo = new Map<string, { raw: string | null; expiresAt: number }>();

/** Test hook: forget every memoized metadata read. */
export function clearDuplicateOfMemoForTests(): void {
  metadataMemo.clear();
}

async function readMetadataMemoized(id: string, read: ReadSourceMetadata, namespace = ''): Promise<string | null> {
  const now = Date.now();
  const key = namespace === '' ? id : `${namespace}\u0000${id}`; // a topic reads its OWN pack's metadata: the same id in another topic is another document (t/2172)
  const hit = metadataMemo.get(key);
  if (hit && hit.expiresAt > now) return hit.raw;
  const raw = await read(id); // a throw is not memoized; it propagates as before
  if (metadataMemo.size >= METADATA_MAX_ENTRIES) metadataMemo.clear();
  metadataMemo.set(key, { raw, expiresAt: now + METADATA_TTL_MS });
  return raw;
}

/** `namespace` keys the in-process metadata memo per topic: the default topic passes none (as before); a topic passes its id, so two topics never see each other's memoized metadata for the same source id. */
export async function followDuplicateOf(docId: string, readMetadata: ReadSourceMetadata, namespace = ''): Promise<string | null> {
  const readMark = async (id: string): Promise<{ present: boolean; mark: unknown }> => {
    const raw = await readMetadataMemoized(id, readMetadata, namespace);
    if (raw === null) return { present: false, mark: null };
    try { return { present: true, mark: (JSON.parse(raw) as { duplicate_of?: unknown }).duplicate_of }; } catch (err) {
      log.server.warn({ docId: id, err: String(err) }, 'Source metadata unreadable while resolving duplicate_of; treating as no mark (t/1118)');
      return { present: true, mark: null };
    }
  };
  const own = await readMark(docId);
  if (typeof own.mark !== 'string' || own.mark === '') return null;
  const canonical = own.mark;
  if (canonical === docId || !SAFE_ID.test(canonical) || canonical === '.' || canonical === '..') {
    log.server.warn({ docId, canonical }, 'Invalid duplicate_of mark (self or unsafe id); ignored (t/1118)');
    return null;
  }
  const target = await readMark(canonical);
  // The shared one-hop rule decides whether the mark is followed; this file keeps its own I/O and WARN texts.
  const lookup = (id: string): ScopedDocLookup | undefined => {
    if (id === docId) return { duplicate_of: canonical };
    if (!target.present) return undefined;
    return { duplicate_of: typeof target.mark === 'string' && target.mark !== '' ? target.mark : null };
  };
  if (resolveRefsThroughDuplicateOf([docId], lookup)[0] === docId) {
    if (!target.present) {
      log.server.warn({ docId, canonical }, 'duplicate_of target does not exist; the copy serves its own content (t/1118)');
      return null;
    }
    log.server.warn({ docId, canonical }, 'duplicate_of target is itself a copy (chain); not followed (t/1118)');
    return null;
  }
  return canonical;
}
