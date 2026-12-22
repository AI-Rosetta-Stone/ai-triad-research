// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** Terms whose lowercase first letter is part of the name (Design, t/2710#3). */
const KEEP_LOWERCASE_START = new Set(['pH', 'iOS', 'iPhone', 'iPad', 'macOS', 'eBay', 'npm']);

/** t/2709: display only; the first character is upper-cased and the stored term, filter and sort keep the original. 'DeepSeek' and a leading digit come out unchanged. */
export function capitalizeFirst(s: string): string {
  if (!s || KEEP_LOWERCASE_START.has(s.split(/\s/)[0])) return s;
  const first = String.fromCodePoint(s.codePointAt(0) as number);
  return first.toUpperCase() + s.slice(first.length);
}
