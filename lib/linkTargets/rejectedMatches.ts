// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Rejected entities whose name or alias matches the surfaces of a term about to be added (t/1777, CL p/215#52).
 *
 * The glossary "Also add" path writes an entity live at once, and a name Comp-Linguist rejected (status `rejected`, with a reason
 * and a day; t/1776) must not be added silently: most rejections are "not specific" or "wrong type", and an admin adding a fuller or
 * correctly typed entity under the same name is legitimate. So this is a WARNING input, never a refusal: the editor calls it before
 * the write, shows each match's reason and day, and lets the admin continue. It is not part of the duplicate check
 * (`findDuplicate` ignores rejected records on purpose).
 *
 * Matching is the registry's own rule: `normalizeName` (NFC, lowercase, whitespace runs collapsed) on both sides, exact equality with
 * the name or any alias. Pure; reads nothing; never throws on a malformed record (it is skipped).
 */

import { normalizeName } from '../entities/nameResolver.js';

/** The fields of an entity record this reads. Other fields are ignored. */
export interface RejectableEntity {
  id?: unknown;
  name?: unknown;
  aliases?: unknown;
  status?: unknown;
  rejected_reason?: unknown;
  rejected_at?: unknown;
}

export interface RejectedMatch {
  entityId: string;
  /** The rejected record's name. */
  name: string;
  /** Which of the new term's surfaces matched (as the caller wrote it). */
  surface: string;
  /** The rejected record's own name or alias it matched, as stored. */
  matched: string;
  /** rejected_reason, or '' when the record has none (a record written before the validator). */
  reason: string;
  /** rejected_at ('YYYY-MM-DD'), or '' when the record has none. */
  rejectedAt: string;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Every rejected record in `entities` that shares a normalized name with one of `surfaces` (the term first, then its aliases).
 * One entry per rejected record (the first of its names that matches), ordered by entity id so the list is stable.
 */
export function rejectedNameMatches(surfaces: readonly string[], entities: readonly RejectableEntity[]): RejectedMatch[] {
  const wanted = new Map<string, string>(); // normalized surface -> first surface spelled that way
  for (const s of surfaces) {
    const n = normalizeName(text(s));
    if (n !== '' && !wanted.has(n)) wanted.set(n, text(s));
  }
  if (wanted.size === 0) return [];
  const out: RejectedMatch[] = [];
  for (const e of entities) {
    if (e === null || typeof e !== 'object' || e.status !== 'rejected' || text(e.id) === '') continue;
    const names = [text(e.name), ...(Array.isArray(e.aliases) ? e.aliases.map(text) : [])];
    const matched = names.find((n) => n !== '' && wanted.has(normalizeName(n)));
    if (matched === undefined) continue;
    out.push({ entityId: text(e.id), name: text(e.name), surface: wanted.get(normalizeName(matched)) as string, matched, reason: text(e.rejected_reason), rejectedAt: text(e.rejected_at) });
  }
  return out.sort((a, b) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
}
