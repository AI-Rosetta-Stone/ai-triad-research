// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * One reader and one writer for a per-camp stored record in either of its forms (ADR-0005 section 7; t/2771). Three records name a camp by something other
 * than its key: a summary's `unmapped_concepts` entry (fields built from a label), a node's `steelman_vulnerability` object (fields built from the key) and an
 * organization's `pov_alignment_derived` (fields named by prefix, beside `provenance`). A pack whose data predates the amendment declares the names it stores in its
 * manifest (`compat.campFields`); every other pack, and new data, uses the CAMP MAP:
 *
 *   summary.unmapped_concept             entry.interpretations: { <campKey>: text }
 *   node.steelman_vulnerability          the object itself: { <campKey>: text }
 *   organization.pov_alignment_derived   { camps: { <campKey>: ... }, provenance: ... }
 *
 * WITH an entry for the record: read the listed names, and the camp map when none of them is present; write the listed names. WITHOUT: the camp map only.
 * A record that carries both forms is read from the listed names and reported. A camp-map key the manifest does not declare is ignored and reported.
 * A write WITH an entry writes the listed names only: a record that already carries the camp-map form keeps it beside the listed names (it is read from the listed names, and
 * `bothForms` reports it). The helpers copy: they never mutate the record they are given. BROWSER-SAFE and PURE.
 */

import type { CompatRecordId } from './schema.js';

/** The part of a context the helpers read (a whole or a page context both have it). */
export interface CampRecordContext {
  readonly camps: readonly { readonly key: string }[];
  compatNames(recordId: CompatRecordId): Readonly<Record<string, string>> | undefined;
}

export interface CampRecordRead<V = unknown> {
  /** Camp key to value, for the camps the record has a value for. */
  readonly values: Readonly<Record<string, V>>;
  /** Which form the values were read from; 'none' when the record has no per-camp values in either form. */
  readonly form: 'listed' | 'camp-map' | 'none';
  /** True when the record carries both forms (the listed names won). */
  readonly bothForms: boolean;
  /** Keys of the camp map that the manifest does not declare (ignored). */
  readonly ignoredKeys: readonly string[];
}

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Where each record keeps the listed names and the camp map. `mapKey` undefined means the camp map is the container itself. */
const LAYOUT: Readonly<Record<CompatRecordId, { mapKey: string | undefined }>> = {
  'summary.unmapped_concept': { mapKey: 'interpretations' },
  'node.steelman_vulnerability': { mapKey: undefined },
  'organization.pov_alignment_derived': { mapKey: 'camps' },
};

function campMapOf(recordId: CompatRecordId, record: Dict): Dict | undefined {
  const key = LAYOUT[recordId].mapKey;
  if (key === undefined) return record;
  return isDict(record[key]) ? (record[key] as Dict) : undefined;
}

/** The camp-map keys that are not camps of the manifest. */
function strangeKeys(map: Dict, campKeys: readonly string[]): string[] {
  return Object.keys(map).filter((k) => !campKeys.includes(k));
}

/** Reads a record's per-camp values. `record` is the stored object (a non-object reads as 'none'). */
export function readCampRecord(ctx: CampRecordContext, recordId: CompatRecordId, record: unknown): CampRecordRead {
  if (!isDict(record)) return { values: {}, form: 'none', bothForms: false, ignoredKeys: [] };
  const campKeys = ctx.camps.map((c) => c.key);
  const names = ctx.compatNames(recordId);
  const map = campMapOf(recordId, record);
  const mapValues = (): Record<string, unknown> => Object.fromEntries(campKeys.filter((k) => map && Object.hasOwn(map, k)).map((k) => [k, (map as Dict)[k]]));
  if (!names) {
    const values = mapValues();
    return { values, form: Object.keys(values).length > 0 ? 'camp-map' : 'none', bothForms: false, ignoredKeys: map ? strangeKeys(map, campKeys) : [] };
  }
  const listed = Object.fromEntries(campKeys.filter((k) => Object.hasOwn(record, names[k])).map((k) => [k, record[names[k]]]));
  const camp = mapValues();
  const hasListed = Object.keys(listed).length > 0;
  const hasMap = Object.keys(camp).length > 0;
  if (hasListed) return { values: listed, form: 'listed', bothForms: hasMap, ignoredKeys: [] };
  return { values: camp, form: hasMap ? 'camp-map' : 'none', bothForms: false, ignoredKeys: [] };
}

/**
 * Returns a copy of `record` with the per-camp `values` written: under the listed names when the pack has an entry for the record, in the camp map otherwise.
 * Camps not in `values` keep what the record has. Fields that are not per-camp (provenance, ids) are kept untouched.
 */
export function writeCampRecord(ctx: CampRecordContext, recordId: CompatRecordId, record: unknown, values: Readonly<Record<string, unknown>>): Dict {
  const out: Dict = isDict(record) ? { ...record } : {};
  const campKeys = ctx.camps.map((c) => c.key);
  const names = ctx.compatNames(recordId);
  if (names) {
    for (const k of campKeys) if (Object.hasOwn(values, k)) out[names[k]] = values[k];
    return out;
  }
  const mapKey = LAYOUT[recordId].mapKey;
  const target: Dict = mapKey === undefined ? out : { ...(isDict(out[mapKey]) ? (out[mapKey] as Dict) : {}) };
  for (const k of campKeys) if (Object.hasOwn(values, k)) target[k] = values[k];
  if (mapKey !== undefined) out[mapKey] = target;
  return out;
}
