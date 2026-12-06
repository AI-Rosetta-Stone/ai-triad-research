// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1321 (Design t/1321#3): what the Why view's Intellectual Lineage tab lists for a statement. One item per lineage entry the
// statement names: the entry's name, the phrase that matched in the statement (its first occurrence), and what the lineage data
// holds for it (summary, example, external links). Taxonomy node links are not here: no data carries them.

import { extractLineageNames } from '../../utils/lineageMatcher';
import { getLineageInfo, getAllLineages } from '../../data/lineageLookup';
import type { AttributeInfoLink } from '../../data/epistemicTypeInfo';

export interface LineageItem {
  name: string;
  /** The statement's own words for it (first occurrence), or null when it cannot be located again. */
  phrase: string | null;
  summary: string | null;
  example: string | null;
  links: AttributeInfoLink[];
}

function depluralize(s: string): string {
  if (s.endsWith('ies')) return s.slice(0, -3) + 'y';
  if (s.endsWith('xes') || s.endsWith('ses') || s.endsWith('shes') || s.endsWith('ches') || s.endsWith('zes')) return s.slice(0, -2);
  if (s.endsWith('s') && !s.endsWith('ss')) return s.slice(0, -1);
  return s;
}

/** A name with no summary maps to the shortest longer key that has one and shares its stem. */
export function upgradeLineageName(name: string): string {
  if (getLineageInfo(name)?.summary) return name;
  const all = getAllLineages();
  const stem = depluralize(name.toLowerCase());
  let best: string | null = null;
  for (const k of Object.keys(all)) {
    if (!all[k]?.summary || !k.toLowerCase().startsWith(stem)) continue;
    if (best === null || k.length < best.length) best = k;
  }
  return best ?? name;
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text of the first case-insensitive whole-word occurrence of `name` in `text`. */
export function firstPhrase(text: string, name: string): string | null {
  return new RegExp(`\\b${escapeRegex(name)}\\b`, 'i').exec(text)?.[0] ?? null;
}

export function lineageItemsOf(content: string): LineageItem[] {
  const seen = new Set<string>();
  const items: LineageItem[] = [];
  for (const raw of extractLineageNames(content)) {
    const name = upgradeLineageName(raw);
    if (seen.has(name)) continue;
    seen.add(name);
    const info = getLineageInfo(name);
    items.push({ name, phrase: firstPhrase(content, raw), summary: info?.summary || null, example: info?.example || null, links: info?.links ?? [] });
  }
  return items;
}
