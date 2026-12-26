// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3504: the dialog a closing window shows, in Design's words, and what each answer does.

import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: unknown[]) => void;
const h = vi.hoisted(() => ({ created: undefined as undefined | Listener, windows: [] as unknown[], answer: 0, shown: [] as Record<string, unknown>[] }));
vi.mock('electron', () => ({
  app: { on: (_name: string, listener: Listener) => { h.created = listener; } },
  BrowserWindow: { getAllWindows: () => h.windows },
  dialog: { showMessageBoxSync: (_win: unknown, options: Record<string, unknown>) => { h.shown.push(options); return h.answer; } },
}));

function open(id: number) {
  const on: Record<string, Listener> = {};
  const win = { isDestroyed: () => false, on: (name: string, l: Listener) => { on[name] = l; }, webContents: { id, on: (name: string, l: Listener) => { on[name] = l; } } };
  h.windows.push(win);
  h.created!({}, win);
  const fire = (name: string) => { const event = { preventDefault: vi.fn() }; on[name](event); return event.preventDefault; };
  return { close: () => fire('close'), unload: () => fire('will-prevent-unload') };
}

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
