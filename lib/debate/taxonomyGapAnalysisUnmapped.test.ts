// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (tests first): the gap analysis's unmapped arguments on the AI topic, pinned before the camps come from the topic.
// A node with no taxonomy refs is unmapped; its gap type is cross_cutting when its text names another camp's id prefix
// (acc-, saf-, skp-; case-insensitive), else novel_argument up to turn 2 and refinement_needed after.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { computeTaxonomyGapAnalysis } from './taxonomyGapAnalysis.js';
import type { ArgumentNetworkNode } from './types.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the gap analysis takes the topic's camps (condition 1)
const an = (id: string, speaker: string, text: string, turn = 1, refs: string[] = []): ArgumentNetworkNode =>
  ({ id, text, speaker, source_entry_id: `e-${id}`, taxonomy_refs: refs.map(node_id => ({ node_id })), turn_number: turn } as unknown as ArgumentNetworkNode);

const unmapped = (nodes: ArgumentNetworkNode[]) => computeTaxonomyGapAnalysis([], nodes, {}, [], BUILTIN_AI_CONTEXT).unmapped_arguments;
const gap = (speaker: string, text: string, turn = 1) => unmapped([an('n1', speaker, text, turn)])[0]?.gap_type;

afterEach(() => clearGlobalRecorder());

describe('computeTaxonomyGapAnalysis unmapped arguments on the AI topic (t/2778 pins)', () => {
  it('lists a node with no refs with its id, text, speaker and gap type; skips system, document and a node with refs', () => {
    const out = unmapped([
      an('s1', 'system', 'x'), an('d1', 'document', 'x'), an('r1', 'safetyist', 'x', 1, ['saf-beliefs-001']),
      an('a1', 'accelerationist', 'Open weights speed progress', 1),
    ]);
    expect(out).toEqual([{ an_node_id: 'a1', text: 'Open weights speed progress', speaker: 'accelerationist', gap_type: 'novel_argument' }]);
  });

  it('truncates the text to 200 characters with an ellipsis', () => {
    const [u] = unmapped([an('a1', 'accelerationist', 'w'.repeat(201))]);
    expect(u.text).toBe('w'.repeat(197) + '...');
    expect(unmapped([an('a1', 'accelerationist', 'w'.repeat(200))])[0].text).toBe('w'.repeat(200));
  });

  it('is cross_cutting when the text names another camp prefix, for each camp', () => {
    expect(gap('accelerationist', 'as saf-beliefs-001 says')).toBe('cross_cutting');
    expect(gap('accelerationist', 'see skp-desires-002')).toBe('cross_cutting');
    expect(gap('safetyist', 'see acc-intentions-003')).toBe('cross_cutting');
    expect(gap('safetyist', 'see skp-')).toBe('cross_cutting');
    expect(gap('skeptic', 'see acc-')).toBe('cross_cutting');
    expect(gap('skeptic', 'see saf-')).toBe('cross_cutting');
  });

  it('is not cross_cutting for the speaker\'s own prefix', () => {
    expect(gap('accelerationist', 'see acc-beliefs-001')).toBe('novel_argument');
    expect(gap('safetyist', 'see saf-beliefs-001')).toBe('novel_argument');
    expect(gap('skeptic', 'see skp-beliefs-001')).toBe('novel_argument');
  });

  it('matches the prefix case-insensitively', () => {
    expect(gap('accelerationist', 'See SAF-Beliefs-001')).toBe('cross_cutting');
  });

  it('the legacy aliases map to their camps', () => {
    expect(gap('prometheus', 'see acc-')).toBe('novel_argument');
    expect(gap('prometheus', 'see saf-')).toBe('cross_cutting');
    expect(gap('sentinel', 'see saf-')).toBe('novel_argument');
    expect(gap('sentinel', 'see skp-')).toBe('cross_cutting');
    expect(gap('cassandra', 'see skp-')).toBe('novel_argument');
    expect(gap('cassandra', 'see acc-')).toBe('cross_cutting');
  });

  it('a speaker that is no camp treats every AI prefix as another camp\'s', () => {
    expect(gap('grower', 'see acc-')).toBe('cross_cutting');
    expect(gap('grower', 'see saf-')).toBe('cross_cutting');
    expect(gap('grower', 'see skp-')).toBe('cross_cutting');
    expect(gap('grower', 'see grw-beliefs-001')).toBe('novel_argument');
  });

  it('with no other-camp prefix: novel_argument up to turn 2, refinement_needed after', () => {
    expect(gap('safetyist', 'plain', 2)).toBe('novel_argument');
    expect(gap('safetyist', 'plain', 3)).toBe('refinement_needed');
  });

  it('records no WARN for AI camp speakers, aliases, system and document', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    unmapped([an('a', 'accelerationist', 'x'), an('p', 'prometheus', 'x'), an('s', 'system', 'x'), an('d', 'document', 'x')]);
    expect(record.mock.calls.filter(c => c[0].level === 'warn')).toEqual([]);
  });
});
