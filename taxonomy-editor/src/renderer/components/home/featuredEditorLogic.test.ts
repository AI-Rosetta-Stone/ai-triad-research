// t/1708: the rules of the Featured debates picker (Design docs/ux/home-featured-debates-editor.md).
import { describe, it, expect } from 'vitest';
import { buildEditorModel, canSave, filterRows, isRowDisabled, orderedSelection, selectionStatus, FEATURED_MAX } from './featuredEditorLogic';
import type { FeaturedRow } from './homeFeatured';

const row = (id: string, title: string, created_at: string, turn_count = 12): FeaturedRow => ({ id, title, created_at, turn_count } as FeaturedRow);
const rows = [
  row('a', 'Alpha', '2026-06-22T00:00:00Z', 13),
  row('b', 'Bravo', '2026-12-06T00:00:00Z'),
  row('c', 'Charlie', '2026-09-22T00:00:00Z', 11),
  row('d', 'Delta', '2026-01-01T00:00:00Z'),
];

describe('buildEditorModel', () => {
  it('lists the featured debates first in their stored order, then the rest newest first', () => {
    const m = buildEditorModel(rows, ['d', 'a']);
    expect(m.rows.map((r) => r.id)).toEqual(['d', 'a', 'b', 'c']);
    expect(m.initial).toEqual(['d', 'a']);
    expect(m.overThree).toBe(false);
  });

  it('with an empty pool lists every debate newest first and ticks none', () => {
    const m = buildEditorModel(rows, []);
    expect(m.rows.map((r) => r.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(m.initial).toEqual([]);
  });

  it('shows the Home card meta line: camps, turns, date; and omits turns when unknown', () => {
    const m = buildEditorModel([rows[0], { id: 'x', title: 'No turns', created_at: '2026-01-02T00:00:00Z' } as FeaturedRow], []);
    expect(m.rows.find((r) => r.id === 'a')?.meta).toBe('3 camps · 13 turns · Jun 22, 2026');
    expect(m.rows.find((r) => r.id === 'x')?.meta).toBe('3 camps · Jan 2, 2026');
  });

  it('shows a configured id that is not a community debate as a ticked missing row at the top', () => {
    const m = buildEditorModel(rows, ['gone', 'a']);
    expect(m.rows[0]).toMatchObject({ id: 'gone', missing: true, meta: '' });
    expect(m.rows[1]).toMatchObject({ id: 'a', missing: false });
    expect(m.initial).toEqual(['gone', 'a']);
  });

  it('skips debates with no usable title or id, as Home does', () => {
    const m = buildEditorModel([...rows, { id: 'e', title: '   ' } as FeaturedRow, { id: '', title: 'x' } as FeaturedRow], []);
    expect(m.rows.map((r) => r.id)).not.toContain('e');
    expect(m.rows).toHaveLength(4);
  });

  it('a debate with no usable date sorts last, among equals in list order', () => {
    const m = buildEditorModel([{ id: 'n1', title: 'N1' } as FeaturedRow, row('b', 'Bravo', '2026-12-06T00:00:00Z'), { id: 'n2', title: 'N2' } as FeaturedRow], []);
    expect(m.rows.map((r) => r.id)).toEqual(['b', 'n1', 'n2']);
  });

  it('a pool of more than three opens with nothing ticked, nothing pinned to the top, and says how many it holds', () => {
    const m = buildEditorModel(rows, ['a', 'b', 'c', 'd']);
    expect(m.overThree).toBe(true);
    expect(m.poolSize).toBe(4);
    expect(m.initial).toEqual([]);
    expect(m.rows.map((r) => r.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(m.rows.some((r) => r.missing)).toBe(false);
  });

  it('exactly three in the pool is not over three', () => {
    expect(buildEditorModel(rows, ['a', 'b', 'c']).overThree).toBe(false);
  });

  it('counts a duplicated id once', () => {
    expect(buildEditorModel(rows, ['a', 'a', 'b']).initial).toEqual(['a', 'b']);
  });
});

describe('orderedSelection', () => {
  it('returns the ticked ids in the order the list shows them', () => {
    const m = buildEditorModel(rows, ['d']);
    expect(orderedSelection(m.rows, new Set(['c', 'd', 'b']))).toEqual(['d', 'b', 'c']);
  });
});

describe('canSave', () => {
  it('is false until the selection differs from what was featured on open', () => {
    const m = buildEditorModel(rows, ['a', 'b']);
    expect(canSave(m, ['a', 'b'])).toBe(false);
    expect(canSave(m, ['a'])).toBe(true);
    expect(canSave(m, ['a', 'b', 'c'])).toBe(true);
  });

  it('allows clearing to automatic when the stored pool is three or fewer', () => {
    expect(canSave(buildEditorModel(rows, ['a']), [])).toBe(true);
  });

  it('with a pool of more than three, zero ticked never saves, so an untouched dialog cannot wipe it', () => {
    const m = buildEditorModel(rows, ['a', 'b', 'c', 'd']);
    expect(canSave(m, [])).toBe(false);
    expect(canSave(m, ['a'])).toBe(true);
    expect(canSave(m, ['a', 'b', 'c'])).toBe(true);
  });

  it('never saves more than three', () => {
    expect(canSave(buildEditorModel(rows, []), ['a', 'b', 'c', 'd'])).toBe(false);
  });

  it('treats a different order of the same ids as a change', () => {
    expect(canSave(buildEditorModel(rows, ['a', 'b']), ['b', 'a'])).toBe(true);
  });
});

describe('isRowDisabled', () => {
  it('disables unticked rows at three ticked, never the ticked ones', () => {
    const r = { id: 'x', title: 'x', meta: '', missing: false };
    expect(isRowDisabled(r, new Set(['a', 'b', 'c']))).toBe(true);
    expect(isRowDisabled({ ...r, id: 'a' }, new Set(['a', 'b', 'c']))).toBe(false);
    expect(isRowDisabled(r, new Set(['a', 'b']))).toBe(false);
    expect(FEATURED_MAX).toBe(3);
  });
});

describe('selectionStatus', () => {
  it('says what Home will do for each count', () => {
    expect(selectionStatus(3, false)).toBe('3 of 3 selected. Untick one to choose another.');
    expect(selectionStatus(2, false)).toBe('2 of 3 selected. Home shows just these.');
    expect(selectionStatus(1, false)).toBe('1 of 3 selected. Home shows just these.');
    expect(selectionStatus(0, false)).toBe('None selected. Home picks 3 debates automatically.');
    expect(selectionStatus(0, true)).toBe('None selected. Choose up to 3.');
  });
});

describe('filterRows', () => {
  const m = buildEditorModel(rows, ['gone']);
  it('finds a mixed-case title with a lower-case query (the query is lower-cased, so the title must be too)', () => {
    const mixed = buildEditorModel([row('p', 'Alpha Policy', '2026-01-01T00:00:00Z'), row('q', 'Zulu', '2026-01-02T00:00:00Z')], []).rows;
    expect(filterRows(mixed, 'alp').map((r) => r.id)).toEqual(['p']);
    expect(filterRows(mixed, 'POLICY').map((r) => r.id)).toEqual(['p']);
  });

  it('matches anywhere in the title, ignoring case', () => {
    expect(filterRows(m.rows, 'LPH').map((r) => r.id)).toEqual(['gone', 'a']);
  });
  it('an empty or blank query keeps everything', () => {
    expect(filterRows(m.rows, '  ')).toHaveLength(m.rows.length);
  });
  it('keeps the missing rows whatever the filter says (they are configured)', () => {
    expect(filterRows(m.rows, 'zzz').map((r) => r.id)).toEqual(['gone']);
  });
});
