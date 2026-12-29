// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3504: closing a window asks first when closing it would lose or stop something. `close` comes before the page's own unload
// guard, so a yes here also lets that guard go. Every window: the last one to close is what stops the main process's work.

import { app, BrowserWindow, dialog } from 'electron';
import { PRODUCT_NAME } from '../../../lib/electron-shared/productName.js';
import { leaveApproved, mayClose, mayQuit } from './runningWork.js';
import { isSaving, setSaveRunning, waitForSaves } from './savingWork.js';

const ask = (win: BrowserWindow) => (detail: string): boolean => dialog.showMessageBoxSync(win, {
  type: 'warning', buttons: ['Stay', 'Close anyway'], defaultId: 0, cancelId: 0,
  title: `Close ${PRODUCT_NAME}?`, message: 'Closing the app will lose or stop this:', detail,
}) === 1;

const openWindows = (): BrowserWindow[] => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
const tellSlow = (windows: BrowserWindow[]) => (): void => {
  for (const w of windows) if (!w.isDestroyed()) w.webContents.send('closing-after-save');
};

/**
 * t/3709: hold a close or a quit until the running saves end, then do it again. The question about what would be lost
 * comes after (Rosetta Stone, p/240#474): a save that worked has cleared the unsaved edits, a failed one still asks.
 * `key` is what is being held ('quit', or a window id): asking again while it is held changes nothing, and once the
 * wait is over it passes, so a write stuck past the limit cannot keep the app open.
 */
function holder() {
  const waiting = new Set<string | number>();
  const waited = new Set<string | number>();
  return (key: string | number, ids: number[], whole: boolean, windows: BrowserWindow[], proceed: () => void): boolean => {
    if (waited.delete(key) || !isSaving(ids, whole)) return false;
    if (!waiting.has(key)) {
      waiting.add(key);
      void waitForSaves(ids, whole, tellSlow(windows)).then(() => {
        waiting.delete(key);
        waited.add(key);
        proceed();
      });
    }
    return true;
  };
}

export function installCloseGuard(): void {
  const hold = holder();
  // A quit (the menu, Ctrl+Q) sends `close` to every window before any of them is gone, so none would count as the last and
  // the main process's work would go unmentioned. So a quit is asked about here, once, before any window is touched.
  // With no window left there is nobody to ask: the last one's `close` already did.
  app.on('before-quit', (event) => {
    const open = openWindows();
    const ids = open.map((w) => w.webContents.id);
    if (hold('quit', ids, true, open, () => app.quit())) { event.preventDefault(); return; }
    if (open.length > 0 && !mayQuit(ids, ask(BrowserWindow.getFocusedWindow() ?? open[0]))) event.preventDefault();
  });
  app.on('browser-window-created', (_event, win) => {
    const id = win.webContents.id; // read now: a closed window has no webContents left to ask
    win.on('close', (event) => {
      const last = openWindows().every((w) => w === win);
      if (hold(id, [id], last, [win], () => { if (!win.isDestroyed()) win.close(); })) { event.preventDefault(); return; }
      if (!mayClose(id, last, ask(win))) event.preventDefault();
    });
    // A page that is gone can no longer say its save ended.
    win.on('closed', () => setSaveRunning(id, false));
    win.webContents.on('render-process-gone', () => setSaveRunning(id, false));
    // A popout has no dialog of its own for a guard that cancels the unload; a yes above (or a restart) lets it close.
    win.webContents.on('will-prevent-unload', (event) => { if (leaveApproved(id)) event.preventDefault(); });
  });
}
