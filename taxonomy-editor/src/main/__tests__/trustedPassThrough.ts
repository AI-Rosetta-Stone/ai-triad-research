// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/995: a stand-in for ipc/trustedHandle.js in tests that exercise a handler's LOGIC. It registers
 * on the (mocked) ipcMain directly, so those tests need no sender frame. The real guard is covered
 * by trustedSender.test.ts, systemHandlers.trusted.test.ts and noRawIpcMain.test.ts (which fails if
 * any main-process source registers a channel without the guard). Use it as:
 *   vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
 */

import { ipcMain } from 'electron';

export const configureTrustedPages = (): void => {};
export const assertTrustedSender = (): void => {};
export const trustedHandle = (channel: string, listener: (...a: never[]) => unknown): void => {
  (ipcMain.handle as (c: string, l: unknown) => void)(channel, listener);
};
export const trustedOn = (channel: string, listener: (...a: never[]) => void): void => {
  (ipcMain.on as (c: string, l: unknown) => void)(channel, listener);
};
export const awaitTrustedReply = <T>(channel: string, _from: unknown, _timeoutMs: number, _msg: string): Promise<T> =>
  new Promise<T>(resolve => { (ipcMain.once as (c: string, l: unknown) => void)(channel, (_e: unknown, payload: T) => resolve(payload)); });
