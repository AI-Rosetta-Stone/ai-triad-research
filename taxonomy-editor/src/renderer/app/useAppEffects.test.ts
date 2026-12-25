// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { topicWrapper } from '../topic/testing';

const apiMock = vi.hoisted(() => ({
  onReloadTaxonomy: vi.fn(), onFocusNode: vi.fn(), captureScreenshot: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: apiMock }));
const loadAll = vi.fn();
const navigateToNode = vi.fn();
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ loadAll, navigateToNode }) } }));
const flags: Record<string, boolean> = {};
vi.mock('../hooks/useFeatureFlags', () => ({ useFlag: (k: string) => !!flags[k] }));

import {
  useReloadTaxonomyRequests, useFocusNodeRequests, useThemeEffect, usePaneSpacingAttr, useBreakpointAttr, useTouchAttr, useScreenshotHotkey, useOpedsFlag,
} from './useAppEffects';

let prefersDark = false;
const listeners: Array<() => void> = [];
beforeEach(() => {
  vi.clearAllMocks();
  listeners.length = 0;
  document.head.innerHTML = '<meta name="theme-color" content="#000">';
  window.matchMedia = vi.fn().mockImplementation(() => ({
    get matches() { return prefersDark; },
    addEventListener: (_: string, h: () => void) => listeners.push(h),
    removeEventListener: (_: string, h: () => void) => { const i = listeners.indexOf(h); if (i >= 0) listeners.splice(i, 1); },
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => { for (const k of Object.keys(flags)) delete flags[k]; });

describe('app effects (t/1581)', () => {
  it('menu reload: subscribes, reloads with force, unsubscribes on unmount', () => {
    const unsub = vi.fn();
    apiMock.onReloadTaxonomy.mockImplementation((cb: () => void) => { cb(); return unsub; });
    const { unmount } = renderHook(() => useReloadTaxonomyRequests());
    expect(loadAll).toHaveBeenCalledWith(true);
    unmount();
    expect(unsub).toHaveBeenCalled();
  });

  it('focus-node: a known prefix navigates to its tab, an unknown one does nothing', () => {
    let cb: (id: string) => void = () => {};
    apiMock.onFocusNode.mockImplementation((c: (id: string) => void) => { cb = c; return vi.fn(); });
    renderHook(() => useFocusNodeRequests(), { wrapper: topicWrapper() });
    cb('acc-beliefs-001');
    expect(navigateToNode).toHaveBeenLastCalledWith('accelerationist', 'acc-beliefs-001');
    cb('conflict-3');
    expect(navigateToNode).toHaveBeenLastCalledWith('conflicts', 'conflict-3');
    cb('pol-9');
    expect(navigateToNode).toHaveBeenLastCalledWith('situations', 'pol-9');
    navigateToNode.mockClear();
    cb('nope-1');
    expect(navigateToNode).not.toHaveBeenCalled();
  });

  it('theme: an explicit scheme is set with its colour; system follows the OS and its changes; the listener is removed on unmount', () => {
    const { rerender, unmount } = renderHook(({ s }) => useThemeEffect(s), { initialProps: { s: 'harvard' } });
    expect(document.documentElement.getAttribute('data-theme')).toBe('harvard');
    expect(document.querySelector('meta[name="theme-color"]')!.getAttribute('content')).toBe('#A51C30');
    prefersDark = true;
    rerender({ s: 'system' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')!.getAttribute('content')).toBe('#111827');
    prefersDark = false;
    listeners.forEach(h => h());
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    unmount();
    expect(listeners.length).toBe(0);
  });

  it('theme: an OS change is ignored when the scheme is not system', () => {
    renderHook(() => useThemeEffect('bkc'));
    prefersDark = true;
    listeners.forEach(h => h());
    expect(document.documentElement.getAttribute('data-theme')).toBe('bkc');
  });

  it('pane spacing, breakpoint and touch attributes follow their values', () => {
    const { rerender } = renderHook(({ p, b, t }) => { usePaneSpacingAttr(p); useBreakpointAttr(b); useTouchAttr(t); }, { initialProps: { p: 'compact', b: 'phone', t: true } });
    const el = document.documentElement;
    expect([el.getAttribute('data-pane-spacing'), el.getAttribute('data-breakpoint'), el.getAttribute('data-touch')]).toEqual(['compact', 'phone', 'true']);
    rerender({ p: 'roomy', b: 'desktop', t: false });
    expect([el.getAttribute('data-pane-spacing'), el.getAttribute('data-breakpoint'), el.getAttribute('data-touch')]).toEqual(['roomy', 'desktop', 'false']);
  });

  it('screenshot hotkey: Ctrl/Cmd+Shift+S captures 960x600 and prevents default; other keys do nothing; removed on unmount', () => {
    const { unmount } = renderHook(() => useScreenshotHotkey());
    const press = (init: KeyboardEventInit) => { const e = new KeyboardEvent('keydown', { cancelable: true, ...init }); window.dispatchEvent(e); return e; };
    const e1 = press({ key: 'S', ctrlKey: true, shiftKey: true });
    expect(e1.defaultPrevented).toBe(true);
    expect(apiMock.captureScreenshot).toHaveBeenCalledWith({ width: 960, height: 600 });
    press({ key: 'S', metaKey: true, shiftKey: true });
    expect(apiMock.captureScreenshot).toHaveBeenCalledTimes(2);
    press({ key: 'S', ctrlKey: true });
    press({ key: 's', ctrlKey: true, shiftKey: true });
    press({ key: 'S', shiftKey: true });
    expect(apiMock.captureScreenshot).toHaveBeenCalledTimes(2);
    unmount();
    press({ key: 'S', ctrlKey: true, shiftKey: true });
    expect(apiMock.captureScreenshot).toHaveBeenCalledTimes(2);
  });

  it('opeds flag: either build flag turns it on', () => {
    expect(renderHook(() => useOpedsFlag()).result.current).toBe(false);
    flags['env-electron-opeds'] = true;
    expect(renderHook(() => useOpedsFlag()).result.current).toBe(true);
    flags['env-electron-opeds'] = false; flags['env-web-opeds'] = true;
    expect(renderHook(() => useOpedsFlag()).result.current).toBe(true);
  });
});
