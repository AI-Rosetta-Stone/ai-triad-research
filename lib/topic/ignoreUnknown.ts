// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Tolerant parsing over a STRICT Zod schema (t/2781; Tech Lead p/35#620, Platform Architect t/2741#6): parse, and when the only complaint is unknown keys, drop
 * those keys from a copy of the input and parse again. Every other check (types, limits, patterns, cross-checks) still applies, so a bad value still fails;
 * only an extra key is forgiven. The page and the pack readers use it so a newer server or pack still loads in an older build; the strict schema itself stays
 * the check mode. Pure and browser-safe.
 */

import type { z } from 'zod';

type Issue = { code: string; path: PropertyKey[]; keys?: string[]; errors?: Issue[][] };

/** The unknown-key complaints of one issue list, or undefined when any other kind of complaint is present. A union failure is read through its branches. */
function unknownKeyIssues(issues: Issue[]): { path: PropertyKey[]; keys: string[] }[] | undefined {
  const out: { path: PropertyKey[]; keys: string[] }[] = [];
  for (const i of issues) {
    if (i.code === 'unrecognized_keys' && i.keys) { out.push({ path: i.path, keys: i.keys }); continue; }
    if (i.code === 'invalid_union' && i.errors) {
      const branch = i.errors.map(unknownKeyIssues).find((b): b is NonNullable<typeof b> => b !== undefined && b.length > 0);
      if (branch) { out.push(...branch.map((b) => ({ path: [...i.path, ...b.path], keys: b.keys }))); continue; }
    }
    return undefined;
  }
  return out;
}

function at(root: unknown, path: PropertyKey[]): Record<string, unknown> | undefined {
  let cur: unknown = root;
  for (const p of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[p];
  }
  return cur !== null && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>) : undefined;
}

export type IgnoringUnknown<T> = { ok: true; data: T; ignored: string[] } | { ok: false; error: z.ZodError };

/** `ignored` lists each dropped key as a dotted path ('camps.0.extra'). Terminates: every round removes at least one key or stops. */
export function parseIgnoringUnknownKeys<S extends z.ZodType>(schema: S, raw: unknown): IgnoringUnknown<z.infer<S>> {
  let current: unknown = raw;
  const ignored: string[] = [];
  for (let round = 0; round < 8; round++) {
    const parsed = schema.safeParse(current);
    if (parsed.success) return { ok: true, data: parsed.data, ignored };
    const unknown = unknownKeyIssues(parsed.error.issues as unknown as Issue[]);
    if (!unknown || unknown.length === 0) return { ok: false, error: parsed.error };
    current = structuredClone(current);
    let removed = 0;
    for (const u of unknown) {
      const target = at(current, u.path);
      if (!target) continue;
      for (const k of u.keys) {
        if (k in target) { delete target[k]; removed++; ignored.push([...u.path, k].map(String).join('.')); }
      }
    }
    if (removed === 0) return { ok: false, error: parsed.error };
  }
  const last = schema.safeParse(current);
  return last.success ? { ok: true, data: last.data, ignored } : { ok: false, error: last.error };
}
