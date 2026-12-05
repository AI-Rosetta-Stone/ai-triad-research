// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1226: an array verbatim is shown as separate quoted spans joined by ' ... ', cut on whole spans, never run together
// or comma-joined; a string verbatim prints quoted; no spans falls back to the point.

import { describe, it, expect } from 'vitest';
import { harvestFallbackDescription, harvestFallbackLabel } from './harvestVerbatimText';

const POINT = 'Who should hold the model weights';

describe('harvest fallback text from a verbatim (t/1226)', () => {
  it('an array verbatim: separate quoted spans joined by " ... "', () => {
    expect(harvestFallbackDescription({ point: POINT, verbatim: ['open weights help audit', 'closed weights limit misuse'] }))
      .toBe('"open weights help audit" ... "closed weights limit misuse"');
  });

  it('never comma-joins an array', () => {
    expect(harvestFallbackDescription({ point: POINT, verbatim: ['a', 'b'] })).not.toContain(',');
  });

  it('a string verbatim prints as one quoted span', () => {
    expect(harvestFallbackDescription({ point: POINT, verbatim: 'open weights help audit' })).toBe('"open weights help audit"');
  });

  it('the label is cut by previewVerbatim: a long array ends inside or between spans with the ellipsis outside the quote', () => {
    const label = harvestFallbackLabel({ point: POINT, verbatim: ['first span that is fairly long indeed', 'second span that does not fit at all here'] });
    expect(Array.from(label).length).toBeLessThanOrEqual(60);
    expect(label.startsWith('"first span that is fairly long indeed"')).toBe(true);
    expect(label.endsWith('…')).toBe(true);
    expect(label).not.toMatch(/ \.\.\. …$/);
  });

  it('no spans (missing, empty, blank) falls back to the point', () => {
    for (const verbatim of [undefined, '', [], ['  ']] as const) {
      expect(harvestFallbackDescription({ point: POINT, verbatim })).toBe(POINT);
      expect(harvestFallbackLabel({ point: POINT, verbatim })).toBe(POINT);
    }
  });
});
