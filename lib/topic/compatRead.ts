// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * How the LOADER reads a manifest's `compat` entry (ADR-0005 section 7; t/2823, from Platform Architect's review on t/2771#12). Two rules, both read-side only:
 *
 *  1. TOLERANT: a record id the platform does not list is dropped before the parse, with a warning from the caller, so a pack written for a newer platform still
 *     loads in an older build. The CHECK (parseTopicManifest, the data repository's check, New Topic) keeps refusing it.
 *  2. The built-in topic's logged FALLBACK (rule 3 of t/2740): the AI pack's topic.json has no `compat` until t/2752, and the loader builds the AI topic's context from
 *     it, so `compatNames` would answer nothing and a reader of a per-camp record would see 'none' for every AI record, with no error. When the pack's manifest is the
 *     fallback manifest's topic (same id and the same camp keys, compared as a set) and has no entry of its own, the fallback's entry is used and the caller logs
 *     `PACK_CONTENT_FALLBACK kind=compat`. Any other topic never receives it.
 *
 * Pure. No I/O.
 */

import { COMPAT_RECORD_IDS, type TopicManifest } from './schema.js';

const isDict = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Removes unknown record ids from `raw.compat.campFields`, on a copy. `dropped` lists them (at most 8 are named by the caller). */
export function dropUnknownCompatRecords(raw: unknown): { raw: unknown; dropped: string[] } {
  if (!isDict(raw) || !isDict(raw.compat) || !isDict(raw.compat.campFields)) return { raw, dropped: [] };
  const known = new Set<string>(COMPAT_RECORD_IDS);
  const dropped = Object.keys(raw.compat.campFields).filter((id) => !known.has(id));
  if (dropped.length === 0) return { raw, dropped };
  const campFields = Object.fromEntries(Object.entries(raw.compat.campFields).filter(([id]) => known.has(id)));
  return { raw: { ...raw, compat: { ...raw.compat, campFields } }, dropped };
}

/** The manifest with the fallback's compat entry, when the fallback applies (see the file header); otherwise the manifest unchanged. */
export function applyCompatFallback(manifest: TopicManifest, fallback: TopicManifest | undefined): { manifest: TopicManifest; used: boolean; campsDiffer?: true } {
  if (!fallback?.compat?.campFields || manifest.compat?.campFields) return { manifest, used: false };
  if (manifest.topic.id !== fallback.topic.id) return { manifest, used: false };
  const keys = (m: TopicManifest): string => m.camps.map((c) => c.key).sort().join('|');
  if (keys(manifest) !== keys(fallback)) return { manifest, used: false, campsDiffer: true };
  return { manifest: { ...manifest, compat: structuredClone(fallback.compat) }, used: true };
}
