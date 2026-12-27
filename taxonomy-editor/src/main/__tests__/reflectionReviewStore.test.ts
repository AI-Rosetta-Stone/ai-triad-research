// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3564: the past-edit review's save, recovery and undo (design: t3556-past-edit-review.md, "Tests that matter").
import { describe, it, expect } from 'vitest';
import { reviewTextHash, type ReviewRunFile } from '../../../../lib/debate/reflectionReview/types.js';
import { createReflectionReviewStore, type ReflectionReviewDeps, type ReviewNode } from '../reflectionReviewStore.js';

const OLD = { label: 'Test Tutors Before Release', description: 'Narrow.\nEncompasses: classroom trials.' };
const NEW = { label: 'Test Before Release', description: 'General.\nEncompasses: release testing.' };
const SPLIT = { label: 'Test School Tutors', description: 'The narrow idea, on its own.' };
const ID = 'saf-desires-001';

const idea = (id: string, text: { label: string; description: string }, more: object = {}): ReviewNode =>
  ({ id, category: 'Desires', parent_id: null, children: [], situation_refs: [], ...text, ...more });

function world() {
  const run = {
    format_version: 1, run_id: 'r1', created_at: '2026-12-27T00:00:00Z', updated_at: '2026-12-27T00:00:00Z', model: 'm1',
    prompt_version: 'p', formula_version: 1, cost_cap_usd: 1, calls: 1, cost_usd: 0,
    items: [{
      node_id: ID, pov: 'safetyist', category: 'Desires', status: 'done', current_hash: reviewTextHash(OLD.label, OLD.description),
      summary: 's', steps: [], proposal: { kind: 'new_text', ...NEW }, answers: [], restored: [], added_new: [],
      new_ideas: [{ ...SPLIT, from_wording: 1 }], confidence: 'high', could_not_tell: null, checks: [],
    }],
  } as unknown as ReviewRunFile;
  const disk: Record<string, unknown> = {
    'r1.json': run,
    camp: { last_modified: '2026-01-01', note: 'kept', nodes: [idea(ID, OLD, { plain_description: 'plain' }), idea('saf-desires-002', { label: 'Other', description: 'Untouched.' })] },
    edges: { edge_types: ['x'], edges: [{ source: 'a', target: 'b', type: 'SUPPORTS' }] },
  };
  const writes: string[] = [];
  let failAt = Number.POSITIVE_INFINITY;
  const get = (key: string): unknown => (disk[key] === undefined ? null : structuredClone(disk[key]));
  const put = (key: string, value: unknown): void => {
    if (writes.length >= failAt) throw new Error('stopped');
    writes.push(key);
    disk[key] = structuredClone(value);
  };
  const deps: ReflectionReviewDeps = {
    list: () => Object.keys(disk).filter((k) => k.endsWith('.json')),
    readReviewFile: get,
    writeReviewFile: put,
    readCamp: () => get('camp'),
    writeCamp: (_pov, data) => put('camp', data),
    readEdges: () => get('edges'),
    writeEdges: (data) => put('edges', data),
    stamp: (_old, nodes) => nodes.map((n) => ({ ...n, _edit_meta: 'stamped' })),
    idProblem: () => null,
    now: () => new Date('2026-12-28T12:00:00Z'),
  };
  return {
    disk, writes, store: createReflectionReviewStore(deps),
    nodes: () => (disk['camp'] as { nodes: ReviewNode[] }).nodes,
    links: () => (disk['edges'] as { edges: Array<{ source: string; target: string; type: string }> }).edges,
    decision: () => (disk['r1.decisions.json'] as { decisions: Record<string, { state: string; final?: unknown }> } | undefined)?.decisions[ID],
    stopAfter: (n: number) => { failAt = writes.length + n; },
    resume: () => { failAt = Number.POSITIVE_INFINITY; },
  };
}

const request = (newIdeas = true) => ({ final: NEW, newIdeas: newIdeas ? [{ index: 0, ...SPLIT }] : [], editedByPerson: true });

