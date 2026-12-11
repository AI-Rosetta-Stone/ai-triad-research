// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1994: the scroll position survives the silent service-worker reload (t/1988) and is restored once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const record = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

const m = await import('../reloadScroll');

/** jsdom has no layout: give an element the box a browser would. */
function box(el: HTMLElement, o: { client: [number, number]; scrollHeight: number; scrollTop?: number; overflow?: string }): HTMLElement {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: o.client[0] });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: o.client[1] });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => o.scrollHeight, set: () => undefined });
  el.scrollTop = o.scrollTop ?? 0;
  el.style.overflowY = o.overflow ?? 'auto';
  return el;
}
function build(): { root: HTMLElement; pane: HTMLElement; side: HTMLElement } {
  document.body.innerHTML = '<div class="app"><nav class="side"></nav><main class="main"><div class="detail-panel"></div></main></div>';
  const root = document.body;
  const side = box(root.querySelector('.side') as HTMLElement, { client: [200, 600], scrollHeight: 2000, scrollTop: 50 });
  const pane = box(root.querySelector('.detail-panel') as HTMLElement, { client: [900, 700], scrollHeight: 6000, scrollTop: 1234 });
  return { root, pane, side };
}

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear(); record.mockClear();
  m.__resetReloadScrollForTests();
  window.history.replaceState({}, '', '/statement/d1?x=1');
});
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('saving before the reload', () => {
  it('saves the LARGEST scrolled scroller (not the sidebar) under this page, with its DOM path', () => {
    const { root } = build();
    expect(m.saveScrollForReload(root, 1000)).toBe(true);
    const saved = JSON.parse(sessionStorage.getItem(m.RELOAD_SCROLL_KEY) as string);
    expect(saved).toEqual({ page: '/statement/d1?x=1', path: 'div.app:nth-child(1) > main.main:nth-child(2) > div.detail-panel:nth-child(1)', top: 1234, at: 1000 });
  });

  it('a pane with overflow: scroll counts as a scroller too', () => {
    const { root, pane, side } = build();
    side.scrollTop = 0; pane.style.overflowY = 'scroll';
    expect(m.saveScrollForReload(root, 5)).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(m.RELOAD_SCROLL_KEY) as string).top).toBe(1234);
  });

  it('saves nothing when nothing is scrolled down, or the element cannot scroll (overflow hidden)', () => {
    const { root, pane, side } = build();
    pane.scrollTop = 0; side.scrollTop = 0;
    expect(m.saveScrollForReload(root)).toBe(false);
    pane.scrollTop = 900; pane.style.overflowY = 'hidden';
    side.scrollTop = 0;
    expect(m.saveScrollForReload(root)).toBe(false);
    expect(sessionStorage.getItem(m.RELOAD_SCROLL_KEY)).toBeNull();
  });

  it('a storage failure is recorded as a warning and never thrown', () => {
    const { root } = build();
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(m.saveScrollForReload(root)).toBe(false);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'reloadScroll', level: 'warn' }));
    spy.mockRestore();
  });
});

describe('reading the saved position', () => {
  const put = (o: Partial<m.SavedScroll>) => sessionStorage.setItem(m.RELOAD_SCROLL_KEY, JSON.stringify({ page: '/statement/d1?x=1', path: 'p', top: 500, at: 1000, ...o }));

  it('returns it for this page while fresh', () => { put({}); expect(m.readSavedScroll(1000 + m.MAX_AGE_MS)?.top).toBe(500); });
  it('drops one older than the max age', () => { put({}); expect(m.readSavedScroll(1000 + m.MAX_AGE_MS + 1)).toBeNull(); });
  it('drops one for another page (path or query)', () => {
    put({ page: '/statement/d2?x=1' }); expect(m.readSavedScroll(1000)).toBeNull();
    put({ page: '/statement/d1' }); expect(m.readSavedScroll(1000)).toBeNull();
  });
  it.each([
    ['a non-numeric top', { top: '500' }],
    ['a missing top', { top: undefined }],
    ['a non-numeric at', { at: '1000' }],
    ['a missing at', { at: undefined }],
    ['a non-string page', { page: 42 }],
    ['a missing page', { page: undefined }],
    ['a non-string path', { path: 7 }],
    ['a missing path', { path: undefined }],
  ])('rejects a stored record with %s (every field is checked on its own, Quality p/418#25)', (_name, bad) => {
    sessionStorage.setItem(m.RELOAD_SCROLL_KEY, JSON.stringify({ page: '/statement/d1?x=1', path: 'p', top: 500, at: 1000, ...bad }));
    expect(m.readSavedScroll(1000)).toBeNull();
  });

  it('accepts a well-formed record (so the rejections above are about the one bad field)', () => {
    sessionStorage.setItem(m.RELOAD_SCROLL_KEY, JSON.stringify({ page: '/statement/d1?x=1', path: 'p', top: 500, at: 1000 }));
    expect(m.readSavedScroll(1000)).toEqual({ page: '/statement/d1?x=1', path: 'p', top: 500, at: 1000 });
  });

  it('drops malformed values and a zero position', () => {
    sessionStorage.setItem(m.RELOAD_SCROLL_KEY, '{not json'); expect(m.readSavedScroll(1000)).toBeNull();
    put({ top: 0 }); expect(m.readSavedScroll(1000)).toBeNull();
    sessionStorage.setItem(m.RELOAD_SCROLL_KEY, JSON.stringify({ page: '/statement/d1?x=1', top: '5', at: 1000, path: '' })); expect(m.readSavedScroll(1000)).toBeNull();
  });
});

