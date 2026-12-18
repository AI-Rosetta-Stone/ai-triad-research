// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2614 (t/2611, Design spec t/2611#2): the claim sentences of a statement. `buildClaimModel` turns lib's claimSentences result into the numbered list the card
// shows (mapped claims first, in claim order, then the ones not located) and the sentence spans to tint; `remarkClaimSentences` wraps each span in the rendered
// Markdown (a tinted `span`) and puts a numbered marker (`claim-mark`) after its last paragraph piece. Presentational: no data is added or stored.

import { visit } from 'unist-util-visit';
import type { Root, Paragraph, Text, PhrasingContent } from 'mdast';
import type { Plugin } from 'unified';
import { claimSentences, splitSentences } from '@lib/debate/claimSentences';

export const CLAIM_SENTENCE_NODE = 'claimSentence';
export const CLAIM_SENTENCE_CLASS = 'claim-sent';
export const CLAIM_MARK_TAG = 'claim-mark';

export interface ClaimItem {
  /** The claim's number in the list (mapped claims only); null for one that is not located in the text. */
  n: number | null;
  text: string;
  kind: 'exact' | 'fuzzy' | null;
}
export interface ClaimSpan { start: number; end: number; numbers: number[] }
export interface ClaimModel {
  items: ClaimItem[];
  spans: ClaimSpan[];
  /** False when the text shown is not the statement the claims were written for (the Brief): nothing is located, so nothing is tinted or numbered. */
  located: boolean;
}

/** The saved claims of a statement as plain strings (the `my_claims` metadata, empty when there are none). */
export function claimTextsOf(metadata: Record<string, unknown> | undefined): string[] {
  const raw = metadata?.my_claims;
  if (!Array.isArray(raw)) return [];
  return raw.map(c => (typeof c === 'string' ? c : (c as { claim?: unknown } | null)?.claim)).filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
}

/** `source` is the exact Markdown the card renders (so the offsets line up with the rendered nodes); `located` is false when it is not the statement itself. */
export function buildClaimModel(source: string, claims: readonly string[], located: boolean): ClaimModel {
  if (claims.length === 0) return { items: [], spans: [], located };
  if (!located) return { items: claims.map(text => ({ n: null, text, kind: null })), spans: [], located: false };
  const res = claimSentences(source, claims);
  const matchOf = new Map(res.matches.map(m => [m.claimIndex, m]));
  const mapped = claims.map((_, i) => i).filter(i => matchOf.has(i));
  const numberOf = new Map(mapped.map((claimIndex, k) => [claimIndex, k + 1]));
  const items: ClaimItem[] = [
    ...mapped.map(i => ({ n: numberOf.get(i) as number, text: claims[i], kind: (matchOf.get(i) as { kind: 'exact' | 'fuzzy' }).kind })),
    ...claims.map((text, i) => ({ text, i })).filter(c => !matchOf.has(c.i)).map(c => ({ n: null, text: c.text, kind: null })),
  ];
  const sentences = splitSentences(source);
  const spans: ClaimSpan[] = res.sentenceIndex.map(si => ({
    start: sentences[si].start,
    end: sentences[si].end,
    numbers: res.matches.filter(m => m.sentenceIndex === si).map(m => numberOf.get(m.claimIndex) as number).sort((a, b) => a - b),
  }));
  return { items, spans, located: true };
}

const startOf = (n: PhrasingContent): number | null => n.position?.start.offset ?? null;
const endOf = (n: PhrasingContent): number | null => n.position?.end.offset ?? null;

/** Splits text nodes at the span boundaries that fall inside them (only where the node's value is its source, so the offsets are exact). */
function splitAtBoundaries(children: PhrasingContent[], cuts: number[]): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  for (const child of children) {
    const a = startOf(child); const b = endOf(child);
    if (child.type !== 'text' || a == null || b == null || b - a !== (child as Text).value.length) { out.push(child); continue; }
    const inside = cuts.filter(c => c > a && c < b).sort((x, y) => x - y);
    if (inside.length === 0) { out.push(child); continue; }
    let from = a;
    for (const at of [...inside, b]) {
      const value = (child as Text).value.slice(from - a, at - a);
      out.push({ type: 'text', value, position: { start: { line: child.position!.start.line, column: 0, offset: from }, end: { line: child.position!.end.line, column: 0, offset: at } } } as Text);
      from = at;
    }
  }
  return out;
}

function wrapParagraph(para: Paragraph, spans: ClaimSpan[]): void {
  const pStart = para.position?.start.offset; const pEnd = para.position?.end.offset;
  if (pStart == null || pEnd == null) return;
  const mine = spans.filter(s => s.start < pEnd && s.end > pStart);
  if (mine.length === 0) return;
  let children = splitAtBoundaries(para.children, mine.flatMap(s => [s.start, s.end]));
  for (const span of [...mine].sort((x, y) => y.start - x.start)) { // from the end, so earlier indexes stay valid
    const idx = children.map((c, i) => ({ s: startOf(c), i })).filter(c => c.s != null && c.s >= span.start && c.s < span.end).map(c => c.i);
    if (idx.length === 0) continue;
    const first = idx[0]; const last = idx[idx.length - 1];
    const group = children.slice(first, last + 1);
    const wrapped = { type: CLAIM_SENTENCE_NODE, data: { hName: 'span', hProperties: { className: CLAIM_SENTENCE_CLASS } }, children: group } as unknown as PhrasingContent;
    const next: PhrasingContent[] = [wrapped];
    if (span.end <= pEnd) next.push({ type: 'claimMark', data: { hName: CLAIM_MARK_TAG, hProperties: { dataClaims: span.numbers.join(',') } }, children: [] } as unknown as PhrasingContent);
    children = [...children.slice(0, first), ...next, ...children.slice(last + 1)];
  }
  para.children = children;
}

/** Runs first in the debate pipeline (the other plugins replace text nodes and lose their positions). */
export const remarkClaimSentences: Plugin<[{ spans: ClaimSpan[] }], Root> = (opts) => (tree) => {
  const spans = opts?.spans ?? [];
  if (spans.length === 0) return;
  visit(tree, 'paragraph', (node) => { wrapParagraph(node as Paragraph, spans); });
};
