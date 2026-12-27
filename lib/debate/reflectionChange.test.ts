// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readReflectionChange, reflectionEditKind, reflectionMismatches, reflectionNodeHistory } from './reflectionChange.js';
import type { PovNode } from './taxonomyTypes.js';

describe('readReflectionChange (t/3552)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { warn.mockRestore(); });

  it('reads all four fields', () => {
    expect(readReflectionChange({
      change_kind: 'add_condition',
      strength: 'partly_wrong',
      strength_reason: ' AN-4 held against it ',
      scope_changes: { removed: [{ entry: 'all deployments', defeated_by: 'AN-4' }], added: [{ entry: 'high-risk ones' }] },
    }, 'safetyist saf-1')).toEqual({
      change_kind: 'add_condition',
      strength: 'partly_wrong',
      strength_reason: 'AN-4 held against it',
      scope_changes: { removed: [{ entry: 'all deployments', defeated_by: 'AN-4' }], added: [{ entry: 'high-risk ones' }] },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('accepts spaces, hyphens and capitals', () => {
    expect(readReflectionChange({ change_kind: 'More general', strength: 'slightly-improve' }, 'x'))
      .toEqual({ change_kind: 'more_general', strength: 'slightly_improve' });
  });

  it('gives nothing, without a warning, for an edit saved before the fields existed', () => {
    expect(readReflectionChange({ edit_type: 'revise', proposed_label: 'L' }, 'x')).toEqual({});
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves an unknown kind or strength out and warns', () => {
    expect(readReflectionChange({ change_kind: 'rewrite', strength: 3 }, 'safetyist saf-1')).toEqual({});
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('safetyist saf-1');
  });

  it('keeps the readable scope entries and warns about the rest', () => {
    expect(readReflectionChange({ scope_changes: { added: [{ entry: 'audits', shown_by: 'AN-3' }, { part: 'x' }, 'y'] } }, 'x'))
      .toEqual({ scope_changes: { removed: [], added: [{ entry: 'audits', shown_by: 'AN-3' }] } });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps empty lists, but drops the field when either list cannot be read', () => {
    expect(readReflectionChange({ scope_changes: { removed: [], added: [] } }, 'x')).toEqual({ scope_changes: { removed: [], added: [] } });
    expect(readReflectionChange({ scope_changes: { removed: [{}], added: [] } }, 'x')).toEqual({});
    expect(readReflectionChange({ scope_changes: [{ entry: 'audits' }] }, 'x')).toEqual({});
    expect(readReflectionChange({ scope_changes: 'audits' }, 'x')).toEqual({});
  });
});

describe('t/3552: deriving and checking the change fields', () => {
  it('maps change_kind to the disposition and edit type the flow already uses', () => {
    expect(reflectionEditKind('new_item')).toEqual({ disposition: 'propose_new' });
    expect(reflectionEditKind('add_condition')).toEqual({ disposition: 'edit_existing', edit_type: 'qualify' });
    expect(reflectionEditKind('retire')).toEqual({ disposition: 'edit_existing', edit_type: 'deprecate' });
    for (const kind of ['more_specific', 'more_general', 'reword'] as const) {
      expect(reflectionEditKind(kind)).toEqual({ disposition: 'edit_existing', edit_type: 'revise' });
    }
  });

  it('reports fields that disagree, and says nothing when a strength is not stated', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const [general, silent, reword] = reflectionMismatches([
      { change_kind: 'more_general', scope_changes: { removed: [{ entry: 'x' }], added: [] } },
      { change_kind: 'retire' },
      { change_kind: 'reword', strength: 'wrong' },
    ], 'test');
    expect(general).toHaveLength(1);
    expect(silent).toEqual([]);
    expect(reword).toHaveLength(1);
  });

  it('reports a new node that assumes a node the same reflection retires', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = reflectionMismatches([
      { change_kind: 'retire', strength: 'wrong', node_id: 'saf-beliefs-002' },
      { change_kind: 'new_item', proposed_edges: [{ edge_type: 'ASSUMES', target_node_id: 'saf-beliefs-002' }] },
    ], 'test');
    expect(result[0]).toEqual([]);
    expect(result[1]).toHaveLength(1);
  });

  it('gives the two newest earlier wordings and counts use and challenge, not holding', () => {
    const node = {
      id: 'saf-beliefs-002', description: 'now',
      description_history: [
        { date: '2026-01-01', value: 'b', previous: 'a', source: 'batch_audit' },
        { date: '2026-03-01', value: 'now', previous: 'c', source: 'debate_reflection', debate_id: 'd1' },
        { date: '2026-02-01', value: 'c', previous: 'b', source: 'interactive' },
      ],
      graph_attributes: { debate_tested: { record: [
        { debate_id: 'd1', date: '2026-04-01', verdict: 'held', strongest_attack_encountered: { strength: 0.9 } },
        { debate_id: 'd2', date: '2026-04-02', verdict: 'cited' },
      ] } },
    } as unknown as PovNode;
    const history = reflectionNodeHistory(node, new Date('2026-05-01'), () => 'Political ads');
    expect(history.earlier_wordings).toEqual([
      { date: '2026-03-01', description: 'c', debate_title: 'Political ads' },
      { date: '2026-02-01', description: 'b' },
    ]);
    expect(history.record).toEqual({ used: 2, challenged: 1 });
    expect(reflectionNodeHistory({ id: 'x', description: 'y' } as PovNode, new Date())).toEqual({});
  });
});
