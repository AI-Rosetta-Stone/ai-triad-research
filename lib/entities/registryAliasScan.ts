// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Alias matchers for the whole registry: entities AND organization rows (t/1886 A, t/1920; TL ruling t/1886#3).
 *
 * `buildRegistryMatchers(rows)` returns the matchers `scanAliases` takes (each carries `kind`, which the hits copy) and the
 * surfaces it refused because they were ambiguous. Entity rows follow aliasScan's rules unchanged. An organization row
 * contributes its `name`, its `aliases` (when it has any) and its `short_name`:
 *
 *   name, aliases       the general alias policy (matchMode): case-insensitive unless a common word or listed.
 *   short_name, 3+      ALL CAPS (a letter, no lowercase letter), 3 or more characters: matched exact-case, as written, so 'NIST'
 *                       is marked and 'Nist' or 'nist' is not. TL's rule names 3 to 5 letters; longer all-caps short names
 *                       ('UK AISI', 'OECD.AI') are held to the same exact-case rule because that is never less safe.
 *   short_name, <3     ('EU', 'UN', 'YC') matched only when the row carries `allow_short_name: true`, and then exact-case.
 *   short_name, other  a mixed-case short name of 3 or more characters ('Meta', 'OpenAI') follows the general policy.
 *   The policy's `stop` list wins over all of these, as for entities.
 *
 * Ambiguity: a surface that two different registry items both claim is not matched, for either of them, and is reported in
 * `ambiguous` so the caller logs it once per debate at debug level. Two surfaces claim the same text when their lowercased
 * forms are equal and at least one is case-insensitive, or when they are written identically. Two exact-case surfaces that
 * differ in case ('AI' and 'Ai') share no text, so they are not ambiguous. The same item listing a surface twice is not
 * ambiguous. No fuzzy or partial match, and never a guess between two items.
 *
 * Pure; reads nothing; the matchers are built once per registry object by `registryMatchersFor`.
 */

import { lowerSameLength } from './lowerSameLength.js';
import { isExactCaseAlias } from './exactCaseAliases.js';
import { ALIAS_POLICY, matchMode, type AliasPolicy } from './aliasPolicy.js';
import { makeAliasMatcher, type AliasMatcher } from './aliasScan.js';

export type RegistryKind = 'entity' | 'organization';

/** One registry row, entity or organization. Fields an entity lacks (short_name) and an organization lacks (aliases) are optional. */
export interface RegistryRow {
  kind: RegistryKind;
  id: string;
  name: string;
  aliases?: readonly string[] | null;
  /** Names or aliases matched exact-case whatever the general policy says (t/1920; exactCaseAliases.ts). */
  exact_case_aliases?: readonly string[] | null;
  /** Organization only. */
  short_name?: string | null;
  /** Organization only: the row's explicit permission to match a short_name of fewer than 3 characters (EU, UN). */
  allow_short_name?: boolean;
  status?: string;
}

export interface RegistryScope {
  /** Entity statuses in scope. Default ['approved']. */
  entity?: readonly string[];
  /** Organization statuses in scope. Default ['active', 'approved'] (organizations.json rows are 'active'). */
  organization?: readonly string[];
}

export interface AmbiguousSurface {
  /** Each distinct spelling of the surface that was dropped, as registered. */
  surfaces: string[];
  /** The registry items that claim it. At least two. */
  refs: { kind: RegistryKind; id: string }[];
  /** One line for the debug log. */
  note: string;
}

export interface RegistryMatchers {
  matchers: AliasMatcher[];
  ambiguous: AmbiguousSurface[];
}

const DEFAULT_SCOPE: Required<RegistryScope> = { entity: ['approved'], organization: ['active', 'approved'] };

/** Fewer than this many characters (code points) needs the row's allow flag. */
export const SHORT_NAME_MIN_UNFLAGGED = 3;

const hasLetter = (s: string): boolean => /\p{L}/u.test(s);
const isAllCaps = (s: string): boolean => hasLetter(s) && s === s.toUpperCase() && s !== s.toLowerCase();
const length = (s: string): number => [...s].length;

interface Candidate { kind: RegistryKind; ref: string; surface: string; mode: 'insensitive' | 'exact_case' }

/** The mode of an organization's short_name, or 'skip' when it must not be matched. */
function shortNameMode(short: string, allow: boolean | undefined, policy: AliasPolicy): 'insensitive' | 'exact_case' | 'skip' {
  const nfc = short.normalize('NFC').trim();
  if (nfc === '' || matchMode(nfc, policy) === 'stop') return 'skip';
  if (length(nfc) < SHORT_NAME_MIN_UNFLAGGED) return allow === true ? 'exact_case' : 'skip';
  if (isAllCaps(nfc)) return 'exact_case';
  const general = matchMode(nfc, policy);
  return general === 'stop' ? 'skip' : general;
}

function candidatesOf(row: RegistryRow, policy: AliasPolicy): Candidate[] {
  const out: Candidate[] = [];
  const add = (surface: string | null | undefined, mode: Candidate['mode'] | 'skip'): void => {
    if (!surface || mode === 'skip') return;
    out.push({ kind: row.kind, ref: row.id, surface, mode });
  };
  const general = (surface: string | null | undefined): void => {
    if (!surface) return;
    const mode = matchMode(surface, policy);
    add(surface, mode === 'stop' ? 'skip' : isExactCaseAlias(surface, row.exact_case_aliases) ? 'exact_case' : mode);
  };
  general(row.name);
  for (const a of row.aliases ?? []) general(a);
  if (row.kind === 'organization' && row.short_name && row.short_name !== row.name) add(row.short_name, shortNameMode(row.short_name, row.allow_short_name, policy));
  return out;
}

