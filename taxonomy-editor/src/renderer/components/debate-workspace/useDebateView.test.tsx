// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §3): the view is in the URL. A switch is a history push; Back and Forward restore the view; a missing or unknown
// ?view= is normalised with a replace; sub-items never touch the history.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { navHistory } from '../../navigation';
import { useDebateView } from './useDebateView';
import * as fallbackWarn from './fallbackWarn';

const KEY = 'debate:d1';
const open = (path: string) => { navHistory.push({ path, placeKey: KEY, label: 'Debate: One' }); };

beforeEach(() => {
  navHistory.push({ path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone' });
});

describe('useDebateView', () => {
  it('opens on the Report with a synthesis and writes that view into the entry without a Back step', () => {
    open('/debate/d1');
    const before = navHistory.entries().length;
    const { result } = renderHook(() => useDebateView('d1', true));
    expect(result.current.view).toBe('report');
    expect(navHistory.current()?.path).toBe('/debate/d1?view=report'); // normalised by a replace
    expect(navHistory.entries().length).toBe(before);
  });

  it('opens on the Brief without a synthesis, and writes it the same way', () => {
    open('/debate/d1');
    const { result } = renderHook(() => useDebateView('d1', false));
    expect(result.current.view).toBe('brief');
    expect(navHistory.current()?.path).toBe('/debate/d1?view=brief');
  });

  it('reads ?view= from the entry on open (a refresh, a new window, a shared link)', () => {
    open('/debate/d1?view=transcript');
    const { result } = renderHook(() => useDebateView('d1', true));
    expect(result.current.view).toBe('transcript');
  });

  it('a Report asked for with no synthesis is the Brief', () => {
    open('/debate/d1?view=report');
    const { result } = renderHook(() => useDebateView('d1', false));
    expect(result.current.view).toBe('brief');
  });

  it('an unknown ?view= is normalised to the default view with a replace', () => {
    open('/debate/d1?view=nonsense');
    const before = navHistory.entries().length;
    const { result } = renderHook(() => useDebateView('d1', false));
    expect(result.current.view).toBe('brief');
    expect(navHistory.current()?.path).toBe('/debate/d1?view=brief');
    expect(navHistory.entries().length).toBe(before);
  });

  it('switching pushes a history entry carrying ?view=, keeping the other parameters; Back returns to the previous view', () => {
    open('/debate/d1?community=1&view=brief');
    const { result } = renderHook(() => useDebateView('d1', true));
    const before = navHistory.entries().length;
    act(() => result.current.setView('transcript'));
    expect(result.current.view).toBe('transcript');
    expect(navHistory.current()?.path).toBe('/debate/d1?community=1&view=transcript');
    expect(navHistory.entries().length).toBe(before + 1);
    act(() => navHistory.back());
    expect(navHistory.current()?.path).toBe('/debate/d1?community=1&view=brief');
    expect(result.current.view).toBe('brief');
    act(() => navHistory.forward());
    expect(result.current.view).toBe('transcript');
  });

  it('switching to the view already shown adds no entry; the Report cannot be chosen without a synthesis', () => {
    open('/debate/d1?view=brief');
    const { result } = renderHook(() => useDebateView('d1', false));
    const n = navHistory.entries().length;
    act(() => result.current.setView('brief'));
    expect(navHistory.entries().length).toBe(n);
    act(() => result.current.setView('report'));
    expect(result.current.view).toBe('brief');
    expect(navHistory.entries().length).toBe(n);
  });

  it('keeps the view when the entry loses its query (the nav subscriber rewrites a community debate\'s path)', () => {
    open('/debate/d1?community=1&view=transcript');
    const { result, rerender } = renderHook(() => useDebateView('d1', true));
    navHistory.replace({ path: '/debate/d1?community=1', placeKey: KEY, label: 'Debate: One' });
    rerender();
    expect(result.current.view).toBe('transcript');
  });

  it('another debate starts from its own entry, not the previous debate\'s view', () => {
    open('/debate/d1?view=transcript');
    const { result, rerender } = renderHook(({ id }) => useDebateView(id, true), { initialProps: { id: 'd1' } });
    expect(result.current.view).toBe('transcript');
    navHistory.push({ path: '/debate/d2?view=brief', placeKey: 'debate:d2', label: 'Debate: Two' });
    rerender({ id: 'd2' });
    expect(result.current.view).toBe('brief');
  });

  it('does not write another place\'s entry: a switch while a different place is current is ignored by the history', () => {
    open('/debate/d1?view=brief');
    const { result } = renderHook(() => useDebateView('d1', true));
    navHistory.push({ path: '/chat', placeKey: 'chat:none', label: 'Chat' });
    const n = navHistory.entries().length;
    act(() => result.current.setView('transcript'));
    expect(navHistory.entries().length).toBe(n);
    expect(navHistory.current()?.path).toBe('/chat');
  });

  it('Back and Forward landing on another place\'s entry do not change the view', () => {
    open('/debate/d1?view=brief');
    const { result } = renderHook(() => useDebateView('d1', true));
    act(() => { navHistory.push({ path: '/chat/c1?view=transcript', placeKey: 'chat:c1', label: 'Chat' }); });
    expect(result.current.view).toBe('brief');
    act(() => navHistory.back());
    expect(result.current.view).toBe('brief');
  });

  it('?view=report with no synthesis is replaced by ?view=brief, and a synthesis arriving later does not switch the page', () => {
    open('/debate/d1?view=report');
    const before = navHistory.entries().length;
    const { result, rerender } = renderHook(({ has }) => useDebateView('d1', has), { initialProps: { has: false } });
    expect(result.current.view).toBe('brief');
    expect(navHistory.current()?.path).toBe('/debate/d1?view=brief');
    expect(navHistory.entries().length).toBe(before);
    rerender({ has: true });
    expect(result.current.view).toBe('brief');
    expect(navHistory.current()?.path).toBe('/debate/d1?view=brief');
  });

  describe('fallbacks are logged', () => {
    it('a Report asked for with no synthesis warns once, naming the view shown', () => {
      const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
      open('/debate/d1?view=report');
      renderHook(() => useDebateView('d1', false));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toBe('useDebateView');
      expect(warn.mock.calls[0][2]).toMatch(/report.*brief/);
      warn.mockRestore();
    });
    it('an unknown ?view= warns once', () => {
      const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
      open('/debate/d1?view=nonsense');
      renderHook(() => useDebateView('d1', true));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][2]).toMatch(/unknown/);
      warn.mockRestore();
    });
    it('a missing ?view= and a valid one do not warn', () => {
      const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
      open('/debate/d1');
      renderHook(() => useDebateView('d1', true));
      open('/debate/d1?view=transcript');
      renderHook(() => useDebateView('d1', true));
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });
});

describe('useDebateView: the Terms view (t/1809)', () => {
  it('opens ?view=terms when the debate has terms (a deep link)', () => {
    open('/debate/d1?view=terms');
    const { result } = renderHook(() => useDebateView('d1', true, true));
    expect(result.current.view).toBe('terms');
    expect(navHistory.current()?.path).toBe('/debate/d1?view=terms');
  });
  it('?view=terms with no terms is the Report (or the Brief) and is rewritten with a replace', () => {
    open('/debate/d1?view=terms');
    const before = navHistory.entries().length;
    const { result } = renderHook(() => useDebateView('d1', true, false));
    expect(result.current.view).toBe('report');
    expect(navHistory.current()?.path).toBe('/debate/d1?view=report');
    expect(navHistory.entries().length).toBe(before);
  });
  it('a switch to Terms pushes one Back step; with no terms it is refused', () => {
    open('/debate/d1?view=brief');
    const { result, rerender } = renderHook(({ t }) => useDebateView('d1', true, t), { initialProps: { t: true } });
    const before = navHistory.entries().length;
    act(() => result.current.setView('terms'));
    expect(result.current.view).toBe('terms');
    expect(navHistory.entries().length).toBe(before + 1);
    expect(navHistory.current()?.path).toBe('/debate/d1?view=terms');
    act(() => result.current.setView('brief'));
    rerender({ t: false });
    const n = navHistory.entries().length;
    act(() => result.current.setView('terms'));
    expect(navHistory.entries().length).toBe(n);
  });
});

describe('useDebateView: How (details) (t/1812)', () => {
  it('reads the item and heading from the entry on open (a deep link), and ?view=how is always available', () => {
    open('/debate/d1?view=how&how=transcript&at=x');
    const { result } = renderHook(() => useDebateView('d1', false, false));
    expect(result.current.view).toBe('how');
    expect(result.current.how).toMatchObject({ item: 'transcript', at: 'x' });
  });
  it('setHow pushes one Back step with the item; Back restores the previous view', () => {
    open('/debate/d1?view=brief');
    const { result } = renderHook(() => useDebateView('d1', true, false));
    const before = navHistory.entries().length;
    act(() => result.current.setHow('gaps'));
    expect(result.current.view).toBe('how');
    expect(result.current.how.item).toBe('gaps');
    expect(navHistory.entries().length).toBe(before + 1);
    expect(navHistory.current()?.path).toBe('/debate/d1?view=how&how=gaps');
    act(() => result.current.setHow('theory', 'gaps'));
    expect(navHistory.current()?.path).toBe('/debate/d1?view=how&how=theory&at=gaps');
  });
  it('normaliseHow rewrites an unknown item to the theory page with a replace (no Back step)', () => {
    open('/debate/d1?view=how&how=nonsense');
    const { result } = renderHook(() => useDebateView('d1', true, false));
    const before = navHistory.entries().length;
    act(() => result.current.normaliseHow('theory'));
    expect(navHistory.current()?.path).toBe('/debate/d1?view=how&how=theory');
    expect(navHistory.entries().length).toBe(before);
    expect(result.current.how.item).toBe('theory');
  });
});
