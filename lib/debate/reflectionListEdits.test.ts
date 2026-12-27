// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import {
  applyReflectionOperations, readReflectionOperations, removalEvidence, removalRefusal,
  type ReflectionOperation, type RemovalEvidence,
} from './reflectionListEdits.js';

const TEXT = 'A Belief within safetyist discourse that thresholds need testable triggers.\n'
  + 'Encompasses: shutdown thresholds, audit triggers (annual, ad hoc), and community vetoes.\n'
  + 'Excludes: voluntary codes, market pressure.';

const evidence: RemovalEvidence = {
  nodeId: 'saf-intentions-164',
  claims: [
    { id: 'AN-1', text: 'weak claim', taxonomy_refs: ['saf-intentions-164'], computed_strength: 0.2 },
    { id: 'AN-2', text: 'strong claim', taxonomy_refs: ['saf-intentions-164'], computed_strength: 0.9 },
    { id: 'AN-3', text: 'The attack I conceded', taxonomy_refs: [], computed_strength: 0.9 },
    { id: 'AN-4', text: 'conceded-against claim', taxonomy_refs: ['saf-intentions-164'], computed_strength: 0.8 },
    { id: 'AN-5', text: 'other node claim', taxonomy_refs: ['saf-beliefs-001'], computed_strength: 0.1 },
  ],
  edges: [{ type: 'attacks', source: 'AN-3', target: 'AN-4' }],
  concededTexts: ['the attack  i conceded'],
};

const apply = (ops: ReflectionOperation[], line1: 'review' | 'note' = 'review') => applyReflectionOperations(TEXT, ops, evidence, line1);
const remove = (entry: string, claim_id = 'AN-1', list: 'Encompasses' | 'Excludes' = 'Encompasses'): ReflectionOperation =>
  ({ op: 'remove_entry', list, entry, claim_id, how: 'defeated' });

describe('removalRefusal (t/3555)', () => {
  it('allows a defeated claim, and one whose attacker the debater conceded', () => {
    expect(removalRefusal('AN-1', evidence)).toBeNull();
    expect(removalRefusal('AN-4', evidence)).toBeNull();
  });

  it('refuses a claim that stood, one that used another node, and one that is not there', () => {
    expect(removalRefusal('AN-2', evidence)).toMatch(/neither defeated nor conceded/);
    expect(removalRefusal('AN-5', evidence)).toMatch(/did not use/);
    expect(removalRefusal('', evidence)).toMatch(/not in the debate/);
  });
});