describe('restoring after the load', () => {
  const seed = (root: HTMLElement, at = Date.now()) => { sessionStorage.setItem(m.RELOAD_SCROLL_KEY, JSON.stringify({ page: '/statement/d1?x=1', path: 'div.app:nth-child(1) > main.main:nth-child(2) > div.detail-panel:nth-child(1)', top: 1234, at })); void root; };

  it('restores at once when the content is already tall enough, and clears the key', () => {
    const { root, pane } = build(); pane.scrollTop = 0;
    seed(root);
    m.restoreScrollAfterReload(root);
    expect(pane.scrollTop).toBe(1234);
    expect(sessionStorage.getItem(m.RELOAD_SCROLL_KEY)).toBeNull();
  });

  it('waits for late content: not restored while too short, restored on the poll after it grows', async () => {
    document.body.innerHTML = '<div class="app"><nav class="side"></nav><main class="main"><div class="detail-panel"></div></main></div>';
    const root = document.body;
    let height = 300;
    const pane = root.querySelector('.detail-panel') as HTMLElement;
    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 900 });
    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 700 });
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => height });
    seed(root);
    m.restoreScrollAfterReload(root);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pane.scrollTop).toBe(0);
    height = 6000;
    await vi.advanceTimersByTimeAsync(m.RESTORE_POLL_MS);
    expect(pane.scrollTop).toBe(1234);
  });

  it('waits until the pane can actually REACH the position: scrollHeight must be at least top + visible height', async () => {
    document.body.innerHTML = '<div class="app"><nav class="side"></nav><main class="main"><div class="detail-panel"></div></main></div>';
    const root = document.body; let height = 1500; // above the top (1234) but not above top + 700
    const pane = root.querySelector('.detail-panel') as HTMLElement;
    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 700 });
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => height });
    seed(root);
    m.restoreScrollAfterReload(root);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pane.scrollTop).toBe(0);
    height = 1234 + 700;
    await vi.advanceTimersByTimeAsync(m.RESTORE_POLL_MS);
    expect(pane.scrollTop).toBe(1234);
  });

  it('never moves a reader who has already scrolled the pane: no jump when the content later becomes tall enough', async () => {
    document.body.innerHTML = '<div class="app"><nav class="side"></nav><main class="main"><div class="detail-panel"></div></main></div>';
    const root = document.body; let height = 300;
    const pane = root.querySelector('.detail-panel') as HTMLElement;
    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 700 });
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => height });
    seed(root);
    m.restoreScrollAfterReload(root);
    await vi.advanceTimersByTimeAsync(1_000);
    pane.scrollTop = 40;                              // the reader scrolls on their own in the first seconds
    height = 6000;
    await vi.advanceTimersByTimeAsync(m.RESTORE_POLL_MS * 4);
    expect(pane.scrollTop).toBe(40);
    expect(vi.getTimerCount()).toBe(0);               // and the restore has stopped
  });

  it('a pane the browser already restored (scrollTop above 0 at the first attempt) is left alone', () => {
    const { root, pane } = build(); pane.scrollTop = 777;
    sessionStorage.setItem(m.RELOAD_SCROLL_KEY, JSON.stringify({ page: '/statement/d1?x=1', path: 'div.app:nth-child(1) > main.main:nth-child(2) > div.detail-panel:nth-child(1)', top: 1234, at: Date.now() }));
    m.restoreScrollAfterReload(root);
    expect(pane.scrollTop).toBe(777);
  });

  it('gives up after the limit and never restores later', async () => {
    document.body.innerHTML = '<div class="app"><nav class="side"></nav><main class="main"><div class="detail-panel"></div></main></div>';
    const root = document.body; let height = 300;
    const pane = root.querySelector('.detail-panel') as HTMLElement;
    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 700 });
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => height });
    seed(root);
    m.restoreScrollAfterReload(root);
    await vi.advanceTimersByTimeAsync(m.RESTORE_GIVE_UP_MS + 1_000);
    height = 6000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pane.scrollTop).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs once per page load: a second call does not replay, and the key is gone after the first', () => {
    const { root, pane } = build(); pane.scrollTop = 0;
    seed(root);
    m.restoreScrollAfterReload(root);
    pane.scrollTop = 10;
    seed(root);
    m.restoreScrollAfterReload(root);
    expect(pane.scrollTop).toBe(10);
  });

  it('nothing saved, a stale save or another page restores nothing', () => {
    const { root, pane } = build(); pane.scrollTop = 0;
    m.restoreScrollAfterReload(root);
    expect(pane.scrollTop).toBe(0);
    m.__resetReloadScrollForTests();
    seed(root, Date.now() - m.MAX_AGE_MS - 5_000);
    m.restoreScrollAfterReload(root);
    expect(pane.scrollTop).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
