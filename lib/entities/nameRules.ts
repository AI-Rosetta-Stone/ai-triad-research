// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The rejection rule for names added to the entity and organization registries (t/1620; HLD t1616
// §13.1 and TL's ruling on t/1620#6). aliasPolicy is a MATCHING-mode policy, not a rejection policy, so
// these rules are applied to the term and to each alias before any write, and by the editor's live
// check (aliasBlockReason) so the two give identical wording. A refusal carries the rule's own wording.
//
// Common-word source: nameCommonWords.json (a list used ONLY here) plus aliasPolicy's own `commonWords`
// and `stop`. aliasPolicy's lists alone have 11 and 1 entries ('capital', 'nature', ..., 'Polis'): they
// hold the words the indexer must match exact-case, not the English words that make a bad name, so
// they cannot refuse 'AIM' or 'ACT'. The dictionary's colloquial list was not used (domain words such
// as 'alignment' are legitimate terms).
//
// DISCLOSURE: an accepted single-token acronym (NIST) is classed exact_case by the rule, but nothing
// stores that: matching mode still comes from aliasPolicy.json, so the new alias matches
// case-insensitively like every existing one (TL ruling (C); per-record exact_case is a later ticket).

import commonWordData from './nameCommonWords.json' with { type: 'json' };
import { ALIAS_POLICY, matchMode, PINNED_WHITESPACE_CLASS, type AliasPolicy } from './aliasPolicy.js';

export type NameRule = 'empty' | 'stop' | 'common_word' | 'single_word';

export type NameCheck =
  | { ok: true; surface: string; mode: 'insensitive' | 'exact_case' }
  | { ok: false; surface: string; rule: NameRule; reason: string };

/** The reason text WITHOUT the quoted name: the editor adds '“name” ' in front. */
export const NAME_REASONS: Record<NameRule, string> = {
  empty: 'a name cannot be empty',
  stop: "is a common word that can't be used as a name",
  common_word: "is also a common word, so it can't be used as a name",
  single_word: 'single words must be a proper name or acronym',
};

const COMMON_WORDS: ReadonlySet<string> = new Set([...(commonWordData as { words: string[] }).words]);

const tokensOf = (nfc: string): string[] => nfc.split(new RegExp(PINNED_WHITESPACE_CLASS, 'u')).filter((t) => t !== '');

function isCommon(lower: string, policy: AliasPolicy): boolean {
  return COMMON_WORDS.has(lower) || policy.commonWords.includes(lower);
}

export function checkName(surface: string, policy: AliasPolicy = ALIAS_POLICY): NameCheck {
  const nfc = surface.normalize('NFC').trim();
  const refuse = (rule: NameRule): NameCheck => ({ ok: false, surface, rule, reason: NAME_REASONS[rule] });
  if (nfc === '') return refuse('empty');
  if (matchMode(nfc, policy) === 'stop') return refuse('stop');
  const tokens = tokensOf(nfc);
  if (tokens.length > 1) return { ok: true, surface, mode: 'insensitive' };
  const word = tokens[0];
  if (isCommon(word.toLowerCase(), policy)) return refuse(word === word.toLowerCase() ? 'stop' : 'common_word');
  if ([...word].length < 2 || !/\p{Lu}/u.test(word)) return refuse('single_word');
  return { ok: true, surface, mode: 'exact_case' };
}

/** The first refusal among the term and its aliases, or every surface's accepted mode. */
export function checkNames(
  surfaces: readonly string[],
  policy: AliasPolicy = ALIAS_POLICY,
): { ok: true; modes: { surface: string; mode: 'insensitive' | 'exact_case' }[] } | Extract<NameCheck, { ok: false }> {
  const modes: { surface: string; mode: 'insensitive' | 'exact_case' }[] = [];
  for (const s of surfaces) {
    const c = checkName(s, policy);
    if (!c.ok) return c;
    modes.push({ surface: c.surface, mode: c.mode });
  }
  return { ok: true, modes };
}

/** Why `surface` cannot be a name, in the rule's own words (no quoted name), or undefined when it is fine. Pure. */
export function aliasBlockReason(surface: string): string | undefined {
  const c = checkName(surface);
  return c.ok ? undefined : c.reason;
}

/** The same check as a code, for a caller that words it itself. Pure. */
export function aliasBlockRule(surface: string): NameRule | undefined {
  const c = checkName(surface);
  return c.ok ? undefined : c.rule;
}
