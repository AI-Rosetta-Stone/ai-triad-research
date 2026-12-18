// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2484 (PI UX): a chat reply streams as a JSON envelope (`{"response": "...", "taxonomy_refs": [...]}`); showing each raw chunk put braces and keys in front of the
// reader until the stream ended. This derives what to DISPLAY from the raw buffer: the decoded text of the `response` string so far, nothing before it starts (the typing
// indicator shows), and the buffer itself when the model ignored the envelope. The final text still comes from parseChatResponse on the whole buffer, unchanged.

const BACKSLASH = '\\';
const RESPONSE_KEY = /"response"\s*:\s*"/;
const SIMPLE_ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', [BACKSLASH]: BACKSLASH, '/': '/' };
const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;
const HEX4 = /^[0-9a-fA-F]{4}$/;

/** Complete reasoning blocks removed; an unclosed one hides everything from its opening tag on. */
function withoutThinking(text: string): string {
  const closed = text.replace(/<think(?:ing)?[\s\S]*?<\/think(?:ing)?>/gi, '');
  const open = closed.search(/<think(?:ing)?/i);
  return open >= 0 ? closed.slice(0, open) : closed;
}

/** The leading ```json fence, when the model wrapped the envelope in one. */
function withoutLeadingFence(text: string): string {
  return text.replace(/^\s*```[a-z]*\s*/i, '');
}

/** The UTF-16 unit(s) of a \uXXXX escape starting at `i` (the backslash), and how many characters it used; null when it has not fully arrived. */
function readUnicodeEscape(body: string, i: number): { text: string; used: number } | null {
  const hex = body.slice(i + 2, i + 6);
  if (!HEX4.test(hex)) return null; // cut short
  const unit = parseInt(hex, 16);
  if (!isHighSurrogate(unit)) return { text: String.fromCharCode(unit), used: 6 };
  const pair = body.slice(i + 6, i + 12);
  if (pair.slice(0, 2) !== `${BACKSLASH}u` || !HEX4.test(pair.slice(2))) return null; // wait for the low half of the pair
  const lowUnit = parseInt(pair.slice(2), 16);
  return isLowSurrogate(lowUnit) ? { text: String.fromCharCode(unit, lowUnit), used: 12 } : null;
}

/** Decodes a JSON string body from its start up to the closing quote; stops, without throwing, at an escape that has not fully arrived. */
function decodeJsonStringPrefix(body: string): string {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"') return out;
    if (ch !== BACKSLASH) { out += ch; continue; }
    const next = body[i + 1];
    if (next === undefined) return out; // a lone backslash at the end of what has arrived
    if (next !== 'u') { out += SIMPLE_ESCAPES[next] ?? next; i++; continue; }
    const unicode = readUnicodeEscape(body, i);
    if (!unicode) return out;
    out += unicode.text;
    i += unicode.used - 1;
  }
  return out;
}

/** What to show of a reply that is still arriving. '' means nothing to show yet (the typing indicator). */
export function streamingProse(raw: string): string {
  const text = withoutLeadingFence(withoutThinking(raw)).trimStart();
  if (!text.startsWith('{')) return text; // plain text from a model that ignored the envelope: shown as it is
  const key = RESPONSE_KEY.exec(text);
  if (!key) return ''; // the envelope has begun but the answer has not
  return decodeJsonStringPrefix(text.slice(key.index + key[0].length));
}
