// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3504: closing a window asks first when closing it would lose or stop something. `close` comes before the page's own unload
// guard, so a yes here also lets that guard go. Every window: the last one to close is what stops the main process's work.

import { app, BrowserWindow, dialog } from 'electron';
import { PRODUCT_NAME } from '../../../lib/electron-shared/productName.js';
import { leaveApproved, mayClose, mayQuit } from './runningWork.js';

const ask = (win: BrowserWindow) => (detail: string): boolean => dialog.showMessageBoxSync(win, {
  type: 'warning', buttons: ['Stay', 'Close anyway'], defaultId: 0, cancelId: 0,
  title: `Close ${PRODUCT_NAME}?`, message: 'Closing the app will lose or stop this:', detail,
}) === 1;

export function installCloseGuard(): void {
  // A quit (the menu, Ctrl+Q) sends `close` to every window before any of them is gone, so none would count as the last and
  // the main process's work would go unmentioned. So a quit is asked about here, once, before any window is touched.
  // With no window left there is nobody to ask: the last one's `close` already did.
  app.on('before-quit', (event) => {
    const open = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
    if (open.length === 0) return;
    const parent = BrowserWindow.getFocusedWindow() ?? open[0];
    if (!mayQuit(open.map((w) => w.webContents.id), ask(parent))) event.preventDefault();
  });
  app.on('browser-window-created', (_event, win) => {
    const id = win.webContents.id; // read now: a closed window has no webContents left to ask
    win.on('close', (event) => {
      const others = BrowserWindow.getAllWindows().filter((w) => w !== win && !w.isDestroyed());
      if (!mayClose(id, others.length === 0, ask(win))) event.preventDefault();
    });
    // A popout has no dialog of its own for a guard that cancels the unload; a yes above (or a restart) lets it close.
    win.webContents.on('will-prevent-unload', (event) => { if (leaveApproved(id)) event.preventDefault(); });
  });
}
