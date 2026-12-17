// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2523: where in a statement does an item (a position, an argument, a claim) come from? The best window of 1 to 3 consecutive sentences, scored by the
// share of the item's content words it contains. Below MATCH_THRESHOLD it says nothing (null), so a reveal falls back to the whole card and never guesses.

/** The share of the item's content words a window must contain to count as the passage. Fixed here and pinned by the tests. */
export const MATCH_THRESHOLD = 0.5;
/** An item with fewer content words than this is too short to place. */
export const MIN_ITEM_WORDS = 3;
const MAX_WINDOW_SENTENCES = 3;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'are', 'was', 'were', 'not', 'but', 'from', 'have', 'has', 'had', 'its', 'their', 'there', 'than', 'then',
  'into', 'when', 'which', 'what', 'who', 'will', 'would', 'could', 'should', 'can', 'may', 'might', 'been', 'being', 'also', 'such', 'these', 'those',
  'they', 'them', 'his', 'her', 'she', 'you', 'our', 'your', 'any', 'all', 'more', 'most', 'some', 'only', 'over', 'about', 'because', 'while', 'does', 'did',
]);

/** Lower-cased content words: letters and digits, at least 3 characters, no stopwords. */
export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

/** The [start, end) of each sentence-like piece of `text`: split after . ! ? followed by space, and at line breaks. */
export function sentenceSpans(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  const re = /[^\n]+?(?:[.!?]+["')\]]*(?=\s)|(?=\n)|$)/g;
  for (let m = re.exec(text); m && m[0].length > 0; m = re.exec(text)) {
    const raw = m[0];
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (trimmed) spans.push({ start: m.index + lead, end: m.index + lead + trimmed.length });
    if (re.lastIndex >= text.length) break;
  }
  return spans;
}

export interface PassageMatch { start: number; end: number; score: number }

/** The best-matching window of `text` for `item`, or null when the item is too short to place or no window reaches the threshold. */
export function bestPassage(text: string, item: string): PassageMatch | null {
  const wanted = new Set(contentWords(item));
  if (wanted.size < MIN_ITEM_WORDS) return null;
  const spans = sentenceSpans(text);
  let best: (PassageMatch & { len: number }) | null = null;
  for (let i = 0; i < spans.length; i++) {
    for (let n = 1; n <= MAX_WINDOW_SENTENCES && i + n <= spans.length; n++) {
      const start = spans[i].start;
      const end = spans[i + n - 1].end;
      const have = new Set(contentWords(text.slice(start, end)));
      let hit = 0;
      for (const w of wanted) if (have.has(w)) hit++;
      const score = hit / wanted.size;
      const len = end - start;
      // The highest score wins; at a tie the shorter window (the tighter passage).
      if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) < 1e-9 && len < best.len)) best = { start, end, score, len };
    }
  }
  return best && best.score >= MATCH_THRESHOLD ? { start: best.start, end: best.end, score: best.score } : null;
}
