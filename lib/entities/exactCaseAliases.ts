// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * `exact_case_aliases` on an entity (t/1920): the names or aliases of the record that match only as written, case for case.
 * Example: ent-560 'In the Moment', a DARPA program, flags 'In the Moment' so the everyday phrase 'in the moment' is not marked.
 * A flag is by surface, not by position, so renaming or reordering aliases keeps it. Absent or [] means the default
 * (the general alias policy). The list is data on the record, stored by hand or by the data PR; the writers do not set it.
 */

const nfc = (s: string): string => s.normalize('NFC').trim();

/** True when `surface` (the record's name or one alias) is listed in `exactCaseAliases`, compared in NFC. */
export function isExactCaseAlias(surface: string, exactCaseAliases: readonly string[] | null | undefined): boolean {
  if (!exactCaseAliases || exactCaseAliases.length === 0) return false;
  const s = nfc(surface);
  return exactCaseAliases.some((a) => typeof a === 'string' && nfc(a) === s);
}

/**
 * Every problem with the field on a record; [] when it is valid or absent. It must be a list of non-empty strings, each
 * the record's own name or one of its aliases (NFC, case for case), with no repeats. A flag on a surface the record does
 * not have would silently do nothing, so it is refused.
 */
export function validateExactCaseAliases(rec: { name?: unknown; aliases?: unknown; exact_case_aliases?: unknown }): string[] {
  const v = rec.exact_case_aliases;
  if (v === undefined) return [];
  if (!Array.isArray(v)) return ['exact_case_aliases must be a list'];
  const own = new Set<string>([typeof rec.name === 'string' ? nfc(rec.name) : '', ...(Array.isArray(rec.aliases) ? rec.aliases.filter((a): a is string => typeof a === 'string').map(nfc) : [])]);
  own.delete('');
  const issues: string[] = [];
  const seen = new Set<string>();
  v.forEach((a, i) => {
    if (typeof a !== 'string' || nfc(a) === '') { issues.push(`exact_case_aliases[${i}] must be a non-empty string`); return; }
    const key = nfc(a);
    if (!own.has(key)) issues.push(`exact_case_aliases[${i}] "${key.slice(0, 60)}" is not the name or an alias of this record`);
    if (seen.has(key)) issues.push(`exact_case_aliases[${i}] "${key.slice(0, 60)}" is listed twice`);
    seen.add(key);
  });
  return issues;
}
