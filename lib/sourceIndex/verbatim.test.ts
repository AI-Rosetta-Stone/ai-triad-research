// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { verbatimSpans, formatVerbatim, formatVerbatimDisplay, previewVerbatim, comparisonText } from './verbatim.js';

const CASES: { name: string; v: Parameters<typeof verbatimSpans>[0] }[] = [
  { name: 'a string', v: 'One span.' },
  { name: 'a multi-span array', v: ['First span.', 'Second span.'] },
  { name: 'an empty array', v: [] },
  { name: 'blank spans', v: ['', '  ', 'Kept.', '\n'] },
  { name: 'undefined', v: undefined },
];

describe('verbatimSpans (t/1112 b)', () => {
  it('returns the non-empty trimmed spans in order', () => {
    expect(verbatimSpans('One span.')).toEqual(['One span.']);
    expect(verbatimSpans(['First span.', 'Second span.'])).toEqual(['First span.', 'Second span.']);
    expect(verbatimSpans([])).toEqual([]);
    expect(verbatimSpans(['', '  ', 'Kept.', '\n'])).toEqual(['Kept.']);
    expect(verbatimSpans(undefined)).toEqual([]);
    expect(verbatimSpans(null)).toEqual([]);
    expect(verbatimSpans('   ')).toEqual([]);
    expect(verbatimSpans(['  padded  '])).toEqual(['padded']);
  });

  it('ignores non-string elements of an array', () => {
    expect(verbatimSpans(['a', 3 as unknown as string, null as unknown as string, 'b'])).toEqual(['a', 'b']);
  });
});

describe('formatVerbatim (the display form)', () => {
  it.each([
    ['a string', 'One span.', '"One span."'],
    ['a multi-span array', ['First span.', 'Second span.'], '"First span." ... "Second span."'],
    ['an empty array', [], ''],
    ['blank spans', ['', '  ', 'Kept.', '\n'], '"Kept."'],
    ['undefined', undefined, ''],
  ])('%s', (_n, v, out) => {
    expect(formatVerbatim(v as never)).toBe(out);
  });

  it('never prints a bare join (a,b)', () => {
    expect(formatVerbatim(['a', 'b'])).not.toContain('a,b');
  });
});

describe('formatVerbatimDisplay (typographic quotes, t/1235)', () => {
  it.each([
    ['a string', 'One span.', '“One span.”'],
    ['a multi-span array', ['First.', 'Second.'], '“First.” ... “Second.”'],
    ['an empty array', [], ''],
    ['blank spans', ['', '  ', 'Kept.'], '“Kept.”'],
    ['undefined', undefined, ''],
  ])('%s', (_n, v, out) => {
    expect(formatVerbatimDisplay(v as never)).toBe(out);
  });

  it('leaves formatVerbatim on straight quotes', () => {
    expect(formatVerbatim(['a'])).toBe('"a"');
  });
});

describe('previewVerbatim', () => {
  it('returns the display form when it fits', () => {
    expect(previewVerbatim('abc', 10)).toBe('"abc"');
    expect(previewVerbatim('abc', 5)).toBe('"abc"');
  });

  it('cuts inside a span: the quote is closed and the ellipsis is outside it', () => {
    expect(previewVerbatim('x'.repeat(50), 10)).toBe(`"${'x'.repeat(7)}"…`);
    expect(previewVerbatim(['first span', 'second span'], 25)).toBe('"first span" ... "secon"…');
  });

  it('a cut that falls in the joiner never ends on " ... " or a bare quote', () => {
    // '"first span"' is 12 chars; a budget of 14 leaves no room for a span after the joiner.
    expect(previewVerbatim(['first span', 'second span'], 15)).toBe('"first span"…');
    expect(previewVerbatim(['first span', 'second span'], 13)).toBe('"first span"…');
  });

  it('a cut that falls in the second span keeps the first whole', () => {
    expect(previewVerbatim(['first span', 'second span'], 22)).toBe('"first span" ... "se"…');
  });

  it('never exceeds maxChars, and counts code points so an emoji is not split', () => {
    const out = previewVerbatim(['\u{1F600}'.repeat(10)], 6);
    expect(Array.from(out).length).toBeLessThanOrEqual(6);
    expect(out).toBe('"\u{1F600}\u{1F600}\u{1F600}"…');
    for (const n of [1, 2, 3, 5, 8, 13, 20]) {
      expect(Array.from(previewVerbatim(['first span', 'second span'], n)).length, String(n)).toBeLessThanOrEqual(n);
    }
  });

  it('is empty for no spans, and for undefined', () => {
    expect(previewVerbatim([], 10)).toBe('');
    expect(previewVerbatim(undefined, 10)).toBe('');
    expect(previewVerbatim(['', ' '], 10)).toBe('');
  });

  it('handles a budget too small for any quote', () => {
    expect(previewVerbatim('abcdef', 1)).toBe('…');
    expect(previewVerbatim('abcdef', 0)).toBe('');
  });
});

describe('comparisonText (matching only)', () => {
  it('joins the non-blank spans with ONE space, in order', () => {
    expect(comparisonText(['First span.', 'Second span.', ''])).toBe('First span. Second span.');
    expect(comparisonText('One span.')).toBe('One span.');
    expect(comparisonText(['', '  '])).toBe('');
    expect(comparisonText([])).toBe('');
    expect(comparisonText(undefined)).toBe('');
  });

  it('keeps a span as written, like the evidence-union twins (only a blank span is dropped)', () => {
    expect(comparisonText([' a ', 'b'])).toBe(' a  b');
  });

  it('differs from the display form: no quotes, no ellipsis', () => {
    for (const { name, v } of CASES) {
      expect(comparisonText(v), name).not.toContain('"');
      expect(comparisonText(v), name).not.toContain(' ... ');
    }
  });
});
