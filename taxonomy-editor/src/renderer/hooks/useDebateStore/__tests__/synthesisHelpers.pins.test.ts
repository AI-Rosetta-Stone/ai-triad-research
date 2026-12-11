// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1880 (#6742 Quality survivors): pins the compression thresholds, the 120-character snippet cut, the engagement tie-break, the argument-map summary,
// the fact-check check-word filter and the verdict -> edge-type fallback in synthesisHelpers.ts, one assertion per mutated operator.

import { describe, it, expect } from 'vitest';
import {
  selectEntriesToCompress,
  fallbackCompressionSummary,
  rankByEngagement,
  argumentNetworkSummary,
  rankFactCheckTargets,
  verdictFallbackPoint,
  type ReferencedNode,
} from '../slices/synthesisHelpers';

const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'statement', speaker: 'system', content: `c${i}` }));
const debateOf = (n: number, summaryUpTo?: string) => ({
  transcript: entries(n),
  context_summaries: summaryUpTo ? [{ up_to_entry_id: summaryUpTo }] : undefined,
}) as never;

describe('selectEntriesToCompress thresholds (t/1880)', () => {
  it('returns null below 12 entries and a slice at exactly 12 (keeps the last 8)', () => {
    expect(selectEntriesToCompress(debateOf(11))).toBeNull();
    const at12 = selectEntriesToCompress(debateOf(12));
    expect(at12?.map((e) => e.id)).toEqual(['e0', 'e1', 'e2', 'e3']);
  });

  it('compresses from after the last summarised entry, and returns null (not undefined) when nothing is left', () => {
    // 20 entries, summary up to e5: start 6, end 12 -> e6..e11 (6 entries)
    expect(selectEntriesToCompress(debateOf(20, 'e5'))?.map((e) => e.id)).toEqual(['e6', 'e7', 'e8', 'e9', 'e10', 'e11']);
    // end 12 <= start 12 (summary up to e11): nothing to compress
    expect(selectEntriesToCompress(debateOf(20, 'e11'))).toBeNull();
    // end 12 < start 13 (summary up to e12)
    expect(selectEntriesToCompress(debateOf(20, 'e12'))).toBeNull();
  });

  it('needs at least 4 entries to bother: 3 gives null, 4 gives the slice', () => {
    // 20 entries, summary up to e8: start 9, end 12 -> 3 entries
    expect(selectEntriesToCompress(debateOf(20, 'e8'))).toBeNull();
    // summary up to e7: start 8, end 12 -> 4 entries
    expect(selectEntriesToCompress(debateOf(20, 'e7'))?.map((e) => e.id)).toEqual(['e8', 'e9', 'e10', 'e11']);
  });
});

describe('fallbackCompressionSummary snippet cut (t/1880)', () => {
  const summaryOf = (len: number) => fallbackCompressionSummary([{ id: 'x', type: 'statement', speaker: 'system', content: 'a'.repeat(len) }] as never);
  it('keeps 119 and 120 characters whole and cuts 121 to 120 plus an ellipsis', () => {
    expect(summaryOf(119)).toBe(`- System (statement): ${'a'.repeat(119)}`);
    expect(summaryOf(120)).toBe(`- System (statement): ${'a'.repeat(120)}`);
    expect(summaryOf(121)).toBe(`- System (statement): ${'a'.repeat(120)}...`);
  });
});

describe('rankByEngagement tie-break (t/1880)', () => {
  it('orders nodes with equal (zero) engagement by id', () => {
    const nodes = ['n3', 'n1', 'n2'].map((id) => ({ id, label: id, pov: 'accelerationist', category: 'Beliefs', description: '' })) as ReferencedNode[];
    rankByEngagement(nodes, { transcript: [], argument_network: undefined } as never);
    expect(nodes.map((n) => n.id)).toEqual(['n1', 'n2', 'n3']);
  });
});

describe('argumentNetworkSummary (t/1880)', () => {
  it('says there is no network for null and for an empty node list', () => {
    expect(argumentNetworkSummary(undefined)).toBe('(no argument network)');
    expect(argumentNetworkSummary({ nodes: [], edges: [] } as never)).toBe('(no argument network)');
  });

  it('counts attacks and supports on each node by target only, one line per node, exact text', () => {
    const an = {
      nodes: [
        { id: 'AN-1', speaker: 'safetyist', text: 'First' },
        { id: 'AN-2', speaker: 'skeptic', text: 'Second' },
        { id: 'AN-3', speaker: 'accelerationist', text: 'Third' },
      ],
      edges: [
        { source: 'AN-2', target: 'AN-1', type: 'attacks' },
        { source: 'AN-3', target: 'AN-1', type: 'attacks' },
        { source: 'AN-3', target: 'AN-1', type: 'supports' },
        { source: 'AN-1', target: 'AN-2', type: 'supports' },
        { source: 'AN-1', target: 'AN-3', type: 'rebuts' }, // neither attack nor support
      ],
    };
    expect(argumentNetworkSummary(an as never)).toBe([
      'AN-1 (safetyist): "First" [attacked 2x] [supported 1x]',
      'AN-2 (skeptic): "Second" [supported 1x]',
      'AN-3 (accelerationist): "Third"',
    ].join('\n'));
  });

  it('lists only the first 30 nodes', () => {
    const nodes = Array.from({ length: 31 }, (_, i) => ({ id: `N${i}`, speaker: 's', text: 't' }));
    const lines = argumentNetworkSummary({ nodes, edges: [] } as never).split('\n');
    expect(lines).toHaveLength(30);
    expect(lines[29]).toBe('N29 (s): "t"');
  });
});

describe('rankFactCheckTargets check words (t/1880)', () => {
  it('counts only selection words longer than 3 letters and sorts by overlap, best first', () => {
    const targets = [{ text: 'cat sat' }, { text: 'wolf wolf pack' }, { text: 'wolf' }];
    const ranked = rankFactCheckTargets(targets, 'cat sat wolf');
    // 'cat' and 'sat' are 3 letters: not check words. Only 'wolf' counts.
    expect(ranked.map((r) => [r.node.text, r.overlap])).toEqual([['wolf wolf pack', 2], ['wolf', 1], ['cat sat', 0]]);
  });

  it('counts a 4-letter word but not a 3-letter one at the boundary', () => {
    expect(rankFactCheckTargets([{ text: 'abc' }], 'abc')[0].overlap).toBe(0);
    expect(rankFactCheckTargets([{ text: 'abcd' }], 'abcd')[0].overlap).toBe(1);
  });
});

describe('verdictFallbackPoint verdict -> edge type (t/1880)', () => {
  it('attacks for disputed and false, supports for everything else', () => {
    expect(verdictFallbackPoint({ verdict: 'disputed' }).type).toBe('attacks');
    expect(verdictFallbackPoint({ verdict: 'false' }).type).toBe('attacks');
    expect(verdictFallbackPoint({ verdict: 'true' }).type).toBe('supports');
    expect(verdictFallbackPoint({ verdict: 'mixed' }).type).toBe('supports');
    expect(verdictFallbackPoint({ verdict: 'unverifiable' }).type).toBe('supports');
  });

  it('uses the explanation when present, else the verdict text', () => {
    expect(verdictFallbackPoint({ verdict: 'false', explanation: 'Because.' }).text).toBe('Because.');
    expect(verdictFallbackPoint({ verdict: 'false' }).text).toBe('Fact-check verdict: false');
  });
});
