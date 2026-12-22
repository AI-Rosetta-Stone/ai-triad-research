import { app, BrowserWindow, dialog, Menu } from 'electron';
import path from 'path';
import { registerIpcHandlers } from './ipcHandlers';
import { dataRootStartupProblem, restoreEmbeddingsIfAbandoned } from './pipeline';
import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/index.js';
import { appNames } from './appName';

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  const preloadPath = path.join(__dirname, 'preload.js');

  mainWindow = new BrowserWindow({
    width: 1100,
    height: 850,
    minWidth: 800,
    minHeight: 600,
    title: appNames(BUILTIN_AI_CONTEXT).appName,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const isDev = !app.isPackaged;
  if (isDev) {
    mainWindow.loadURL('http://localhost:5176');
  } else {
    const filePath = path.join(__dirname, '..', '..', '..', '..', 'renderer', 'index.html');
    mainWindow.loadFile(filePath);
  }

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[main] RENDERER CRASHED:', JSON.stringify(details));
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const menu = Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [{ role: 'quit' }],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+=',
          click: () => { if (mainWindow) mainWindow.webContents.zoomLevel += 0.5; },
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          click: () => { if (mainWindow) mainWindow.webContents.zoomLevel -= 0.5; },
        },
        {
          label: 'Reset Zoom',
          accelerator: 'CmdOrCtrl+0',
          click: () => { if (mainWindow) mainWindow.webContents.zoomLevel = 0; },
        },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
}

process.on('uncaughtException', (err) => {
  console.error('[main] UNCAUGHT EXCEPTION:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[main] UNHANDLED REJECTION:', reason);
});

app.whenReady().then(() => {
  // t/2198: a worktree run with no data root of its own is refused (getDataRoot); say why once, before any window, and quit.
  const refusal = dataRootStartupProblem();
  if (refusal) {
    dialog.showErrorBox(appNames(BUILTIN_AI_CONTEXT).cannotStart, refusal);
    app.quit();
    return;
  }
  // The topic context is created once, here at the app's edge, and passed down (ADR-0004). Built-in AI topic: no live read yet (t/2196, as summary-viewer t/1972).
  registerIpcHandlers(BUILTIN_AI_CONTEXT, () => mainWindow);
  createWindow();
});

app.on('before-quit', () => {
  restoreEmbeddingsIfAbandoned(BUILTIN_AI_CONTEXT);
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
