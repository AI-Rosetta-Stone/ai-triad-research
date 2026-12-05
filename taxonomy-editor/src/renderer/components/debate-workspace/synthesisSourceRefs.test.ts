// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1200: which statements get a Sources link, and which nodes the drawer lists.

import { describe, it, expect } from 'vitest';
import type { TranscriptEntry } from '@lib/debate/types';
import { refsForStatement, MAX_SOURCE_NODES } from './synthesisSourceRefs';

const ref = (node_id: string, relevance_score?: number) => ({ node_id, relevance: `why ${node_id}`, ...(relevance_score === undefined ? {} : { relevance_score }) });
const entry = (id: string, taxonomy_refs: ReturnType<typeof ref>[]): TranscriptEntry => (
  { id, timestamp: '2026-01-01T00:00:00Z', type: 'statement', speaker: 'safetyist', content: 'c', taxonomy_refs } as TranscriptEntry
);

describe('refsForStatement', () => {
  it('sorts by relevance score, highest first; unscored refs follow in their own order', () => {
    const t = [entry('e1', [ref('a'), ref('b', 0.4), ref('c', 0.9), ref('d')])];
    expect(refsForStatement(t, 'e1')?.shown.map(r => r.node_id)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('caps the list at 5 and says how many more there are', () => {
    const t = [entry('e1', ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n, i) => ref(n, 1 - i / 10)))];
    const r = refsForStatement(t, 'e1');
    expect(MAX_SOURCE_NODES).toBe(5);
    expect(r?.shown.map(x => x.node_id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(r?.more).toBe(2);
  });

  it('collapses a node cited twice to one row', () => {
    const t = [entry('e1', [ref('a', 0.5), ref('a', 0.9), ref('b', 0.1)])];
    expect(refsForStatement(t, 'e1')?.shown.map(r => r.node_id)).toEqual(['a', 'b']);
    expect(refsForStatement(t, 'e1')?.more).toBe(0);
  });

  it('returns null, so no link shows, with no id, no transcript or an unknown entry', () => {
    const t = [entry('e1', [ref('a')]), entry('e2', [])];
    expect(refsForStatement(t, undefined)).toBeNull();
    expect(refsForStatement(t, '')).toBeNull();
    expect(refsForStatement(undefined, 'e1')).toBeNull();
    expect(refsForStatement(t, 'nope')).toBeNull();
  });

  it('a statement with no refs still opens (empty list, never null), so the drawer can say so', () => {
    const t = [entry('e2', [])];
    expect(refsForStatement(t, 'e2')).toMatchObject({ entryId: 'e2', shown: [], more: 0 });
    expect(refsForStatement(t, 'e2')?.statement.id).toBe('e2');
  });

  it('ignores a malformed ref (no node id) and an entry whose refs are missing', () => {
    const bad = { id: 'e3', timestamp: 't', type: 'statement', speaker: 's', content: 'c' } as unknown as TranscriptEntry;
    expect(refsForStatement([bad], 'e3')?.shown).toEqual([]);
    const t = [entry('e1', [{ node_id: '', relevance: 'x' } as never, ref('a')])];
    expect(refsForStatement(t, 'e1')?.shown.map(r => r.node_id)).toEqual(['a']);
  });
});
