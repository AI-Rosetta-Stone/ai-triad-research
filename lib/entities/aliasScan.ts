// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Reference alias scanner (t/1411): the same matching the PowerShell indexer does (Add-EmiAliasEntries,
 * Get-EmiContainerScan, Add-EmiNonOverlappingCandidates), plus the alias policy (aliasPolicy.ts). It exists so the policy
 * can be tested and measured in TypeScript and so the PowerShell implementation has a precise, fixture-pinned spec
 * (aliasPolicyFixtures.json is run by both). It is pure: no I/O.
 *
 * Matching, per surface:
 *   insensitive  the surface in NFC, lowered per code point like .NET ToLowerInvariant (lowerSameLength), whitespace runs collapsed is matched against the
 *                NFC + lowercased text, tolerating any run of the pinned whitespace set between tokens.
 *   exact_case   the surface's NFC tokens are matched against the NFC text as written, case for case.
 * Both need a word boundary on each side: no letter, digit or underscore adjacent. (JavaScript's \w is ASCII; the
 * boundary here uses \p{L}\p{N}_ with the u flag to follow .NET's Unicode \w.)
 */

import { lowerSameLength } from './lowerSameLength.js';
import { ALIAS_POLICY, hasRequiredContext, maskText, matchMode, PINNED_WHITESPACE_CLASS, type AliasPolicy, type MatchMode } from './aliasPolicy.js';

export interface AliasSource {
  id: string;
  name: string;
  aliases?: string[] | null;
  status?: string;
}

export interface AliasMatcher {
  ref: string;
  surface: string;
  mode: Exclude<MatchMode, 'stop'>;
  regex: RegExp;
}

export interface AliasHit {
  ref: string;
  offset: number;
  length: number;
  /** The text as written (case preserved). */
  quote: string;
  surface: string;
}

const escapeRe = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const BOUNDARY_BEFORE = '(?<![\\p{L}\\p{N}_])';
const BOUNDARY_AFTER = '(?![\\p{L}\\p{N}_])';

function patternOf(tokens: string[]): string {
  return `${BOUNDARY_BEFORE}${tokens.map(escapeRe).join(`${PINNED_WHITESPACE_CLASS}+`)}${BOUNDARY_AFTER}`;
}

/** The matchers for every in-scope entity surface (name and aliases). `stop` surfaces get none. */
export function buildAliasMatchers(entities: readonly AliasSource[], opts: { statuses?: readonly string[]; policy?: AliasPolicy } = {}): AliasMatcher[] {
  const statuses = opts.statuses ?? ['approved'];
  const policy = opts.policy ?? ALIAS_POLICY;
  const out: AliasMatcher[] = [];
  for (const e of entities) {
    if (!e.id || !statuses.includes(e.status ?? '')) continue;
    for (const surface of [e.name, ...(e.aliases ?? [])]) {
      if (!surface) continue;
      const mode = matchMode(surface, policy);
      if (mode === 'stop') continue;
      // insensitive: NFC and the same per-code-point lowering as the text (t/1763; normalizeName's plain toLowerCase would expand U+0130 and never match); the whitespace runs are collapsed by the token split below
      const norm = mode === 'insensitive' ? lowerSameLength(surface.normalize('NFC')) : surface.normalize('NFC').trim();
      if (norm === '') continue;
      const tokens = norm.split(new RegExp(PINNED_WHITESPACE_CLASS, 'u')).filter((t) => t !== '');
      out.push({ ref: e.id, surface, mode, regex: new RegExp(patternOf(tokens), 'gu') });
    }
  }
  return out;
}

/**
 * Every match of every matcher in the text (NFC), before overlap resolution. Text the policy masks (node ids) is blanked
 * first, and a hit of a needsContext surface is dropped unless a context word is near it (both t/1721).
 */
export function scanCandidates(text: string, matchers: readonly AliasMatcher[], policy: AliasPolicy = ALIAS_POLICY): AliasHit[] {
  const nfc = text.normalize('NFC');
  const masked = maskText(nfc, policy);
  const lower = lowerSameLength(masked); // same length as nfc by construction (t/1763), so every offset indexes the original
  const hits: AliasHit[] = [];
  for (const m of matchers) {
    const hay = m.mode === 'insensitive' ? lower : masked;
    m.regex.lastIndex = 0;
    for (const mt of hay.matchAll(m.regex)) {
      const offset = mt.index ?? 0;
      if (!hasRequiredContext(m.surface, lower, offset, mt[0].length, policy)) continue;
      hits.push({ ref: m.ref, offset, length: mt[0].length, quote: nfc.substr(offset, mt[0].length), surface: m.surface });
    }
  }
  return hits;
}

/** Longest-most-specific overlap resolution: length desc, offset asc, ref asc; a candidate is kept only if it overlaps
 *  nothing already kept (the indexer's Add-EmiNonOverlappingCandidates). Result is in offset order. */
export function resolveOverlaps(hits: readonly AliasHit[]): AliasHit[] {
  const ordered = [...hits].sort((a, b) => b.length - a.length || a.offset - b.offset || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  const kept: AliasHit[] = [];
  for (const c of ordered) {
    const end = c.offset + c.length;
    if (!kept.some((a) => c.offset < a.offset + a.length && a.offset < end)) kept.push(c);
  }
  return kept.sort((a, b) => a.offset - b.offset);
}

/** Scan one container text: candidates, then overlap resolution. */
export function scanAliases(text: string, matchers: readonly AliasMatcher[], policy: AliasPolicy = ALIAS_POLICY): AliasHit[] {
  return resolveOverlaps(scanCandidates(text, matchers, policy));
}
