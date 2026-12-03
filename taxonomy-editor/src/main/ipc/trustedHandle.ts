// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/969: `trustedHandle(channel, fn)` is `ipcMain.handle` plus a sender check. A message that does
 * not come from the top frame of one of the app's own pages is refused before the handler runs.
 * main.ts calls configureTrustedPages() once at startup; until then every call is refused, so a
 * missing configure fails closed rather than open.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { isTrustedSenderFrame, senderOriginForLog, type SenderFrameLike, type TrustedPages } from '../trustedSender.js';

let pages: TrustedPages | null = null;

export function configureTrustedPages(p: TrustedPages): void {
  pages = p;
}

export function assertTrustedSender(event: Pick<IpcMainInvokeEvent, 'senderFrame'> | { senderFrame?: unknown }, channel: string): void {
  const frame = (event as { senderFrame?: SenderFrameLike | null }).senderFrame;
  if (pages !== null && isTrustedSenderFrame(frame, pages)) return;
  const origin = senderOriginForLog(frame);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'ipc-trust', level: 'error',
    message: `Refused IPC '${channel}' from an untrusted sender (${origin})`,
    error: { name: 'UntrustedSender', message: `${channel} from ${origin}` },
  });
  throw new ActionableError({
    goal: `Run ${channel}`,
    problem: 'The request did not come from this app\'s own window',
    location: 'ipc/trustedHandle',
    nextSteps: ['Use the app window; if this is the app window, report it with the flight recorder dump'],
  });
}

type Listener = (event: IpcMainInvokeEvent, ...args: any[]) => unknown;

export function trustedHandle(channel: string, listener: Listener): void {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedSender(event, channel);
    return listener(event, ...args);
  });
}

/** `ipcMain.on` (fire-and-forget) with the same check. An untrusted sender is dropped, not answered. */
export function trustedOn(channel: string, listener: (event: Electron.IpcMainEvent, ...args: any[]) => void): void {
  ipcMain.on(channel, (event, ...args) => {
    try {
      assertTrustedSender(event, channel);
    } catch {
      /* telemetry — silent by design; the refusal is already recorded by assertTrustedSender and a one-way message has no caller to throw to */
      return;
    }
    listener(event, ...args);
  });
}

/**
 * Wait for ONE reply on `channel` from a specific window, with a timeout (the flight recorder's
 * dump-result). The listener is registered here so it is guarded like every other channel: a reply
 * from another window, or from a frame that is not the app's own top frame, is ignored and the wait
 * continues (so a stray frame cannot consume the one-shot or answer in the window).
 */
export function awaitTrustedReply<T>(channel: string, from: Electron.WebContents, timeoutMs: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onReply = (event: Electron.IpcMainEvent, payload: T): void => {
      if (event.sender !== from) return;
      try {
        assertTrustedSender(event, channel);
      } catch {
        /* telemetry — silent by design; assertTrustedSender already recorded the refusal, and we keep waiting for the real reply */
        return;
      }
      clearTimeout(timer);
      ipcMain.removeListener(channel, onReply);
      resolve(payload);
    };
    timer = setTimeout(() => {
      ipcMain.removeListener(channel, onReply);
      reject(new Error(timeoutMessage));
    }, timeoutMs);
    ipcMain.on(channel, onReply);
  });
}
