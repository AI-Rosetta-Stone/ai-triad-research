// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { evidenceOfDebate } from './evidenceOfDebate';

const stage = (facts: unknown[], keyPoints: unknown[], raw?: string) => [{ stage: 'evidence', raw_response: raw, work_product: { facts, keyPoints } }];

const debate = {
  transcript: [
    { id: 'o', speaker: 'prometheus' },
    { id: 'a', speaker: 'sentinel' },
    { id: 'b', speaker: 'cassandra' },
  ],
  doc_meta: { d1: { title: 'Frontier AI Auditing', resolved_url: 'https://x.org/a' } },
  diagnostics: {
    entries: {
      a: { stage_diagnostics: stage(
        [{ claim: 'F1', doc_id: 'd1', specificity: 'precise', doc_position: 'supports' }, { claim: 'F2', doc_id: 'd2', specificity: 'weird' }],
        [{ point: 'K1', doc_id: 'd1', stance: 'strongly_aligned', pov: 'safetyist' }],
      ) },
      b: { stage_diagnostics: stage([{ claim: 'F3', doc_id: 'd1' }], []) },
      o: { stage_diagnostics: [{ stage: 'plan', work_product: {} }] },
    },
  },
};

describe('evidenceOfDebate', () => {
  it('counts agree: total equals the item rows and the sum of per-statement counts', () => {
    const e = evidenceOfDebate(debate);
    expect(e.total).toBe(4);
    expect(e.items).toHaveLength(4);
    expect([...e.byEntry.values()].reduce((n, l) => n + l.length, 0)).toBe(e.total);
  });

  it('orders by statement, facts before key points', () => {
    expect(evidenceOfDebate(debate).items.map(i => i.text)).toEqual(['F1', 'F2', 'K1', 'F3']);
  });

  it('has no entry for a statement with no evidence stage (an opening)', () => {
    expect(evidenceOfDebate(debate).byEntry.has('o')).toBe(false);
  });

  it('gives no items for a debate with no evidence stage, missing diagnostics or null', () => {
    expect(evidenceOfDebate({ transcript: debate.transcript }).total).toBe(0);
    expect(evidenceOfDebate(null).total).toBe(0);
    expect(evidenceOfDebate({ transcript: debate.transcript, diagnostics: { entries: { a: { stage_diagnostics: [{ stage: 'plan' }] } } } }).total).toBe(0);
  });

  it('keeps quality as stored, including an unknown value, and the stance camp', () => {
    const [f1, f2, k1] = evidenceOfDebate(debate).items;
    expect([f1.quality, f1.docPosition]).toEqual(['precise', 'supports']);
    expect(f2.quality).toBe('weird');
    expect([k1.quality, k1.pov]).toEqual(['strongly_aligned', 'safetyist']);
  });

  it('resolves a title and URL from doc_meta; a document with none falls back to its id, no URL', () => {
    const [f1, f2] = evidenceOfDebate(debate).items;
    expect(f1.doc).toMatchObject({ title: 'Frontier AI Auditing', url: 'https://x.org/a' });
    expect(f2.doc).toMatchObject({ docId: 'd2', title: 'd2', idLike: true, url: null });
  });

  it('keeps an item that names no document, with doc null; skips items with no text', () => {
    const e = evidenceOfDebate({ transcript: [{ id: 'a', speaker: 's' }], diagnostics: { entries: { a: { stage_diagnostics: stage([{ claim: 'X' }, { doc_id: 'd1' }, null], [{ point: ' ' }]) } } } });
    expect(e.items.map(i => [i.text, i.doc])).toEqual([['X', null]]);
  });
});
