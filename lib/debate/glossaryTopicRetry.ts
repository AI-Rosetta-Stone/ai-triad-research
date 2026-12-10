// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1720: the glossary pass on a small model sometimes answers `{"terms": []}` for a debate whose topic quotes the very names
 * that are coined (the same prompt gave 5 terms on one call and none on the next). A reply that is empty while the topic quotes
 * phrases the debaters then use is the one case worth a second ask, with those phrases named. Code, not model, finds the phrases.
 */

const squash = (t: string): string => t.toLowerCase().replace(/\s+/g, ' ');

const MAX_PHRASES = 8;
const MIN_CHARS = 3;
const MAX_CHARS = 80;

/** Phrases the topic puts in double quotes (straight or curly) that also appear in a turn (case and spacing ignored), in topic order, without duplicates. */
export function quotedTopicPhrases(topic: string, turnTexts: readonly string[]): string[] {
  const turns = turnTexts.map(squash);
  const found: string[] = [];
  for (const m of topic.matchAll(/"([^"]+)"|“([^”]+)”/g)) {
    const phrase = (m[1] ?? m[2] ?? '').trim();
    if (phrase.length < MIN_CHARS || phrase.length > MAX_CHARS) continue;
    if (found.some(f => f.toLowerCase() === phrase.toLowerCase())) continue;
    if (turns.some(t => t.includes(squash(phrase)))) found.push(phrase);
    if (found.length >= MAX_PHRASES) break;
  }
  return found;
}

/** The text appended to the prompt for the second ask. */
export function emptyRetryHint(phrases: readonly string[]): string {
  const list = phrases.map(p => `"${p}"`).join(', ');
  return `\n\nCheck again before you answer: the topic or question quotes ${phrases.length === 1 ? 'this phrase' : 'these phrases'}, and the transcript uses ${phrases.length === 1 ? 'it' : 'them'}: ${list}. Decide for each whether it names something coined in this debate (see the task above). Include each one that does. Return an empty list only if none of them does and the debaters coined nothing else.`;
}
