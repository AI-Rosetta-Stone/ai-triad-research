// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3305: the rows and the exported table of the 'Nodes without summary evidence' page.
import { describe, it, expect } from 'vitest';
import { unsourcedCsv, unsourcedRows } from './unsourcedRows';
import type { SourceMarks } from './useSourceMarks';

const marks: SourceMarks = { kind: 'marks', noSource: new Set(['acc-001']), cited: new Map([['acc-002', 3]]), notIndexed: 0 };
const camps = [{
  key: 'accelerationist', prefix: 'acc', label: 'Accelerationist',
  nodes: [
    { id: 'acc-001', label: '=HYPERLINK("x")', category: 'Beliefs', debate_refs: ['d1', 'd2'] },
    { id: 'acc-002', label: 'Cites "papers"', category: 'Desires' },
    { id: 'acc-003', label: 'Evidenced', category: 'Desires' },
  ],
}];

describe('nodes without summary evidence (t/3305)', () => {
  it('lists both levels and leaves the evidenced node out', () => {
    expect(unsourcedRows(marks, camps).map((r) => [r.id, r.level, r.documents, r.debates])).toEqual([['acc-001', 'none', 0, 2], ['acc-002', 'cited', 3, 0]]);
  });

  it('lists nothing when the marks could not be read', () => {
    expect(unsourcedRows({ kind: 'unchecked' }, camps)).toEqual([]);
  });

  it('also treats a leading tab or carriage return as a formula start (Security, #8823)', () => {
    const rows = unsourcedRows(marks, [{ ...camps[0], nodes: [{ id: 'acc-001', label: '\t=1+1', category: 'Beliefs' }] }]);
    expect(unsourcedCsv(rows)).toContain('"\'\t=1+1"');
  });

  it('exports quoted cells, and a label that looks like a formula as text', () => {
    const csv = unsourcedCsv(unsourcedRows(marks, camps)).split('\r\n');
    expect(csv).toHaveLength(3);
    expect(csv[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv[2]).toContain('"Cites ""papers"""');
  });
});
