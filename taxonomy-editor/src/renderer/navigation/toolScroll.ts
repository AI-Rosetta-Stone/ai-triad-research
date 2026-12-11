// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936 (docs/ux/navigation-tool-memory.md section 3): the main pane's scroll is part of a tool's last state. Captured when the
// user leaves the tool; restored once the content has loaded, clamped to the content height. The quick-pass rule (a place left
// within 2 s of opening keeps no scroll) lives in toolMemory.scrollToKeep.

const PANE_SELECTOR = '.tab-content';
const POLL_MS = 100;
const GIVE_UP_MS = 4000;

/** The element that scrolls the tool's content: the main pane, or the first scrolled descendant when the pane itself does not scroll. */
function scroller(root: ParentNode): HTMLElement | null {
  const pane = root.querySelector<HTMLElement>(PANE_SELECTOR);
  if (!pane) return null;
  if (pane.scrollTop > 0 || pane.scrollHeight > pane.clientHeight) return pane;
  for (const el of Array.from(pane.querySelectorAll<HTMLElement>('*'))) {
    if (el.scrollTop > 0) return el;
  }
  return pane;
}

/** The current main-pane scroll (0 when there is no pane). */
export function capturePaneScroll(root: ParentNode = document): number {
  return scroller(root)?.scrollTop ?? 0;
}

/** `target` limited to what the content can scroll to. */
export function clampScroll(target: number, scrollHeight: number, clientHeight: number): number {
  const max = Math.max(0, scrollHeight - clientHeight);
  return Math.min(Math.max(0, target), max);
}

/**
 * Scrolls the pane to `target` once the content is tall enough to reach it, or to its end after `GIVE_UP_MS` (clamped).
 * The user scrolling meanwhile (wheel, touch, keys) cancels the restore. Returns a cancel function.
 */
export function restorePaneScroll(target: number, root: ParentNode = document): () => void {
  if (!(target > 0)) return () => {};
  let done = false;
  let waited = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    done = true;
    if (timer !== null) clearTimeout(timer);
    window.removeEventListener('wheel', stop);
    window.removeEventListener('touchstart', stop);
    window.removeEventListener('keydown', stop);
  };
  const tick = () => {
    if (done) return;
    const el = scroller(root);
    const reachable = el ? el.scrollHeight - el.clientHeight >= target : false;
    if (el && (reachable || waited >= GIVE_UP_MS)) {
      const top = clampScroll(target, el.scrollHeight, el.clientHeight);
      if (typeof el.scrollTo === 'function') el.scrollTo({ top, behavior: 'auto' });
      else el.scrollTop = top;
      stop();
      return;
    }
    if (waited >= GIVE_UP_MS) { stop(); return; }
    waited += POLL_MS;
    timer = setTimeout(tick, POLL_MS);
  };
  // Armed on the first tick, not now: the keydown or click that started this restore is still bubbling and would cancel it.
  timer = setTimeout(() => {
    if (done) return;
    window.addEventListener('wheel', stop, { once: true });
    window.addEventListener('touchstart', stop, { once: true });
    window.addEventListener('keydown', stop, { once: true });
    tick();
  }, POLL_MS);
  return stop;
}
