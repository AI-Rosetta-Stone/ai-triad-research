// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3504: closing a window asks first when closing it would lose or stop something. `close` comes before the page's own unload
// guard, so a yes here also lets that guard go. Every window: the last one to close is what stops the main process's work.

import { app, BrowserWindow, dialog } from 'electron';
import { PRODUCT_NAME } from '../../../lib/electron-shared/productName.js';
import { leaveApproved, mayClose } from './runningWork.js';

export function installCloseGuard(): void {
  app.on('browser-window-created', (_event, win) => {
    const id = win.webContents.id; // read now: a closed window has no webContents left to ask
    win.on('close', (event) => {
      const others = BrowserWindow.getAllWindows().filter((w) => w !== win && !w.isDestroyed());
      const close = mayClose(id, others.length === 0, (detail) => dialog.showMessageBoxSync(win, {
        type: 'warning', buttons: ['Stay', 'Close anyway'], defaultId: 0, cancelId: 0,
        title: `Close ${PRODUCT_NAME}?`, message: 'Closing the app will lose or stop this:', detail,
      }) === 1);
      if (!close) event.preventDefault();
    });
    // A popout has no dialog of its own for a guard that cancels the unload; a yes above (or a restart) lets it close.
    win.webContents.on('will-prevent-unload', (event) => { if (leaveApproved(id)) event.preventDefault(); });
  });
}
