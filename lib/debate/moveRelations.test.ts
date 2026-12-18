// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2342 (Comp-Linguist p/183#230): the relation each move declares, pinned row by row; invalid refs are dropped with a WARN, never guessed.
import { describe, it, expect, vi } from 'vitest';
import { MOVE_RELATION_MAP, deriveStatementRelations, relationsWithOneWarn } from './moveRelations.js';
import { MOVE_EDGE_MAP } from './helpers.js';
import { assemblePipelineResult } from './turnPipeline/assemble.js';
import type { TurnPipelineResult } from './types.js';

const REFS = new Set(['AN-1', 'AN-2', 'AN-3']);
const move = (m: string, target: string | undefined = 'AN-1', detail = 'It holds only for open-weight models.') => ({ move: m, ...(target ? { target } : {}), detail });

describe('MOVE_RELATION_MAP (a stipulated reading of the move names, Comp-Linguist p/183#230)', () => {
  it.each([
    ['CONCEDE', ['adopt']], ['INTEGRATE', ['adopt']],
    ['EXTEND', ['refine']], ['DISTINGUISH', ['refine']],
    ['COUNTEREXAMPLE', ['dispute']], ['UNDERCUT', ['dispute']], ['EMPIRICAL CHALLENGE', ['dispute']], ['BURDEN SHIFT', ['dispute']], ['REFRAME', ['dispute']],
    ['CONCEDE AND PIVOT', ['adopt', 'new']], ['SPECIFY', ['new']],
  ])('%s -> %j', (name, relations) => { expect(MOVE_RELATION_MAP[name]).toEqual(relations); });
  it('covers exactly the moves of the edge table, and is allowed to differ from it (DISTINGUISH is an attack there, a refine here)', () => {
    expect(Object.keys(MOVE_RELATION_MAP).sort()).toEqual(Object.keys(MOVE_EDGE_MAP).sort());
    expect(MOVE_EDGE_MAP['DISTINGUISH'].edgeType).toBe('attack');
    expect(MOVE_RELATION_MAP['DISTINGUISH']).toEqual(['refine']);
  });
});

describe('deriveStatementRelations', () => {
  it('derives ref, relation, delta and the canonical move', () => {
    expect(deriveStatementRelations([move('distinguish', 'AN-2', 'Limits it to open weights.')], REFS)).toEqual([{ ref: 'AN-2', relation: 'refine', delta: 'Limits it to open weights.', move: 'DISTINGUISH' }]);
    expect(deriveStatementRelations([move('INTEGRATE')], REFS)).toEqual([{ ref: 'AN-1', relation: 'adopt', delta: 'It holds only for open-weight models.', move: 'INTEGRATE' }]);
  });
  it('CONCEDE AND PIVOT gives an adopt of the target and a new point with no ref', () => {
    expect(deriveStatementRelations([move('CONCEDE AND PIVOT', 'AN-3', 'Grants the cost point, then moves to liability.')], REFS)).toEqual([
      { ref: 'AN-3', relation: 'adopt', delta: 'Grants the cost point, then moves to liability.', move: 'CONCEDE AND PIVOT' },
      { relation: 'new', delta: 'Grants the cost point, then moves to liability.', move: 'CONCEDE AND PIVOT' },
    ]);
  });
  it('SPECIFY declares a new point and needs no ref', () => {
    expect(deriveStatementRelations([move('SPECIFY', undefined)], REFS)).toEqual([{ relation: 'new', delta: 'It holds only for open-weight models.', move: 'SPECIFY' }]);
  });
  it('drops an unknown, missing or ungiven ref with a WARN and keeps the others', () => {
    const warn = vi.fn();
    const r = deriveStatementRelations([move('UNDERCUT', 'AN-99'), { move: 'REFRAME', detail: 'Recasts it.' }, move('EXTEND', 'AN-2')], REFS, warn);
    expect(r).toEqual([{ ref: 'AN-2', relation: 'refine', delta: 'It holds only for open-weight models.', move: 'EXTEND' }]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain("'AN-99' is not a known id");
    expect(warn.mock.calls[1][0]).toContain('missing');
    expect(deriveStatementRelations([move('INTEGRATE')], undefined, warn)).toBeUndefined();   // no network, no ref can be checked: nothing is guessed
  });
  it('refine and dispute need a delta; adopt does not', () => {
    const warn = vi.fn();
    expect(deriveStatementRelations([move('EXTEND', 'AN-1', '  ')], REFS, warn)).toBeUndefined();
    expect(warn.mock.calls[0][0]).toContain('no delta');
    expect(deriveStatementRelations([move('INTEGRATE', 'AN-1', '')], REFS)).toEqual([{ ref: 'AN-1', relation: 'adopt', move: 'INTEGRATE' }]);
  });
  it('an unknown move name and a bare string move are untagged, and the delta is cut to 240 characters', () => {
    expect(deriveStatementRelations([move('MUSE ALOUD'), 'INTEGRATE'], REFS)).toBeUndefined();
    expect(deriveStatementRelations([move('EXTEND', 'AN-1', 'x'.repeat(500))], REFS)![0].delta).toHaveLength(240);
  });
  it('a statement with no moves is untagged (undefined), not new', () => { expect(deriveStatementRelations([], REFS)).toBeUndefined(); });
});

describe('assemblePipelineResult carries the relations', () => {
  const result = (moves: unknown[]) => ({
    plan: { planned_moves: moves, anticipated_responses: [] }, draft: { statement: 'A statement about licensing.', claim_sketches: [] }, cite: { taxonomy_refs: [] },
  }) as unknown as TurnPipelineResult;
  it('puts validated relations in the meta, and none when no ref set is given', () => {
    const moves = [move('DISTINGUISH', 'AN-2', 'Limits it to open weights.')];
    expect(assemblePipelineResult(result(moves), undefined, REFS).meta.relations).toEqual([{ ref: 'AN-2', relation: 'refine', delta: 'Limits it to open weights.', move: 'DISTINGUISH' }]);
    expect(assemblePipelineResult(result(moves)).meta.relations).toBeUndefined();
  });
});

describe('move names are resolved first', () => {
  it("a bare 'concede' is the canonical CONCEDE AND PIVOT, so it adopts and declares a new point", () => {
    expect(deriveStatementRelations([move('concede', 'AN-1', 'Grants it.')], REFS)?.map(r => r.relation)).toEqual(['adopt', 'new']);
  });
});

describe('relationsWithOneWarn (t/2436)', () => {
  it('derives the same relations as deriveStatementRelations', () => {
    const moves = [move('EXTEND'), move('UNDERCUT', 'AN-2')];
    expect(relationsWithOneWarn(moves, REFS, vi.fn())).toEqual(deriveStatementRelations(moves, REFS));
  });
  it('logs nothing when nothing is dropped, one line for one drop, and ONE line for several drops', () => {
    const log = vi.fn();
    relationsWithOneWarn([move('EXTEND')], REFS, log);
    expect(log).not.toHaveBeenCalled();
    relationsWithOneWarn([move('EXTEND', 'AN-99')], REFS, log);
    expect(log).toHaveBeenCalledTimes(1);
    const many = vi.fn();
    relationsWithOneWarn([move('EXTEND', 'AN-91'), move('UNDERCUT', 'AN-92'), move('CONCEDE', '')], REFS, many);
    expect(many).toHaveBeenCalledTimes(1);
    expect(String(many.mock.calls[0][0])).toContain('and 2 more relations dropped on this statement');
  });
});
