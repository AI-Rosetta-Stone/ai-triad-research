// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Lowercase that never changes the string's length, so an offset into the result is an offset into the input
 * (t/1763). `String.prototype.toLowerCase` is not length-preserving: 'İ' (U+0130) becomes 'i' plus a combining dot
 * (2 UTF-16 units), so every offset found in the lowercased text after one such character is off by one. One 'İ' in an
 * 866,688-character document made every alias hit's quote the lowercase match text instead of the written text.
 *
 * Per code point: use its lowercase when that has the same length; when the lowercase is longer (only 'İ' today), keep
 * the first `length` units of it ('i'), which is what a reader expects to match; when it is shorter, keep the
 * character. Everything else is exactly `toLowerCase()`.
 */
export function lowerSameLength(text: string): string {
  let out = '';
  for (const ch of text) {
    const low = ch.toLowerCase();
    out += low.length === ch.length ? low : low.length > ch.length ? low.slice(0, ch.length) : ch;
  }
  return out;
}
