// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3365: a terminal in which something has been run is named before a restart ends it.

import { describe, it, expect, vi } from 'vitest';

const H = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  data: (_text: string) => {},
  exit: () => {},
}));
vi.mock('electron', () => ({ ipcMain: { handle: (c: string, l: (...a: unknown[]) => unknown) => H.handlers.set(c, l) } }));
vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
vi.mock('../fileIO.js', () => ({ PROJECT_ROOT: '/fake/root' }));
vi.mock('node-pty', () => ({
  spawn: () => ({
    write: () => {}, resize: () => {}, kill: () => {},
    onData: (f: (text: string) => void) => { H.data = f; },
    onExit: (f: () => void) => { H.exit = f; },
  }),
}));

import { registerTerminalHandlers } from '../terminal.js';
import { workAtRisk } from '../runningWork.js';

const call = async (channel: string, ...args: unknown[]): Promise<unknown> => H.handlers.get(channel)!({}, ...args);

describe('the terminal as work at risk (t/3365)', () => {
  it('counts only once a line has been entered, and not after the shell has gone', async () => {
    registerTerminalHandlers(() => null);
    expect(workAtRisk([])).toEqual([]);
    await call('terminal:spawn');
    H.data('__AITRIAD_LOCKDOWN_DONE__');
    await call('terminal:write', 'Invoke-');
    expect(workAtRisk([])).toEqual([]);
    await call('terminal:write', 'BatchSummary\r');
    expect(workAtRisk([])).toEqual([expect.stringContaining('terminal')]);
    H.exit();
    expect(workAtRisk([])).toEqual([]);
  });
});
