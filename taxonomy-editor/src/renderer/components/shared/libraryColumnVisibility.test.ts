// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1183: Simple vs Advanced, and constant vs mixed columns.

import { describe, it, expect } from 'vitest';
import { visibleLibraryColumns } from './libraryColumnVisibility';
import type { LibraryColumn } from './LibraryListPage.types';
import { DEBATE_COLUMNS } from '../debate/debateLibraryConfig';
import { opEdVoicesLabel } from '../opeds/OpEdTab';

type Row = { id: string; v?: string };
const col = (key: string, extra: Partial<LibraryColumn<Row, Row>> = {}): LibraryColumn<Row, Row> =>
  ({ key, header: key, width: '10px', render: () => null, ...extra });
const keys = (cols: LibraryColumn<Row, Row>[]) => cols.map((c) => c.key);

describe('visibleLibraryColumns (t/1183)', () => {
  const rows: Row[] = [{ id: 'a', v: 'x' }, { id: 'b', v: 'y' }];

  it('drops an advancedOnly column in Simple view and keeps it in Advanced', () => {
    const cols = [col('plain'), col('model', { advancedOnly: true })];
    expect(keys(visibleLibraryColumns(cols, rows, 'my', 'simple'))).toEqual(['plain']);
    expect(keys(visibleLibraryColumns(cols, rows, 'my', 'advanced'))).toEqual(['plain', 'model']);
  });

  it('hides a constant column, and shows it when the values differ', () => {
    const cols = [col('status', { hideIfConstant: (r) => r.v })];
    expect(keys(visibleLibraryColumns(cols, [{ id: 'a', v: 'CLOSED' }, { id: 'b', v: 'CLOSED' }], 'my', 'advanced'))).toEqual([]);
    expect(keys(visibleLibraryColumns(cols, [{ id: 'a', v: 'CLOSED' }, { id: 'b', v: 'OPEN' }], 'my', 'advanced'))).toEqual(['status']);
  });

  it('treats empty, a dash and missing as the same "no value"', () => {
    const cols = [col('s', { hideIfConstant: (r) => r.v })];
    expect(keys(visibleLibraryColumns(cols, [{ id: 'a', v: '—' }, { id: 'b', v: '' }, { id: 'c' }], 'my', 'advanced'))).toEqual([]);
    expect(keys(visibleLibraryColumns(cols, [{ id: 'a', v: '—' }, { id: 'b', v: 'Partial' }], 'my', 'advanced'))).toEqual(['s']);
  });

  it('keeps every column while there are no rows (no flicker while loading)', () => {
    const cols = [col('s', { hideIfConstant: (r) => r.v })];
    expect(keys(visibleLibraryColumns(cols, [], 'my', 'simple'))).toEqual(['s']);
  });

  it('leaves a column with neither flag alone, in either view', () => {
    const cols = [col('plain')];
    expect(keys(visibleLibraryColumns(cols, [{ id: 'a' }], 'my', 'simple'))).toEqual(['plain']);
  });
});

describe('the Debate list columns (t/1183)', () => {
  const debateRows = [{ id: '1', phase: 'CLOSED' }, { id: '2', phase: 'CLOSED' }] as never[];
  const mixed = [{ id: '1', phase: 'CLOSED' }, { id: '2', phase: 'debate' }] as never[];
  const shown = (rows: never[], mode: 'simple' | 'advanced') =>
    visibleLibraryColumns(DEBATE_COLUMNS as unknown as LibraryColumn<never, never>[], rows, 'my', mode).map((c) => c.key);

  it('Simple view has no Model column; Advanced has it', () => {
    expect(shown(mixed, 'simple')).not.toContain('model');
    expect(shown(mixed, 'advanced')).toContain('model');
  });

  it('Status stays when a Question row is among CLOSED rows: the Question badge lives in that cell (Quality probe, p/57#251)', () => {
    const withQuestion = [{ id: '1', phase: 'closed' }, { id: '2', phase: 'closed', origin_mode: 'inquiry' }] as never[];
    expect(shown(withQuestion, 'advanced')).toContain('status');
    const allQuestions = [{ id: '1', phase: 'closed', origin_mode: 'inquiry' }, { id: '2', phase: 'closed', origin_mode: 'inquiry' }] as never[];
    expect(shown(allQuestions, 'advanced')).not.toContain('status'); // every row alike: nothing to tell apart
  });

  it('Status is hidden when every row is CLOSED and shown when phases differ', () => {
    expect(shown(debateRows, 'advanced')).not.toContain('status');
    expect(shown(mixed, 'advanced')).toContain('status');
  });
});

describe('opEdVoicesLabel (t/1183)', () => {
  it('is singular for 1', () => {
    expect(opEdVoicesLabel(1)).toBe('1 voice');
    expect(opEdVoicesLabel(2)).toBe('2 voices');
    expect(opEdVoicesLabel(3)).toBe('3 voices');
  });
});