const lowerKey = (surface: string): string => lowerSameLength(surface.normalize('NFC')).split(/[\t\n\v\f\r  ]+/u).filter((t) => t !== '').join(' ');
const exactKey = (surface: string): string => surface.normalize('NFC').trim().split(/[\t\n\v\f\r  ]+/u).filter((t) => t !== '').join(' ');

const refKey = (c: { kind: RegistryKind; ref: string }): string => `${c.kind}:${c.ref}`;

/**
 * The candidates to drop for ambiguity, per lowercase group. Within a group, the insensitive candidates match every spelling
 * and each exact-case candidate only its own, so a text is claimed by (all insensitive refs) plus (the refs of that exact
 * spelling). A group is ambiguous for the insensitive candidates when they have more than one ref, or when any exact spelling
 * adds another ref; each exact spelling is dropped when its refs plus the insensitive refs number more than one.
 */
function resolveGroup(group: Candidate[]): { keep: Candidate[]; dropped: Candidate[]; claimants: Set<string> } {
  const insensitive = group.filter((c) => c.mode === 'insensitive');
  const exactBySpelling = new Map<string, Candidate[]>();
  for (const c of group) if (c.mode === 'exact_case') { const k = exactKey(c.surface); exactBySpelling.set(k, [...(exactBySpelling.get(k) ?? []), c]); }
  const insRefs = new Set(insensitive.map(refKey));
  const keep: Candidate[] = [];
  const dropped: Candidate[] = [];
  const claimants = new Set<string>();
  let insensitiveAmbiguous = insRefs.size > 1;
  for (const cs of exactBySpelling.values()) {
    const refs = new Set([...insRefs, ...cs.map(refKey)]);
    if (refs.size > 1) { dropped.push(...cs); refs.forEach((r) => claimants.add(r)); if (insRefs.size > 0) insensitiveAmbiguous = true; } else keep.push(...cs);
  }
  if (insensitiveAmbiguous) { dropped.push(...insensitive); insRefs.forEach((r) => claimants.add(r)); } else keep.push(...insensitive);
  return { keep, dropped, claimants };
}

/** The in-scope candidates grouped by lowercased surface (the unit within which two surfaces can claim the same text). */
function groupCandidates(rows: readonly RegistryRow[], scope: Required<RegistryScope>, policy: AliasPolicy): Map<string, Candidate[]> {
  const groups = new Map<string, Candidate[]>();
  for (const row of rows) {
    if (!row.id || !scope[row.kind].includes(row.status ?? '')) continue;
    for (const c of candidatesOf(row, policy)) {
      const k = lowerKey(c.surface);
      if (k === '') continue;
      const g = groups.get(k);
      if (g) g.push(c); else groups.set(k, [c]);
    }
  }
  return groups;
}

/** One matcher per distinct (item, mode, spelling): the same item listing a surface twice gives one. */
function matchersOf(keep: readonly Candidate[]): AliasMatcher[] {
  const seen = new Set<string>();
  const out: AliasMatcher[] = [];
  for (const c of keep) {
    const id = `${refKey(c)}|${c.mode}|${c.mode === 'exact_case' ? exactKey(c.surface) : lowerKey(c.surface)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const m = makeAliasMatcher(c.ref, c.surface, c.mode, c.kind);
    if (m) out.push(m);
  }
  return out;
}

function ambiguousOf(dropped: readonly Candidate[], claimants: ReadonlySet<string>): AmbiguousSurface {
  const surfaces = [...new Set(dropped.map((c) => c.surface))].sort();
  const refs = [...claimants].sort().map((k) => ({ kind: k.slice(0, k.indexOf(':')) as RegistryKind, id: k.slice(k.indexOf(':') + 1) }));
  return { surfaces, refs, note: `ambiguous registry surface ${surfaces.map((s) => JSON.stringify(s)).join(', ')} claimed by ${refs.map((r) => `${r.kind} ${r.id}`).join(' and ')}; not matched` };
}

/** The matchers for every in-scope entity and organization surface, and the ambiguous surfaces left out. See the module comment. */
export function buildRegistryMatchers(rows: readonly RegistryRow[], opts: { scope?: RegistryScope; policy?: AliasPolicy } = {}): RegistryMatchers {
  const scope = { ...DEFAULT_SCOPE, ...(opts.scope ?? {}) };
  const matchers: AliasMatcher[] = [];
  const ambiguous: AmbiguousSurface[] = [];
  for (const group of groupCandidates(rows, scope, opts.policy ?? ALIAS_POLICY).values()) {
    const { keep, dropped, claimants } = resolveGroup(group);
    matchers.push(...matchersOf(keep));
    if (dropped.length > 0) ambiguous.push(ambiguousOf(dropped, claimants));
  }
  return { matchers, ambiguous: ambiguous.sort((a, b) => (a.note < b.note ? -1 : a.note > b.note ? 1 : 0)) };
}

const cache = new WeakMap<readonly RegistryRow[], Map<string, RegistryMatchers>>();

/** `buildRegistryMatchers` for the default policy, built once per rows array and scope (the build is about as costly as entityMatchersFor's). */
export function registryMatchersFor(rows: readonly RegistryRow[], scope: RegistryScope = {}): RegistryMatchers {
  let byScope = cache.get(rows);
  if (!byScope) { byScope = new Map(); cache.set(rows, byScope); }
  const key = JSON.stringify([[...(scope.entity ?? [])].sort(), [...(scope.organization ?? [])].sort()]);
  let built = byScope.get(key);
  if (!built) { built = buildRegistryMatchers(rows, { scope }); byScope.set(key, built); }
  return built;
}
