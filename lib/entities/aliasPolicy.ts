// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Alias matching policy (t/1411): which entity surfaces are matched case-insensitively (the D1 rule in
 * nameResolver.normalizeName), which only in their registry spelling, and which never.
 *
 * Why: the D1 rule lowercases both sides, so an alias that is also an ordinary word matches every use of the word. The
 * 2026-12 corpus had 5,371 alias mentions of which about 1,080 were false: 'capital' (381, the economic word, for Marx's
 * Capital), 'nature' (367, for the journal), 'aims' (328, for the AIMS institute). Matching those surfaces exact-case
 * keeps 'Capital', 'Nature' and 'AIMS' and drops 'capital', 'nature' and 'aims'.
 *
 * The policy data is `aliasPolicy.json`, read by BOTH runtimes (this module and the PowerShell indexer), so the two
 * cannot drift. Wording of the lists changes by editing that file only.
 */

import policyData from './aliasPolicy.json' with { type: 'json' };

export interface AliasPolicy {
  version: number;
  /** Lowercase ordinary words: a single-token surface whose lowercase form is one of these is matched exact-case. */
  commonWords: string[];
  /** Surfaces (as spelled in the registry) matched exact-case regardless of commonWords. */
  exactCase: string[];
  /** Surfaces never matched on their own. */
  stop: string[];
  /**
   * Regex sources (case-insensitive, Unicode) for text that is an identifier, never prose: taxonomy node ids such as
   * 'saf-beliefs-039'. Every match is blanked (same length, with MASK_CHAR) before any surface is matched, so an alias
   * cannot match inside one (t/1721: the alias SAF matched 'saf-...'). Optional; absent means none.
   */
  maskPatterns?: string[];
  /**
   * Surfaces whose hit counts only with a context word near it (t/1721: the entity C4, a dataset, collides with the
   * argument-network claim id C4). `surface` is the surface as spelled in the registry; a hit counts when any of `words`
   * (lowercase; substring match, case-insensitive) occurs within `window` characters before or after the hit.
   */
  needsContext?: { surface: string; words: string[]; window: number }[];
}

export type MatchMode = 'insensitive' | 'exact_case' | 'stop';

export const ALIAS_POLICY: AliasPolicy = policyData as AliasPolicy;

/** Replaces each masked span; not a word character and not whitespace, so no alias matches across or into it. */
export const MASK_CHAR = '\u0001';

const maskRegexes = new WeakMap<AliasPolicy, RegExp[]>();

/** The text with every maskPatterns match blanked by MASK_CHAR, same length (offsets are unchanged). */
export function maskText(text: string, policy: AliasPolicy = ALIAS_POLICY): string {
  if (!policy.maskPatterns || policy.maskPatterns.length === 0) return text;
  let res = maskRegexes.get(policy);
  if (!res) { res = policy.maskPatterns.map((p) => new RegExp(p, 'giu')); maskRegexes.set(policy, res); }
  let out = text;
  for (const re of res) out = out.replace(re, (m) => MASK_CHAR.repeat(m.length));
  return out;
}

/** True when a hit of `surface` at [offset, offset+length) of `lowerText` has a required context word nearby (or needs none). */
export function hasRequiredContext(surface: string, lowerText: string, offset: number, length: number, policy: AliasPolicy = ALIAS_POLICY): boolean {
  const rule = policy.needsContext?.find((r) => r.surface.normalize('NFC') === surface.normalize('NFC'));
  if (!rule) return true;
  const from = Math.max(0, offset - rule.window);
  const around = lowerText.slice(from, Math.min(lowerText.length, offset + length + rule.window));
  return rule.words.some((w) => around.includes(w));
}

/** The whitespace set normalizeName collapses (TAB, LF, VT, FF, CR, SPACE, NBSP), as a character class. */
export const PINNED_WHITESPACE_CLASS = '[\\t\\n\\v\\f\\r \\u00a0]';

const tokensOf = (nfc: string): string[] => nfc.split(new RegExp(PINNED_WHITESPACE_CLASS, 'u')).filter((t) => t !== '');

/** How to match one surface. */
export function matchMode(surface: string, policy: AliasPolicy = ALIAS_POLICY): MatchMode {
  const nfc = surface.normalize('NFC').trim();
  if (nfc === '') return 'stop';
  if (policy.stop.some((s) => s.normalize('NFC') === nfc)) return 'stop';
  if (policy.exactCase.some((s) => s.normalize('NFC') === nfc)) return 'exact_case';
  const tokens = tokensOf(nfc);
  if (tokens.length === 1 && policy.commonWords.includes(tokens[0].toLowerCase())) return 'exact_case';
  return 'insensitive';
}
