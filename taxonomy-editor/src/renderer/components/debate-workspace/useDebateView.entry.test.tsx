// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1850: the route for the Transcript entry detail: ?how=transcript&entry=<id>[&tab=]. Opening or leaving an entry is a push (Back walks them); the tab is a
// replace; an entry that cannot be shown is dropped with a replace.
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { navHistory } from '../../navigation';
import { useDebateView } from './useDebateView';
import { parseEntry, parseTab, withEntry, withHow, withView } from './debateViews';

const KEY = 'debate:d1';
const open = (path: string) => { navHistory.push({ path, placeKey: KEY, label: 'Debate: One' }); };
beforeEach(() => { navHistory.push({ path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone' }); });

describe('debateViews: the entry route', () => {
  it('parses entry and tab, and writes them with the view and item, keeping other parameters', () => {
    expect(parseEntry('/debate/d1?view=how&how=transcript&entry=S7&tab=details')).toBe('S7');
    expect(parseTab('/debate/d1?view=how&how=transcript&entry=S7&tab=details')).toBe('details');
    expect(parseEntry('/debate/d1?view=how')).toBeNull();
    expect(withEntry('/debate/d1?community=1&view=brief', 'S7')).toBe('/debate/d1?community=1&view=how&how=transcript&entry=S7');
    expect(withEntry('/debate/d1?view=how&how=transcript&entry=S7', 'S7', 'tax-refs')).toBe('/debate/d1?view=how&how=transcript&entry=S7&tab=tax-refs');
  });
  it('the list drops entry and tab; another item or view drops them too', () => {
    expect(withEntry('/debate/d1?view=how&how=transcript&entry=S7&tab=details', null)).toBe('/debate/d1?view=how&how=transcript');
    expect(withHow('/debate/d1?view=how&how=transcript&entry=S7&tab=details', 'gaps')).toBe('/debate/d1?view=how&how=gaps');
    expect(withView('/debate/d1?view=how&how=transcript&entry=S7&tab=details', 'brief')).toBe('/debate/d1?view=brief');
  });
});

describe('useDebateView: the entry route', () => {
  it('a deep link carries the entry and tab', () => {
    open('/debate/d1?view=how&how=transcript&entry=S7&tab=details');
    const { result } = renderHook(() => useDebateView('d1', true, false));
    expect(result.current.view).toBe('how');
    expect(result.current.how).toMatchObject({ item: 'transcript', entry: 'S7', tab: 'details' });
  });
  it('openEntry pushes one Back step; returning to the list pushes another; the tab is a replace (no step)', () => {
    open('/debate/d1?view=how&how=transcript');
    const { result } = renderHook(() => useDebateView('d1', true, false));
    const n0 = navHistory.entries().length;
    act(() => result.current.openEntry('S7'));
    expect(navHistory.current()?.path).toBe('/debate/d1?view=how&how=transcript&entry=S7');
    expect(navHistory.entries().length).toBe(n0 + 1);
    act(() => result.current.setEntryTab('tax-refs'));
    expect(navHistory.current()?.path).toBe('/debate/d1?view=how&how=transcript&entry=S7&tab=tax-refs');
    expect(navHistory.entries().length).toBe(n0 + 1);
    expect(result.current.how.tab).toBe('tax-refs');
    act(() => result.current.openEntry('S8')); // Prev/Next
    expect(navHistory.entries().length).toBe(n0 + 2);
    act(() => result.current.openEntry(null)); // Back to the list
    expect(navHistory.current()?.path).toBe('/debate/d1?view=how&how=transcript');
    expect(navHistory.entries().length).toBe(n0 + 3);
    expect(result.current.how.entry).toBeNull();
  });
  it('Back from an entry returns to the list (the route restores it)', () => {
    open('/debate/d1?view=how&how=transcript');
    const { result } = renderHook(() => useDebateView('d1', true, false));
    act(() => result.current.openEntry('S7'));
    act(() => { navHistory.back(); });
    expect(result.current.how.entry).toBeNull();
  });
  it('an entry that cannot be shown is dropped to the item\'s page with a replace (no Back step)', () => {
    open('/debate/d1?view=how&how=transcript&entry=zzz&tab=details');
    const { result } = renderHook(() => useDebateView('d1', true, false));
    const n0 = navHistory.entries().length;
    act(() => result.current.normaliseEntry());
    expect(navHistory.current()?.path).toBe('/debate/d1?view=how&how=transcript');
    expect(navHistory.entries().length).toBe(n0);
    expect(result.current.how.entry).toBeNull();
  });
  it('an entry on another item is dropped without changing the item', () => {
    open('/debate/d1?view=how&how=gaps&entry=S7');
    const { result } = renderHook(() => useDebateView('d1', true, false));
    act(() => result.current.normaliseEntry());
    expect(navHistory.current()?.path).toBe('/debate/d1?view=how&how=gaps');
  });
});