describe('accept', () => {
  it('changes that idea only, adds the ticked idea with an ASSUMES link, and records it', () => {
    const w = world();
    expect(w.store.accept('r1', ID, request(), () => true)).toMatchObject({ status: 'done' });
    const [changed, other, added] = w.nodes();
    expect(changed).toMatchObject({ ...NEW, plain_description: null, _edit_meta: 'stamped' });
    expect(changed!['description_history']).toEqual([expect.objectContaining({
      previous: OLD.description, value: NEW.description, source: 'reflection_review', model: 'm1', run_id: 'r1', edited_by_person: true, scope_lost: true,
    })]);
    expect(changed!['graph_attributes']).toHaveProperty('testing_figures');
    expect(other).toEqual(idea('saf-desires-002', { label: 'Other', description: 'Untouched.' }));
    expect(added).toMatchObject({ id: 'saf-desires-003', ...SPLIT, category: 'Desires' });
    expect(w.links()).toEqual([{ source: 'a', target: 'b', type: 'SUPPORTS' }, expect.objectContaining({ source: 'saf-desires-003', target: ID, type: 'ASSUMES', status: 'approved' })]);
    expect(w.disk['camp']).toMatchObject({ note: 'kept', last_modified: '2026-12-28' });
    expect(w.decision()).toMatchObject({ state: 'accepted', final: NEW, previous: OLD });
    expect(w.writes).toEqual(['r1.decisions.json', 'camp', 'edges', 'r1.decisions.json']);
  });

  it('refuses an idea changed after the proposal, and keeps what changed it', () => {
    const w = world();
    w.nodes()[0]!.description = 'changed by a script';
    expect(w.store.accept('r1', ID, request())).toEqual({ status: 'changed' });
    expect(w.writes).toEqual([]);
  });

  it.each([
    ['an empty description', { ...request(), final: { label: 'x', description: ' ' } }],
    ['an empty new idea', { ...request(), newIdeas: [{ index: 0, label: '', description: 'd' }] }],
    ['a new idea the run never proposed', { ...request(), newIdeas: [{ index: 5, ...SPLIT }] }],
    ['nothing to save', { final: OLD, newIdeas: [], editedByPerson: false }],
  ])('writes nothing for %s', (_name, bad) => {
    const w = world();
    expect(w.store.accept('r1', ID, bad)).toMatchObject({ status: 'refused' });
    expect(w.writes).toEqual([]);
  });

  it('does not treat a decisions file it cannot read as empty', () => {
    const w = world();
    w.disk['r1.decisions.json'] = { format_version: 99 };
    expect(() => w.store.accept('r1', ID, request())).toThrow(/decisions file/);
    expect(w.writes).toEqual([]);
  });
});

describe('stopping after each write, then reopening', () => {
  it.each([1, 2, 3])('after write %i of an Accept: one consistent result', (after) => {
    const w = world();
    w.stopAfter(after);
    expect(() => w.store.accept('r1', ID, request())).toThrow('stopped');
    w.resume();
    const read = w.store.read('r1');
    if (after === 1) {
      expect(read.recovery[ID]).toBe('nothing_saved');
      expect(read.decisions.decisions[ID]!.final).toEqual(NEW); // the reviewer's text is not lost
      expect(w.store.accept('r1', ID, request())).toMatchObject({ status: 'done' });
    } else {
      expect(read.recovery[ID]).toBe('finished');
    }
    expect(w.decision()!.state).toBe('accepted');
    expect(w.nodes().map((n) => n.id)).toEqual([ID, 'saf-desires-002', 'saf-desires-003']);
    expect(w.links().filter((l) => l.type === 'ASSUMES')).toHaveLength(1);
  });

  it('says matches_neither, repairs nothing and refuses Accept, but lets the person keep what is there', () => {
    const w = world();
    w.stopAfter(1);
    expect(() => w.store.accept('r1', ID, request())).toThrow('stopped');
    w.resume();
    w.nodes()[0]!.description = 'something else';
    expect(w.store.read('r1').recovery[ID]).toBe('matches_neither');
    expect(w.store.accept('r1', ID, request())).toMatchObject({ status: 'refused' });
    expect(w.writes).toEqual(['r1.decisions.json']);
    expect(w.store.decide('r1', ID, 'kept')).toMatchObject({ status: 'done' });
    expect(w.nodes()[0]!.description).toBe('something else');
    expect(w.store.list()[0]!.undecided).toBe(0);
  });

  it.each([
    ['the text changed again', NEW, []],
    ['only a second new idea', OLD, [{ index: 1, label: 'Second', description: 'Another one.' }]],
  ])('does not take an idea kept from an earlier Accept as proof of a save: %s', (_name, final, more) => {
    const w = world();
    const items = (w.disk['r1.json'] as ReviewRunFile).items as unknown as Array<{ new_ideas: unknown[] }>;
    items[0]!.new_ideas.push({ label: 'Second', description: 'Another one.', from_wording: null });
    w.store.accept('r1', ID, request());
    w.store.undo('r1', ID);
    w.stopAfter(1);
    expect(() => w.store.accept('r1', ID, { final, newIdeas: [{ index: 0, ...SPLIT }, ...more], editedByPerson: true })).toThrow('stopped');
    w.resume();
    expect(w.store.read('r1').recovery[ID]).toBe('nothing_saved');
    expect(w.decision()!.state).toBe('accepting');
    expect(w.nodes()[0]).toMatchObject(OLD);
  });

  it('counts a stopped Accept and an undone idea as undecided in the list', () => {
    const w = world();
    w.stopAfter(1);
    expect(() => w.store.accept('r1', ID, request())).toThrow('stopped');
    w.resume();
    expect(w.store.list()[0]!.undecided).toBe(1);
    w.store.accept('r1', ID, request());
    expect(w.store.list()[0]!.undecided).toBe(0);
    w.store.undo('r1', ID);
    expect(w.store.list()[0]!.undecided).toBe(1);
  });

  it.each([1, 2])('after write %i of an Undo: undone, or still accepted', (after) => {
    const w = world();
    w.store.accept('r1', ID, request());
    w.stopAfter(after);
    expect(() => w.store.undo('r1', ID)).toThrow('stopped');
    w.resume();
    w.store.read('r1');
    expect(w.decision()!.state).toBe(after === 1 ? 'accepted' : 'undone');
    expect(w.nodes()[0]!.label).toBe(after === 1 ? NEW.label : OLD.label);
  });
});

