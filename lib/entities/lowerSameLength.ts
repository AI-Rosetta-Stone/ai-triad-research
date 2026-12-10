// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Lowercase that never changes the string's length, so an offset into the result is an offset into the input
 * (t/1763), and that lowers exactly as .NET `ToLowerInvariant` does, so the TypeScript scanner and the PowerShell
 * indexer match the same text (they share aliasPolicyFixtures.json). `String.prototype.toLowerCase` is neither:
 * 'İ' (U+0130) becomes 'i' plus a combining dot (2 UTF-16 units), so every offset found in the lowercased text after
 * one such character is off by one (one 'İ' in an 866,688-character document made every alias hit's quote the
 * lowercase match text instead of the written text), and a word-final 'Σ' becomes 'ς' where .NET gives 'σ'.
 *
 * Per code point: use its lowercase when that has the same length; otherwise keep the character as it is ('İ' stays
 * 'İ', as .NET leaves it). So 'İstanbul' matches 'İstanbul' and 'İSTANBUL' but not 'istanbul'; that is the .NET rule.
 */
export function lowerSameLength(text: string): string {
  let out = '';
  for (const ch of text) {
    const low = ch.toLowerCase();
    out += low.length === ch.length ? low : ch;
  }
  return out;
}
