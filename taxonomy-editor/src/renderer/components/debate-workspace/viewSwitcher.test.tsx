// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §3): links that name a statement or the Report switch the view first, then land once the target is mounted.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fallbackWarn from './fallbackWarn';
import { registerViewSwitcher, whenEntryMounted, goToReport } from './viewSwitcher';

let unregister: (() => void) | null = null;
const addEl = (id: string) => { const el = document.createElement('div'); el.id = id; document.body.appendChild(el); return el; };

beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] }); });
afterEach(() => {
  unregister?.(); unregister = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const frames = (n: number) => { for (let i = 0; i < n; i++) vi.advanceTimersByTime(20); };

describe('whenEntryMounted', () => {
  it('switches to the Transcript once when the card is absent, and runs `then` after the card appears', () => {
    const spy = vi.fn(); unregister = registerViewSwitcher(spy);
    const then = vi.fn();
    whenEntryMounted('e1', then);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('transcript');
    frames(3);
    expect(then).not.toHaveBeenCalled();
    const el = addEl('debate-entry-e1');
    frames(2);
    expect(then).toHaveBeenCalledTimes(1);
    expect(then).toHaveBeenCalledWith(el);
  });

  it('does not switch when the card is already on the page', () => {
    const spy = vi.fn(); unregister = registerViewSwitcher(spy);
    const el = addEl('debate-entry-e1');
    const then = vi.fn();
    whenEntryMounted('e1', then);
    expect(spy).not.toHaveBeenCalled();
    frames(2);
    expect(then).toHaveBeenCalledWith(el);
  });

  it('gives up silently with no switcher registered, and after a bounded wait (30 frames) when no card appears', () => {
    const then = vi.fn();
    expect(() => whenEntryMounted('e1', then)).not.toThrow();
    frames(60);
    addEl('debate-entry-e1');
    frames(5);
    expect(then).not.toHaveBeenCalled();
  });

  it('keeps waiting for a card that mounts a few frames after the switch', () => {
    const spy = vi.fn(); unregister = registerViewSwitcher(spy);
    const then = vi.fn();
    whenEntryMounted('e1', then);
    frames(10);
    addEl('debate-entry-e1');
    frames(2);
    expect(then).toHaveBeenCalledTimes(1);
  });
});

describe('goToReport', () => {
  it('switches to the Report when its top is absent, then scrolls to it once mounted', () => {
    const spy = vi.fn(); unregister = registerViewSwitcher(spy);
    const scroll = vi.fn();
    goToReport(scroll);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('report');
    const el = addEl('synthesis-v2-top');
    frames(2);
    expect(scroll).toHaveBeenCalledWith(el);
  });

  it('does not switch when the Report top is already on the page', () => {
    const spy = vi.fn(); unregister = registerViewSwitcher(spy);
    const el = addEl('synthesis-v2-top');
    const scroll = vi.fn();
    goToReport(scroll);
    expect(spy).not.toHaveBeenCalled();
    frames(2);
    expect(scroll).toHaveBeenCalledWith(el);
  });

  it('gives up silently with no switcher and no target', () => {
    const scroll = vi.fn();
    expect(() => goToReport(scroll)).not.toThrow();
    frames(60);
    expect(scroll).not.toHaveBeenCalled();
  });
});

describe('registerViewSwitcher', () => {
  it('unregistering an old switcher leaves a newer one in place', () => {
    const oldFn = vi.fn(); const newFn = vi.fn();
    const offOld = registerViewSwitcher(oldFn);
    unregister = registerViewSwitcher(newFn);
    offOld();
    whenEntryMounted('e1', vi.fn());
    expect(newFn).toHaveBeenCalledWith('transcript');
    expect(oldFn).not.toHaveBeenCalled();
  });

  it('unregistering the current switcher clears it', () => {
    const fn = vi.fn();
    registerViewSwitcher(fn)();
    whenEntryMounted('e1', vi.fn());
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('giving up is not silent', () => {
  it('whenEntryMounted and goToReport warn once when the target never appears', () => {
    const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
    whenEntryMounted('e9', vi.fn());
    goToReport(vi.fn());
    frames(60);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][2]).toContain('e9');
    warn.mockRestore();
  });
  it('does not warn when the target appears', () => {
    const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
    addEl('debate-entry-e1');
    whenEntryMounted('e1', vi.fn());
    frames(3);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