describe('undo, keep and skip', () => {
  it('puts the earlier text back, leaves the added idea, and a second Accept does not add it twice', () => {
    const w = world();
    w.store.accept('r1', ID, request());
    expect(w.store.undo('r1', ID)).toMatchObject({ status: 'done' });
    expect(w.nodes()[0]).toMatchObject(OLD);
    expect(w.nodes()).toHaveLength(3);
    expect(w.store.accept('r1', ID, request())).toMatchObject({ status: 'done' });
    expect(w.nodes()).toHaveLength(3);
    expect(w.links().filter((l) => l.type === 'ASSUMES')).toHaveLength(1);
  });

  it('will not undo over a later edit', () => {
    const w = world();
    w.store.accept('r1', ID, request(false));
    w.nodes()[0]!.label = 'edited since';
    expect(w.store.undo('r1', ID)).toEqual({ status: 'changed' });
  });

  it('keep and skip change no idea, and are refused once accepted', () => {
    const w = world();
    expect(w.store.decide('r1', ID, 'skipped')).toMatchObject({ status: 'done' });
    expect(w.writes).toEqual(['r1.decisions.json']);
    w.store.accept('r1', ID, request(false));
    expect(w.store.decide('r1', ID, 'kept')).toMatchObject({ status: 'refused' });
  });
});

describe('undo restores the plain description', () => {
  const HAND = { plain_description: 'fixed by a person', plain_description_version: 'v2', plain_description_provenance: 'human-edited' };

  it.each([
    ['one a person fixed by hand, with its version and provenance', HAND],
    ['a text with no version or provenance', { plain_description: 'plain' }],
    ['none at all', {}],
  ])('exactly: %s', (_name, plain) => {
    const w = world();
    delete w.nodes()[0]!.plain_description;
    Object.assign(w.nodes()[0]!, plain);
    w.store.accept('r1', ID, request(false));
    expect(w.nodes()[0]!.plain_description).toBeNull();
    w.nodes()[0]!.plain_description = 'written for the new wording';
    w.store.undo('r1', ID);
    const node = w.nodes()[0]!;
    expect(Object.fromEntries(Object.entries(node).filter(([k]) => k.startsWith('plain_description')))).toEqual(plain);
    expect(w.store.read('r1').missingPlainDescription).toEqual([]);
  });

  it('a stop after the Undo intent still settles as accepted, and the next Undo restores it', () => {
    const w = world();
    Object.assign(w.nodes()[0]!, HAND);
    w.store.accept('r1', ID, request(false));
    w.stopAfter(1);
    expect(() => w.store.undo('r1', ID)).toThrow('stopped');
    w.resume();
    expect(w.store.read('r1').recovery[ID]).toBe('nothing_saved');
    w.store.undo('r1', ID);
    expect(w.nodes()[0]).toMatchObject(HAND);
  });

  it('a decision recorded without it leaves the idea listed as missing one', () => {
    const w = world();
    w.store.accept('r1', ID, request(false));
    delete (w.disk['r1.decisions.json'] as { decisions: Record<string, { previous_plain?: unknown }> }).decisions[ID]!.previous_plain;
    w.store.undo('r1', ID);
    expect(w.nodes()[0]!.plain_description).toBeNull();
    expect(w.store.read('r1').missingPlainDescription).toEqual([ID]);
  });
});

describe('Keep right after a stopped Undo', () => {
  it('is refused: the idea is still accepted, and Undo still works', () => {
    const w = world();
    w.store.accept('r1', ID, request(false));
    w.stopAfter(1);
    expect(() => w.store.undo('r1', ID)).toThrow('stopped');
    w.resume();
    expect(w.store.decide('r1', ID, 'kept')).toMatchObject({ status: 'refused' });
    expect(w.decision()!.state).toBe('accepted');
    expect(w.store.undo('r1', ID)).toMatchObject({ status: 'done' });
    expect(w.nodes()[0]).toMatchObject(OLD);
  });
});

describe('list and read', () => {
  it('lists runs with what is undecided, and an unreadable one with why', () => {
    const w = world();
    w.disk['bad.json'] = { nonsense: true };
    expect(w.store.list()).toEqual([
      expect.objectContaining({ runId: 'r1', items: 1, undecided: 1 }),
      expect.objectContaining({ runId: 'bad', error: expect.stringContaining('format') }),
    ]);
  });

  it('gives the text on disk and which accepted ideas still need a plain description', () => {
    const w = world();
    w.store.accept('r1', ID, request());
    const read = w.store.read('r1');
    expect(read.current[ID]).toEqual(NEW);
    expect(read.missingPlainDescription).toEqual([ID, 'saf-desires-003']);
  });

  it('refuses a run id that would leave the folder', () => {
    expect(() => world().store.read('../x')).toThrow(/Invalid run id/);
  });
});
