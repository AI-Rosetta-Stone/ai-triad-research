// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { rejectedNameMatches, type RejectableEntity } from './rejectedMatches.js';

const rej = (id: string, name: string, aliases: string[] = [], over: Partial<RejectableEntity> = {}): RejectableEntity => ({
  id, name, aliases, status: 'rejected', rejected_reason: `${name}: not specific`, rejected_at: '2026-12-10', ...over,
});

describe('rejectedNameMatches (t/1777)', () => {
  it('finds a rejected record by its name, with the reason and the day', () => {
    const r = rejectedNameMatches(['Smith'], [rej('ent-900', 'Smith', [], { rejected_reason: 'a bare surname', rejected_at: '2026-12-09' })]);
    expect(r).toEqual([{ entityId: 'ent-900', name: 'Smith', surface: 'Smith', matched: 'Smith', reason: 'a bare surname', rejectedAt: '2026-12-09' }]);
  });

  it('matches by the registry rule: case, whitespace runs, NFC, on either side', () => {
    expect(rejectedNameMatches(['  smith   JONES '], [rej('ent-1', 'Smith Jones')])).toHaveLength(1);
    expect(rejectedNameMatches(['Café'], [rej('ent-1', 'Café')])).toHaveLength(1);
    expect(rejectedNameMatches(['Smith'], [rej('ent-1', 'SMITH')])).toHaveLength(1);
  });

  it("matches through an alias of the rejected record, and through any of the new term's surfaces; says which", () => {
    const r = rejectedNameMatches(['Helios Protocol', 'HP-7'], [rej('ent-2', 'Protocol 7', ['hp-7', 'Seven'])]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ entityId: 'ent-2', name: 'Protocol 7', surface: 'HP-7', matched: 'hp-7' }); // name is the record's own name, not the alias that matched
  });

  it('does not match a part of a name, a longer name, or a different name', () => {
    const list = [rej('ent-1', 'Smith Jones')];
    for (const s of ['Smith', 'Smith Jones Jr', 'Jones', 'Smith-Jones']) expect(rejectedNameMatches([s], list), s).toEqual([]);
  });

  it('ignores every status but rejected, including an approved record with the same name', () => {
    const list = ['approved', 'proposed', 'deprecated', undefined, 'Rejected'].map((status, i) => rej(`ent-${i}`, 'Smith', [], { status }));
    expect(rejectedNameMatches(['Smith'], list)).toEqual([]);
  });

  it('returns one entry per rejected record, ordered by id, whatever the input order', () => {
    const r = rejectedNameMatches(['Smith', 'Jones'], [rej('ent-30', 'Jones'), rej('ent-10', 'Smith', ['Jones']), rej('ent-20', 'Smith')]);
    expect(r.map((m) => m.entityId)).toEqual(['ent-10', 'ent-20', 'ent-30']);
    expect(r[0].matched).toBe('Smith'); // the first of the record's own names that matches
  });

  it('a record without a reason or a day reports empty strings, and a malformed record is skipped, never thrown on', () => {
    const r = rejectedNameMatches(['Smith'], [rej('ent-1', 'Smith', [], { rejected_reason: undefined, rejected_at: 5 })]);
    expect(r).toEqual([{ entityId: 'ent-1', name: 'Smith', surface: 'Smith', matched: 'Smith', reason: '', rejectedAt: '' }]);
    const junk = [null, undefined, 7, 'x', [], {}, { status: 'rejected' }, { id: 'ent-9', status: 'rejected', name: 5 }, { id: 'ent-8', status: 'rejected', name: 'Smith', aliases: 'nope' }] as never[];
    expect(() => rejectedNameMatches(['Smith'], junk)).not.toThrow();
    expect(rejectedNameMatches(['Smith'], junk).map((m) => m.entityId)).toEqual(['ent-8']);
  });

  it('when two surfaces differ only by case or spacing, the first one is reported; a record with no id is skipped', () => {
    expect(rejectedNameMatches(['Smith', 'smith', ' SMITH '], [rej('ent-1', 'Smith')])[0].surface).toBe('Smith');
    expect(rejectedNameMatches(['Smith'], [rej('', 'Smith'), { ...rej('x', 'Smith'), id: undefined }])).toEqual([]);
  });

  it('blank surfaces and an empty registry give nothing; a blank stored name never matches a blank surface', () => {
    expect(rejectedNameMatches([], [rej('ent-1', 'Smith')])).toEqual([]);
    expect(rejectedNameMatches(['', '   '], [rej('ent-1', 'Smith'), rej('ent-2', '', [''])])).toEqual([]);
    expect(rejectedNameMatches(['Smith'], [])).toEqual([]);
  });
});
