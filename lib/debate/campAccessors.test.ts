// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 1: the camp accessors read a topic taxonomy and a legacy three-field taxonomy the same way, in declared order, and refuse an unknown camp.
import { describe, it, expect } from 'vitest';
import { allCampNodes, campEntries, campNodes, speakerCampNodes } from './campAccessors.js';
import { ActionableError } from './errors.js';

const n = (id: string) => ({ id, label: id });
const A = [n('acc-beliefs-001'), n('acc-desires-001')];
const S = [n('saf-beliefs-001')];
const K = [n('skp-beliefs-001'), n('skp-intentions-001'), n('skp-desires-001')];

const topicShape = { camps: { accelerationist: { nodes: A }, safetyist: { nodes: S }, skeptic: { nodes: K } } };
const legacyShape = { accelerationist: { nodes: A }, safetyist: { nodes: S }, skeptic: { nodes: K } };

describe('camp accessors (t/1967)', () => {
  it.each([['topic shape', topicShape], ['legacy shape', legacyShape]])('%s: campEntries lists the camps in declared order', (_name, tax) => {
    expect(campEntries(tax as never).map(c => [c.key, c.nodes.length])).toEqual([['accelerationist', 2], ['safetyist', 1], ['skeptic', 3]]);
  });

  it('both shapes give the same nodes in the same order (the built-in topic: accelerationist, safetyist, skeptic)', () => {
    const ids = (t: never) => allCampNodes(t).map(x => x.id);
    expect(ids(topicShape as never)).toEqual(ids(legacyShape as never));
    expect(ids(legacyShape as never)).toEqual(['acc-beliefs-001', 'acc-desires-001', 'saf-beliefs-001', 'skp-beliefs-001', 'skp-intentions-001', 'skp-desires-001']);
  });

  it('a topic with more than three camps, or other keys, is read as declared (no three anywhere)', () => {
    const four = { camps: { a: { nodes: [n('a-1')] }, b: { nodes: [n('b-1')] }, c: { nodes: [] }, d: { nodes: [n('d-1')] } } };
    expect(campEntries(four as never).map(c => c.key)).toEqual(['a', 'b', 'c', 'd']);
    expect(allCampNodes(four as never).map(x => x.id)).toEqual(['a-1', 'b-1', 'd-1']);
  });

  it('campNodes returns one camp and throws an ActionableError for a key the taxonomy does not have', () => {
    expect(campNodes(topicShape as never, 'safetyist').map(x => x.id)).toEqual(['saf-beliefs-001']);
    expect(campNodes(legacyShape as never, 'skeptic')).toHaveLength(3);
    for (const tax of [topicShape, legacyShape]) {
      let caught: unknown;
      try { campNodes(tax as never, 'nope'); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(ActionableError);
      expect((caught as ActionableError).problem).toContain('no camp "nope"');
    }
  });

  it('a partial legacy double (a camp field missing) lists only the camps it has: never an error, never an invented empty camp', () => {
    const partial = { safetyist: { nodes: S } };
    expect(campEntries(partial as never).map(c => c.key)).toEqual(['safetyist']);
  });

  it('a source with NO camps (neither shape, camps undefined, camps empty) throws instead of returning an empty list (PA t/1967#10)', () => {
    for (const bad of [{}, { camps: undefined }, { camps: {} }, { situations: { nodes: [] } }]) {
      expect(() => allCampNodes(bad as never)).toThrow(ActionableError);
      expect(() => campEntries(bad as never)).toThrow(/no camps/);
    }
  });

  it('camps undefined or null next to the legacy fields reads the legacy fields (the topic arm is not taken)', () => {
    for (const camps of [undefined, null]) {
      expect(allCampNodes({ ...legacyShape, camps } as never).map(x => x.id)).toEqual(allCampNodes(legacyShape as never).map(x => x.id));
    }
  });

  it('the unknown-key error names the missing key and every key the taxonomy has', () => {
    let message = '';
    try { campNodes(legacyShape as never, 'nope'); } catch (e) { message = (e as ActionableError).problem; }
    expect(message).toBe('the taxonomy has no camp "nope" (it has: accelerationist, safetyist, skeptic)');
    message = '';
    try { campNodes(topicShape as never, 'x'); } catch (e) { message = (e as ActionableError).problem; }
    expect(message).toBe('the taxonomy has no camp "x" (it has: accelerationist, safetyist, skeptic)');
  });

  it('both errors carry their goal, problem, location and next steps exactly (RefactorerComplex gate p/396#126)', () => {
    const thrown = (fn: () => unknown): ActionableError => { try { fn(); } catch (e) { return e as ActionableError; } throw new Error('did not throw'); };
    expect(thrown(() => campEntries({} as never))).toMatchObject({
      goal: 'Read the camps of a taxonomy',
      problem: 'the taxonomy has no camps: it has neither a `camps` map nor any of the legacy camp fields',
      location: 'campAccessors.campEntries',
      nextSteps: ['Pass the TopicTaxonomy from loadTaxonomyIn(ctx, repoRoot) or the LoadedTaxonomy from loadTaxonomy(repoRoot)', 'A debate with no camp nodes must not run silently'],
    });
    expect(thrown(() => campNodes(legacyShape as never, 'nope'))).toMatchObject({
      goal: 'Read the nodes of one camp of a taxonomy',
      problem: 'the taxonomy has no camp "nope" (it has: accelerationist, safetyist, skeptic)',
      location: 'campAccessors.campNodes',
      nextSteps: ['Take the key from campEntries(taxonomy) or from the topic context, not from a literal'],
    });
  });

  it('speakerCampNodes: empty for a reserved id (user, situations), the camp for a camp, a throw for anything else (PA t/1967#14)', () => {
    for (const tax of [topicShape, legacyShape]) {
      expect(speakerCampNodes(tax as never, 'user')).toEqual([]);
      expect(speakerCampNodes(tax as never, 'situations')).toEqual([]);
      expect(speakerCampNodes(tax as never, 'safetyist').map(x => x.id)).toEqual(['saf-beliefs-001']);
      expect(() => speakerCampNodes(tax as never, 'moderator')).toThrow(ActionableError);
    }
  });

  it('does not copy the camps: the nodes are the taxonomy\'s own objects', () => {
    expect(allCampNodes(topicShape as never)[0]).toBe(A[0]);
  });
});