describe('applyReflectionOperations (t/3555)', () => {
  it('changes nothing for no operations', () => {
    expect(apply([])).toMatchObject({ description: TEXT, needs_reviewer: false, applied: [], refused: [] });
  });

  it('appends an entry and leaves every other character alone; only that can be approved in bulk', () => {
    const r = apply([{ op: 'add_entry', list: 'Encompasses', text: 'spending limits.' }]);
    expect(r.description).toBe(TEXT.replace('community vetoes.', 'community vetoes, spending limits.'));
    expect(r.needs_reviewer).toBe(false);
  });

  it('removes a middle, a first and a last entry, and keeps a bracketed comma inside its entry', () => {
    expect(apply([remove('audit triggers (annual, ad hoc)')]).description)
      .toBe(TEXT.replace(', audit triggers (annual, ad hoc)', ''));
    expect(apply([remove('shutdown thresholds')]).description).toBe(TEXT.replace('shutdown thresholds, ', ''));
    expect(apply([remove('community vetoes')]).description).toBe(TEXT.replace(', and community vetoes', ''));
    expect(apply([remove('market pressure', 'AN-1', 'Excludes')]).needs_reviewer).toBe(true);
  });

  it('refuses an entry that does not match exactly, a removal the check fails, and the last entry', () => {
    const r = apply([remove('community veto'), remove('community vetoes', 'AN-2')]);
    expect(r.description).toBe(TEXT);
    expect(r.refused.map(x => x.reason)).toEqual([expect.stringMatching(/reads exactly/), expect.stringMatching(/neither defeated/)]);
    const last = apply([remove('voluntary codes', 'AN-1', 'Excludes'), remove('market pressure', 'AN-1', 'Excludes')]);
    expect(last.refused[0].reason).toMatch(/only Excludes entry/);
  });

  it('adds a condition to line 1 and leaves the lists alone', () => {
    const r = apply([{ op: 'add_condition', text: 'where the harm can be measured.', claim_id: 'AN-1' }]);
    expect(r.description).toBe(TEXT.replace('testable triggers.', 'testable triggers, where the harm can be measured.'));
    expect(r.needs_reviewer).toBe(true);
  });

  it('replaces line 1 under P1 and turns it into a note under P2', () => {
    const ops: ReflectionOperation[] = [{ op: 'change_line_1', new_line_1: 'A Belief within safetyist discourse that thresholds may be judged.', claim_id: 'AN-1' }];
    expect(apply(ops).description.split('\n')[0]).toBe('A Belief within safetyist discourse that thresholds may be judged.');
    expect(apply(ops).description.split('\n').slice(1)).toEqual(TEXT.split('\n').slice(1));
    const p2 = apply(ops, 'note');
    expect(p2).toMatchObject({ description: TEXT, applied: [], needs_reviewer: false });
    expect(p2.notes).toHaveLength(1);
  });

  it('keeps one-line descriptions on one line', () => {
    const oneLine = 'A Belief that x. Encompasses: a, b. Excludes: c, d.';
    const r = applyReflectionOperations(oneLine, [remove('b'), { op: 'add_entry', list: 'Excludes', text: 'e' }], evidence);
    expect(r.description).toBe('A Belief that x. Encompasses: a. Excludes: c, d, e.');
  });

  it('says why each refusal happened, matches an entry without folding, and leaves a retirement to a person', () => {
    const r = apply([remove('Community vetoes'), remove('community vetoes', 'AN-2'), { op: 'retire', claim_id: 'AN-1' }]);
    expect(r.refused.map(x => x.cause)).toEqual(['cannot_apply', 'removal_check']);
    expect(r).toMatchObject({ description: TEXT, retire: true, needs_reviewer: true });
    expect(apply([remove('market pressure.', 'AN-1', 'Excludes')]).refused).toEqual([]);
  });

  it('reads the evidence from a saved debate', () => {
    const session = {
      argument_network: { nodes: [], edges: [] },
      commitments: { sentinel: { asserted: [], conceded: ['x'], challenged: [] } },
    } as unknown as Parameters<typeof removalEvidence>[0];
    expect(removalEvidence(session, 'sentinel', 'n-1')).toMatchObject({ nodeId: 'n-1', concededTexts: ['x'] });
  });
});

describe('readReflectionOperations (t/3555)', () => {
  it('reads the five operations and hands back what it cannot read', () => {
    const { operations, unreadable } = readReflectionOperations([
      { op: 'add_entry', list: 'encompasses', text: 'a' },
      { op: 'remove_entry', list: 'Excludes', entry: 'b', claim_id: 'AN-1', how: 'defeated' },
      { op: 'add_condition', text: 'when c', claim_id: 'AN-1' },
      { op: 'change_line_1', new_line_1: 'd', claim_id: 'AN-1' },
      { op: 'retire', claim_id: 'AN-1' },
      { op: 'remove_entry', list: 'Excludes', entry: 'no claim', how: 'defeated' },
      { op: 'rewrite', text: 'e' },
      { op: 'add_entry', text: 'no list' },
    ]);
    expect(operations.map(o => o.op)).toEqual(['add_entry', 'remove_entry', 'add_condition', 'change_line_1', 'retire']);
    expect(unreadable).toHaveLength(3);
    expect(readReflectionOperations('text').unreadable).toEqual(['text']);
  });
});
