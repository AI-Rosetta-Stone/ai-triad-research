// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1440 (Second Opinion's condition 2): a cap on the total size of an ANONYMOUS evidence response, so one document cannot be
// a megabyte download for anyone. Spans times span length is bounded: at most MAX_ITEMS items, MAX_SPANS spans per item and
// MAX_TEXT characters per span or legacy passage (150 x 4 x 300 = 180 KB of passage text), and a hard ceiling on the serialized
// body: if it is still larger, trailing items are dropped until it fits. The pure functions here never mutate their input.

import type { DocumentEvidence, EvidenceItem, EvidenceSpan } from '../../../../lib/claims/documentEvidenceTypes.js';

export const ANON_MAX_ITEMS = 150;
export const ANON_MAX_SPANS_PER_ITEM = 4;
export const ANON_MAX_TEXT_CHARS = 300;
export const ANON_MAX_RESPONSE_BYTES = 256 * 1024;

export interface AnonEvidenceCapResult {
  evidence: DocumentEvidence;
  /** Items dropped (over the item cap or the byte ceiling). */
  droppedItems: number;
  /** Spans dropped (over the per-item span cap). */
  droppedSpans: number;
  /** Texts cut to the character cap (spans and legacy passages). */
  textsCut: number;
  /** The serialized body, so the caller does not serialize twice. */
  body: string;
}

const cut = (s: string): { text: string; cut: boolean } => (s.length > ANON_MAX_TEXT_CHARS ? { text: s.slice(0, ANON_MAX_TEXT_CHARS), cut: true } : { text: s, cut: false });

function capText(s: string, counter: { cuts: number }): string { const c = cut(s); if (c.cut) counter.cuts++; return c.text; }

function capSpan(span: EvidenceSpan, counter: { cuts: number }): EvidenceSpan {
  const c = cut(span.text);
  // t/1778: displayText is the stored span extended to the end of its sentence (up to a paragraph), so it is capped like `text`, or the
  // cap would be a way round itself.
  const d = span.displayText === undefined ? undefined : cut(span.displayText);
  if (!c.cut && !d?.cut) return span;
  counter.cuts += (c.cut ? 1 : 0) + (d?.cut ? 1 : 0);
  return { ...span, text: c.text, ...(d ? { displayText: d.text } : {}), truncated: true };
}

function capVerbatim(v: string | string[], counter: { cuts: number }): string | string[] {
  if (typeof v === 'string') return capText(v, counter);
  return v.slice(0, ANON_MAX_SPANS_PER_ITEM).map((part) => capText(part, counter));
}

function capItem(item: EvidenceItem, counter: { cuts: number; spans: number }): EvidenceItem {
  const spans = item.spans.slice(0, ANON_MAX_SPANS_PER_ITEM).map((s) => capSpan(s, counter));
  counter.spans += item.spans.length - spans.length;
  const out: EvidenceItem = { ...item, spans };
  if (item.legacyPassage) {
    out.legacyPassage = {
      verbatim: item.legacyPassage.verbatim === null ? null : capVerbatim(item.legacyPassage.verbatim, counter),
      excerptContext: item.legacyPassage.excerptContext === null ? null : capText(item.legacyPassage.excerptContext, counter),
    };
  }
  return out;
}

export function capAnonymousEvidence(evidence: DocumentEvidence): AnonEvidenceCapResult {
  const counter = { cuts: 0, spans: 0 };
  const kept = evidence.items.slice(0, ANON_MAX_ITEMS).map((i) => capItem(i, counter));
  let items = kept;
  let body = JSON.stringify({ ...evidence, items });
  // The hard ceiling: drop trailing items until the serialized body fits (the envelope alone is a few hundred bytes).
  while (Buffer.byteLength(body, 'utf8') > ANON_MAX_RESPONSE_BYTES && items.length > 0) {
    items = items.slice(0, Math.floor(items.length * 0.8)); // 20% fewer each pass: a handful of serializations at most
    body = JSON.stringify({ ...evidence, items });
  }
  return { evidence: { ...evidence, items }, droppedItems: evidence.items.length - items.length, droppedSpans: counter.spans, textsCut: counter.cuts, body };
}
