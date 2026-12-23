// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (tests first): the situation-ref semantic match reads a situation's label, description and each AI camp's
// interpretation (a string, or a BDI object's summary), pinned before the camps come from the topic.

import { describe, it, expect } from 'vitest';
import { extractSituationDebateRefs } from './situationRefs.js';
import type { SituationNode } from './taxonomyTypes.js';
import type { TranscriptEntry } from './types.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the situation refs take the topic's camps (condition 1)
const turn = (id: string, content: string, refs: string[] = [], type = 'statement'): TranscriptEntry =>
  ({ id, type, speaker: 'safetyist', content, taxonomy_refs: refs.map(node_id => ({ node_id })) } as unknown as TranscriptEntry);
const sit = (interpretations: Record<string, unknown>): SituationNode =>
  ({ id: 'sit-001', label: 'Alpha', description: 'Beta', interpretations, linked_nodes: [], conflict_ids: [] } as unknown as SituationNode);
const words = 'orchards tariffs harvest pruning';
const match = (s: SituationNode, content = words) => extractSituationDebateRefs('d1', [turn('t1', content)], [s], BUILTIN_AI_CONTEXT).refs.get('sit-001');

describe('extractSituationDebateRefs interpretations on the AI topic (t/2778 pins)', () => {
  for (const key of ['accelerationist', 'safetyist', 'skeptic']) {
    it(`matches through the ${key} interpretation, as a string and as a BDI summary`, () => {
      expect(match(sit({ [key]: words }))).toEqual({ debate_id: 'd1', turns: ['t1'], match_type: 'semantic_match', relevance_score: 4 / 6 });
      expect(match(sit({ [key]: { summary: words, belief: 'b', desire: 'd', intention: 'i' } }))?.match_type).toBe('semantic_match');
    });
  }

  it('does not read an interpretation under a key that is not an AI camp', () => {
    expect(match(sit({ grower: words }))).toBeUndefined();
  });

  it('label and description alone still match, and a missing interpretations object is fine', () => {
    const s = { id: 'sit-001', label: 'orchards tariffs', description: 'harvest pruning', linked_nodes: [], conflict_ids: [] } as unknown as SituationNode;
    expect(match(s)?.relevance_score).toBe(1);
  });

  it('an explicit sit- citation is explicit_citation with score 0; with a semantic match too it is both', () => {
    const s = sit({});
    expect(extractSituationDebateRefs('d1', [turn('t1', 'nothing alike', ['sit-001'])], [s], BUILTIN_AI_CONTEXT).refs.get('sit-001'))
      .toEqual({ debate_id: 'd1', turns: ['t1'], match_type: 'explicit_citation', relevance_score: 0 });
    const both = extractSituationDebateRefs('d1', [turn('t1', 'alpha beta', ['sit-001'])], [s], BUILTIN_AI_CONTEXT);
    expect(both.refs.get('sit-001')?.match_type).toBe('both');
    expect(both.stats).toEqual({ situations_checked: 1, situations_matched: 1, explicit_citations: 0, semantic_matches: 0, both: 1 });
  });
});
