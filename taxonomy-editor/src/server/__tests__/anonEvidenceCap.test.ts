// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1440: the size cap on an ANONYMOUS evidence response (items, spans, text length, serialized ceiling).
import { describe, it, expect } from 'vitest';
import {
  capAnonymousEvidence, ANON_MAX_ITEMS, ANON_MAX_SPANS_PER_ITEM, ANON_MAX_TEXT_CHARS, ANON_MAX_RESPONSE_BYTES,
} from '../routes/anonEvidenceCap.js';
import type { DocumentEvidence, EvidenceItem, EvidenceSpan } from '../../../../lib/claims/documentEvidenceTypes.js';

const span = (n: number, len = 50): EvidenceSpan => ({ segmentId: `s${n}`, start: n, end: n + len, text: 'x'.repeat(len), textSha256: `h${n}` });
const item = (n: number, over: Partial<EvidenceItem> = {}): EvidenceItem => ({
  id: `d@k#${n}`, kind: 'claim', text: `claim ${n}`, status: 'accepted', spans: [span(n)], nodeLink: null, otherNodeLinks: [], ...over,
});
const evidence = (items: EvidenceItem[]): DocumentEvidence => ({ docId: 'd', format: 'claims', runId: 'r', stanceShipped: false, items });

describe('capAnonymousEvidence', () => {
  it('a small document passes through unchanged and reports no cut', () => {
    const e = evidence([item(1), item(2)]);
    const r = capAnonymousEvidence(e);
    expect(r.evidence).toEqual(e);
    expect(r).toMatchObject({ droppedItems: 0, droppedSpans: 0, textsCut: 0 });
    expect(JSON.parse(r.body)).toEqual(e);
  });

  it('span text over 300 characters is cut to 300 and marked truncated; a 300-character span is whole and unmarked', () => {
    expect(ANON_MAX_TEXT_CHARS).toBe(300);
    const r = capAnonymousEvidence(evidence([item(1, { spans: [span(1, 300), span(2, 301)] })]));
    const [exact, over] = r.evidence.items[0].spans;
    expect(exact.text).toHaveLength(300);
    expect(exact.truncated).toBeUndefined();
    expect(over.text).toHaveLength(300);
    expect(over.truncated).toBe(true);
    expect(over.textSha256).toBe('h2'); // the hash stays that of the FULL passage
    expect(r.textsCut).toBe(1);
  });

  it('displayText counts toward the 256 KB ceiling: the same items drop more trailing items when their spans carry displayText (t/1778, TaxonomyServer p/76#61)', () => {
    const items = (withDisplay: boolean): EvidenceItem[] =>
      Array.from({ length: 150 }, (_, i) => item(i, {
        text: 'p'.repeat(600),
        spans: Array.from({ length: 4 }, (_, k) => ({ ...span(i * 10 + k, 50), ...(withDisplay ? { displayEnd: i * 10 + k + 300, displayText: 'y'.repeat(300) } : {}) })),
      }));
    const plain = capAnonymousEvidence(evidence(items(false)));
    const shown = capAnonymousEvidence(evidence(items(true)));
    expect(Buffer.byteLength(plain.body, 'utf8')).toBeLessThanOrEqual(ANON_MAX_RESPONSE_BYTES);
    expect(Buffer.byteLength(shown.body, 'utf8')).toBeLessThanOrEqual(ANON_MAX_RESPONSE_BYTES);
    expect(shown.evidence.items.length).toBeLessThan(plain.evidence.items.length);
    expect(shown.droppedItems).toBe(150 - shown.evidence.items.length);
  });

  it('displayText is capped like text, and a span whose text fits but whose displayText does not is still marked truncated (t/1778)', () => {
    const withDisplay = (len: number, displayLen: number): EvidenceSpan => ({ ...span(1, len), displayEnd: 1 + displayLen, displayText: 'y'.repeat(displayLen) });
    const r = capAnonymousEvidence(evidence([item(1, { spans: [withDisplay(50, 300), withDisplay(50, 301), withDisplay(301, 400)] })]));
    const [fits, displayOver, bothOver] = r.evidence.items[0].spans;
    expect(fits.displayText).toHaveLength(300);
    expect(fits.truncated).toBeUndefined();
    expect(displayOver.text).toHaveLength(50); // the stored text was short enough
    expect(displayOver.displayText).toHaveLength(300);
    expect(displayOver.truncated).toBe(true);
    expect(displayOver.displayEnd).toBe(302); // the numbers are not changed, only the text is cut
    expect(bothOver.text).toHaveLength(300);
    expect(bothOver.displayText).toHaveLength(300);
    expect(bothOver.truncated).toBe(true);
    expect(r.textsCut).toBe(3); // 1 + 2
  });

  it('an item keeps at most 4 spans', () => {
    expect(ANON_MAX_SPANS_PER_ITEM).toBe(4);
    const r = capAnonymousEvidence(evidence([item(1, { spans: [1, 2, 3, 4, 5, 6].map((n) => span(n)) })]));
    expect(r.evidence.items[0].spans.map((s) => s.segmentId)).toEqual(['s1', 's2', 's3', 's4']);
    expect(r.droppedSpans).toBe(2);
  });

  it('a document keeps at most 150 items, the first ones', () => {
    expect(ANON_MAX_ITEMS).toBe(150);
    const r = capAnonymousEvidence(evidence(Array.from({ length: 151 }, (_, i) => item(i))));
    expect(r.evidence.items).toHaveLength(150);
    expect(r.evidence.items[0].id).toBe('d@k#0');
    expect(r.droppedItems).toBe(1);
  });

  it('legacy passages are cut the same way: a long verbatim string, verbatim spans (4 at most) and the excerpt context', () => {
    const long = 'v'.repeat(500);
    const r = capAnonymousEvidence(evidence([
      item(1, { kind: 'key_point', spans: [], legacyPassage: { verbatim: long, excerptContext: long } }),
      item(2, { kind: 'key_point', spans: [], legacyPassage: { verbatim: [long, 'b', 'c', 'd', 'e'], excerptContext: null } }),
    ]));
    const [a, b] = r.evidence.items;
    expect(a.legacyPassage?.verbatim).toHaveLength(300);
    expect(a.legacyPassage?.excerptContext).toHaveLength(300);
    expect((b.legacyPassage?.verbatim as string[])).toHaveLength(4);
    expect((b.legacyPassage?.verbatim as string[])[0]).toHaveLength(300);
    expect(b.legacyPassage?.excerptContext).toBeNull();
    expect(r.textsCut).toBe(3);
  });

  it('the serialized body never exceeds 256 KB: trailing items are dropped until it fits', () => {
    expect(ANON_MAX_RESPONSE_BYTES).toBe(256 * 1024);
    // 150 items each carrying a ~4 KB proposition text: about 600 KB before the ceiling
    const fat = Array.from({ length: 150 }, (_, i) => item(i, { text: 'p'.repeat(4000) }));
    const r = capAnonymousEvidence(evidence(fat));
    expect(Buffer.byteLength(r.body, 'utf8')).toBeLessThanOrEqual(ANON_MAX_RESPONSE_BYTES);
    expect(r.evidence.items.length).toBeLessThan(150);
    expect(r.evidence.items.length).toBeGreaterThan(0);
    expect(r.droppedItems).toBe(150 - r.evidence.items.length);
    expect(r.evidence.items[0].id).toBe('d@k#0'); // the front of the document is what stays
    expect(JSON.parse(r.body).items).toHaveLength(r.evidence.items.length);
  });

  it('does not mutate its input', () => {
    const e = evidence([item(1, { spans: [span(1, 500)] })]);
    const before = JSON.stringify(e);
    capAnonymousEvidence(e);
    expect(JSON.stringify(e)).toBe(before);
  });
});
