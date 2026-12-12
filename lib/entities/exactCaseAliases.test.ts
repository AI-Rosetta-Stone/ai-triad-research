// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { buildAliasMatchers, scanAliases } from './aliasScan.js';
import { isExactCaseAlias, validateExactCaseAliases } from './exactCaseAliases.js';
import { findEntityMentions } from '../debate/entityMentions.js';

const MOMENT = { id: 'ent-560', name: 'In the Moment', aliases: ['ITM program'], status: 'approved' };
const texts = (src: object[], text: string): string[] => scanAliases(text, buildAliasMatchers(src as never)).map((h) => h.quote);

describe('exact_case_aliases (t/1920)', () => {
  it('unflagged: the default is unchanged, so the everyday phrase matches', () => {
    expect(texts([MOMENT], 'We stay in the moment.')).toEqual(['in the moment']);
  });

  it('flagged: only the registered spelling matches', () => {
    const flagged = { ...MOMENT, exact_case_aliases: ['In the Moment'] };
    expect(texts([flagged], 'We stay in the moment. The In the Moment program ran.')).toEqual(['In the Moment']);
    expect(texts([flagged], 'IN THE MOMENT')).toEqual([]);
  });

  it('a flag covers only the surface it names; the other alias stays case-insensitive', () => {
    const flagged = { ...MOMENT, exact_case_aliases: ['In the Moment'] };
    expect(texts([flagged], 'the itm PROGRAM and in the moment')).toEqual(['itm PROGRAM']);
  });

  it('the flag is compared in NFC and survives alias reordering', () => {
    const r = { id: 'ent-1', name: 'Café Lab', aliases: [], exact_case_aliases: ['Café Lab'], status: 'approved' };
    expect(texts([r], 'a café lab and a Café Lab')).toEqual(['Café Lab']);
  });

  it('the stop list still wins over the flag', () => {
    const r = { id: 'ent-2', name: 'Zed Thing', aliases: ['Stopped'], exact_case_aliases: ['Stopped'], status: 'approved' };
    const policy = { version: 1, commonWords: [], exactCase: [], stop: ['Stopped'] };
    expect(scanAliases('Stopped here', buildAliasMatchers([r], { policy }))).toEqual([]);
  });

  it('findEntityMentions honours the flag from a registry row', () => {
    const row = { id: 'ent-560', name: 'In the Moment', exact_case_aliases: ['In the Moment'], entity_type: 'artifact', status: 'approved' };
    expect(findEntityMentions([{ content: 'we live in the moment' }], null, [row])).toEqual([]);
    expect(findEntityMentions([{ content: 'the In the Moment program' }], null, [{ ...row }]).map((m) => m.entityId)).toEqual(['ent-560']);
  });

  it('isExactCaseAlias: absent and empty are false', () => {
    expect(isExactCaseAlias('X', undefined)).toBe(false);
    expect(isExactCaseAlias('X', [])).toBe(false);
    expect(isExactCaseAlias('X', ['X'])).toBe(true);
    expect(isExactCaseAlias('x', ['X'])).toBe(false);
  });
});

describe('validateExactCaseAliases', () => {
  const rec = { name: 'In the Moment', aliases: ['ITM'] };
  it('absent and a valid list are clean', () => {
    expect(validateExactCaseAliases(rec)).toEqual([]);
    expect(validateExactCaseAliases({ ...rec, exact_case_aliases: [] })).toEqual([]);
    expect(validateExactCaseAliases({ ...rec, exact_case_aliases: ['In the Moment', 'ITM'] })).toEqual([]);
  });
  it.each([['text', 'must be a list'], [[5], 'non-empty string'], [[''], 'non-empty string'], [['Other'], 'not the name or an alias'], [['ITM', 'ITM'], 'listed twice'], [['itm'], 'not the name or an alias']])('refuses %j', (v, part) => {
    const issues = validateExactCaseAliases({ ...rec, exact_case_aliases: v });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join(' ')).toContain(part);
  });
});
