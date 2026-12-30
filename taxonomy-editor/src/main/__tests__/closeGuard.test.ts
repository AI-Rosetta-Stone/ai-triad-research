// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3504: the dialog a closing window shows, in Design's words, and what each answer does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: unknown[]) => void;
const h = vi.hoisted(() => ({ app: {} as Record<string, Listener>, windows: [] as unknown[], answer: 0, shown: [] as Record<string, unknown>[] }));
vi.mock('electron', () => ({
  app: { on: (name: string, listener: Listener) => { h.app[name] = listener; } },
  BrowserWindow: { getAllWindows: () => h.windows, getFocusedWindow: () => null },
  dialog: { showMessageBoxSync: (_win: unknown, options: Record<string, unknown>) => { h.shown.push(options); return h.answer; } },
}));

function open(id: number) {
  const on: Record<string, Listener> = {};
  const win = { isDestroyed: () => false, on: (name: string, l: Listener) => { on[name] = l; }, webContents: { id, on: (name: string, l: Listener) => { on[name] = l; } } };
  h.windows.push(win);
  h.app['browser-window-created']({}, win);
  const fire = (name: string) => { const event = { preventDefault: vi.fn() }; on[name](event); return event.preventDefault; };
  return { close: () => fire('close'), unload: () => fire('will-prevent-unload') };
}

/** What `app.quit()` does: `before-quit` first and, unless that is prevented, `close` to every window while all are listed. */
function quit(windows: ReturnType<typeof open>[]): boolean {
  const event = { preventDefault: vi.fn() };
  h.app['before-quit'](event);
  if (event.preventDefault.mock.calls.length) return false;
  return windows.map((w) => w.close().mock.calls.length === 0).every(Boolean);
}

async function guarded(running: () => boolean) {
  const { installCloseGuard } = await import('../closeGuard.js');
  const { registerJob } = await import('../runningWork.js');
  registerJob('A topic setup step is still running.', running);
  installCloseGuard();
}

describe('quitting with two windows open (t/3504)', () => {
  it('asks once about running work, and Stay keeps every window', async () => {
    await guarded(() => true);
    const windows = [open(1), open(2)];
    expect(quit(windows)).toBe(false);
    expect(h.shown).toHaveLength(1);
    expect(h.shown[0]).toMatchObject({ detail: 'A topic setup step is still running.', buttons: ['Stay', 'Close anyway'] });
    // Stay leaves no trace: one of two windows still closes without a word, since the app and the step go on.
    expect(windows[1].close()).not.toHaveBeenCalled();
    expect(h.shown).toHaveLength(1);
  });

  it('asks once, and "Close anyway" lets every window and its page go', async () => {
    await guarded(() => true);
    const windows = [open(1), open(2)];
    h.answer = 1;
    expect(quit(windows)).toBe(true);
    expect(h.shown).toHaveLength(1);
    for (const w of windows) expect(w.unload()).toHaveBeenCalled();
  });

  it('names what a window holds with the running work, and asks nothing when nothing is at risk', async () => {
    let running = false;
    await guarded(() => running);
    const { setWindowReason } = await import('../runningWork.js');
    const windows = [open(1), open(2)];
    expect(quit(windows)).toBe(true);
    expect(h.shown).toEqual([]);
    running = true;
    setWindowReason(2, 'edits');
    expect(quit(windows)).toBe(false);
    expect(h.shown[0]).toMatchObject({ detail: 'There are unsaved taxonomy edits.\nA topic setup step is still running.' });
  });

  it('does not ask again once the last window has closed and the app quits by itself', async () => {
    await guarded(() => true);
    h.answer = 1;
    const win = open(1);
    expect(win.close()).not.toHaveBeenCalled();
    h.windows = [];
    expect(quit([])).toBe(true);
    expect(h.shown).toHaveLength(1);
  });
});

beforeEach(() => { vi.resetModules(); h.windows = []; h.shown = []; h.answer = 0; });

describe('closing a window', () => {
  it('stays on the default answer, and lets the page go after "Close anyway"', async () => {
    const { installCloseGuard } = await import('../closeGuard.js');
    const { registerJob } = await import('../runningWork.js');
    registerJob('A topic setup step is still running.', () => true);
    installCloseGuard();
    const win = open(1);

    expect(win.close()).toHaveBeenCalled();
    expect(win.unload()).not.toHaveBeenCalled();
    expect(h.shown[0]).toMatchObject({
      title: 'Close Rosetta Stone?', message: 'Closing the app will lose or stop this:',
      detail: 'A topic setup step is still running.', buttons: ['Stay', 'Close anyway'], defaultId: 0, cancelId: 0,
    });

    h.answer = 1;
    expect(win.close()).not.toHaveBeenCalled();
    expect(win.unload()).toHaveBeenCalled();
  });

  it('asks nothing about running work while another window keeps the app open', async () => {
    const { installCloseGuard } = await import('../closeGuard.js');
    const { registerJob } = await import('../runningWork.js');
    registerJob('A topic setup step is still running.', () => true);
    installCloseGuard();
    const main = open(1);
    open(2);
    expect(main.close()).not.toHaveBeenCalled();
    expect(h.shown).toEqual([]);
  });
});

describe('closing waits for a running save (t/3709)', () => {
  afterEach(() => { vi.useRealTimers(); });

  async function savingWindow() {
    vi.useFakeTimers();
    await guarded(() => false);
    const { setSaveRunning } = await import('../savingWork.js');
    const sent: string[] = [];
    const window = open(1);
    const win = h.windows[h.windows.length - 1] as { webContents: { send?: (c: string) => void }; close?: () => void };
    win.webContents.send = (channel) => sent.push(channel);
    const closed = vi.fn(() => { window.close(); });
    win.close = closed;
    setSaveRunning(1, true);
    return { window, sent, closed, done: () => setSaveRunning(1, false) };
  }

  it('holds the close without asking, says so after 1 s, and closes when the save ends', async () => {
    const { window, sent, closed, done } = await savingWindow();
    expect(window.close()).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(900);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(sent).toEqual(['closing-after-save']);
    expect(closed).not.toHaveBeenCalled();
    done();
    await vi.advanceTimersByTimeAsync(100);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed.mock.results[0].type).toBe('return');
    expect(h.shown).toEqual([]);
  });

  it.each([['worked', null, 0], ['failed', 'edits', 1]] as const)('asks only after the save: one that %s', async (_how, reasonAfter, questions) => {
    const { window, closed, done } = await savingWindow();
    const { setWindowReason } = await import('../runningWork.js');
    setWindowReason(1, 'edits'); // still unsaved while the save runs
    window.close();
    expect(h.shown).toEqual([]);
    setWindowReason(1, reasonAfter);
    done();
    await vi.advanceTimersByTimeAsync(100);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(h.shown).toHaveLength(questions);
  });

  it('a save that never ends is given 30 s, then the window closes', async () => {
    const { window, closed } = await savingWindow();
    window.close();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(closed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(window.close()).toHaveBeenCalled(); // still saving: a later close waits again
  });

  it('a quit waits for an embeddings write, then quits', async () => {
    vi.useFakeTimers();
    await guarded(() => false);
    const { withEmbeddingsTurn } = await import('../embeddingsQueue.js');
    let finish = (): void => {};
    void withEmbeddingsTurn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const quitAgain = vi.fn();
    (await import('electron')).app.quit = quitAgain;
    open(1);
    const event = { preventDefault: vi.fn() };
    h.app['before-quit'](event);
    expect(event.preventDefault).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(quitAgain).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(quitAgain).toHaveBeenCalledTimes(1);
  });
});
