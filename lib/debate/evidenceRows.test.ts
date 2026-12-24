// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { evidenceRowsOf } from './evidenceRows.js';

describe('evidenceRowsOf', () => {
  it('gives facts with a claim, then key points with a point, in order', () => {
    const rows = evidenceRowsOf({ facts: [{ claim: 'A', doc_id: 'd1' }, { claim: '  ' }, { claim: 'B' }], keyPoints: [{ point: 'K' }, { point: '' }] });
    expect(rows.map(r => [r.kind, r.text])).toEqual([['fact', 'A'], ['fact', 'B'], ['keyPoint', 'K']]);
    expect(rows[0].raw.doc_id).toBe('d1');
  });

  it('ignores a missing or malformed work product and non-object items', () => {
    expect(evidenceRowsOf(null)).toEqual([]);
    expect(evidenceRowsOf('x')).toEqual([]);
    expect(evidenceRowsOf({ facts: 'no', keyPoints: [null, 3, { point: 'P' }] }).map(r => r.text)).toEqual(['P']);
  });
});
