// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1226 (CL p/215#8): the harvest fallbacks are saved into the conflict, so they are plain text, never quoted: the label is
// the first non-empty span cut at 60 code points ('…' only if cut); the description is the spans joined by ' ... '. A single
// string is exactly what it was on main; no spans falls back to the point.

import { describe, it, expect } from 'vitest';
import { harvestFallbackDescription, harvestFallbackLabel } from './harvestVerbatimText';

const POINT = 'Who should hold the model weights';

describe('harvest fallback text from a verbatim (t/1226)', () => {
  it('a string verbatim is exactly the string, with no quotes, in both the label and the description', () => {
    expect(harvestFallbackDescription({ point: POINT, verbatim: 'open weights help audit' })).toBe('open weights help audit');
    expect(harvestFallbackLabel({ point: POINT, verbatim: 'open weights help audit' })).toBe('open weights help audit');
  });

  it('two spans: the description is "a ... b", never comma-joined or quoted', () => {
    const d = harvestFallbackDescription({ point: POINT, verbatim: ['a', 'b'] });
    expect(d).toBe('a ... b');
    expect(d).not.toContain(',');
    expect(d).not.toContain('"');
  });

  it('blank spans are dropped from the description', () => {
    expect(harvestFallbackDescription({ point: POINT, verbatim: ['a', '  ', 'b'] })).toBe('a ... b');
  });

  it('the label is the FIRST non-empty span, not the joined text', () => {
    expect(harvestFallbackLabel({ point: POINT, verbatim: ['  ', 'first span', 'second span'] })).toBe('first span');
  });

  it('a long first span is cut at 60 code points with an ellipsis; a span of exactly 60 is not', () => {
    const exactly60 = 'x'.repeat(60);
    expect(harvestFallbackLabel({ point: POINT, verbatim: exactly60 })).toBe(exactly60);
    const label = harvestFallbackLabel({ point: POINT, verbatim: 'y'.repeat(80) });
    expect(label).toBe(`${'y'.repeat(60)}…`);
  });

  it('the cut never splits a surrogate pair', () => {
    const label = harvestFallbackLabel({ point: POINT, verbatim: '😀'.repeat(70) });
    expect(label).toBe(`${'😀'.repeat(60)}…`);
  });

  it('no spans (missing, empty, blank) falls back to the point', () => {
    for (const verbatim of [undefined, '', [], ['  ']] as const) {
      expect(harvestFallbackDescription({ point: POINT, verbatim })).toBe(POINT);
      expect(harvestFallbackLabel({ point: POINT, verbatim })).toBe(POINT);
    }
  });
});
