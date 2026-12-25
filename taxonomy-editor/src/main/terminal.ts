// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Uses node-pty for a real pseudo-terminal on Windows (ConPTY) and Unix (PTY).
// Lazy-imports node-pty to avoid conpty_console_list_agent crash at startup.

import { BrowserWindow } from 'electron';
import path from 'path';
import { PROJECT_ROOT } from './fileIO.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { trustedHandle } from './ipc/trustedHandle.js';
import { registerJob } from './runningWork.js';

type IPty = import('node-pty').IPty;

let ptyProcess: IPty | null = null;
let lockdownApplied = false;
/** t/3365: the person has entered a line in this session. Whether it is still running cannot be told (a cmdlet runs inside the shell). */
let commandEntered = false;

const SCRIPTS_DIR = path.resolve(PROJECT_ROOT, 'scripts');

function findShell(): string {
  if (process.platform === 'win32') {
    return process.env.COMSPEC?.toLowerCase().includes('pwsh')
      ? process.env.COMSPEC
      : 'pwsh.exe';
  }
  return process.env.SHELL_PWSH || 'pwsh';
}

/** If the window is alive, surface `dataMessage` to the xterm + emit terminal:exit.
 *  Extracted from the two identical error paths in the terminal:spawn handler (t/1914).
 *  Flight-recording stays IN each catch (ADR-003 is AST-enforced on the catch itself). */
function sendTerminalFailure(getWindow: () => BrowserWindow | null, dataMessage: string): void {
  const win = getWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('terminal:data', dataMessage);
    win.webContents.send('terminal:exit');
  }
}

export function registerTerminalHandlers(getWindow: () => BrowserWindow | null): void {
  registerJob('The terminal will be closed, and any command still running in it will stop.', () => ptyProcess !== null && commandEntered);

  trustedHandle('terminal:spawn', async () => {
    if (ptyProcess) return;

    const shell = findShell();
    const importCmd = `Import-Module '${path.join(SCRIPTS_DIR, 'AITriad', 'AITriad.psd1')}' -Force`;

    let pty: typeof import('node-pty');
    try {
      pty = await import('node-pty');
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'terminal', level: 'error', message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      const msg = err instanceof Error ? err.message : String(err);
      sendTerminalFailure(getWindow,
        `Failed to load node-pty: ${msg}\r\n` +
        'The integrated terminal requires native node-pty support.\r\n');
      return;
    }

    // Whitelist environment variables to prevent leaking API keys and credentials
    const SAFE_ENV_KEYS = ['PATH', 'HOME', 'USER', 'SHELL', 'SHELL_PWSH', 'LANG', 'LC_ALL', 'LC_CTYPE',
      'LOGNAME', 'TMPDIR', 'TMP', 'TEMP', 'HOSTNAME', 'PWD', 'COLORTERM', 'TERM',
      'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'PATHEXT', 'APPDATA',
      'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'NODE_ENV',
      'AI_TRIAD_DATA_ROOT', 'PSModulePath'];
    const safeEnv: Record<string, string> = {};
    for (const key of SAFE_ENV_KEYS) {
      if (process.env[key]) safeEnv[key] = process.env[key]!;
    }
    safeEnv.__PSLockdownPolicy = '4';
    safeEnv.TERM = 'xterm-256color';

    try {
      ptyProcess = pty.spawn(shell, ['-NoLogo'], {
        name: 'xterm-256color',
        cols: 120,
        rows: 30,
        cwd: PROJECT_ROOT,
        env: safeEnv,
        handleFlowControl: true,
      });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'terminal', level: 'error', message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      const msg = err instanceof Error ? err.message : String(err);
      sendTerminalFailure(getWindow,
        `Failed to start shell '${shell}': ${msg}\r\n` +
        'Install PowerShell 7+ from https://github.com/PowerShell/PowerShell and restart Taxonomy Editor.\r\n');
      return;
    }

    lockdownApplied = false;
    commandEntered = false;
    const LOCKDOWN_SENTINEL = '__AITRIAD_LOCKDOWN_DONE__';

    ptyProcess.onData((data: string) => {
      if (!lockdownApplied && data.includes(LOCKDOWN_SENTINEL)) {
        lockdownApplied = true;
      }
      const win = getWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('terminal:data', data);
      }
    });

    ptyProcess.onExit(() => {
      ptyProcess = null;
      lockdownApplied = false;
      const win = getWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('terminal:exit');
      }
    });

    // Import AITriad module, then lock down to ConstrainedLanguage mode.
    // Write immediately — commands queue in PTY input buffer before shell ready.
    ptyProcess.write(importCmd + '\r');
    ptyProcess.write('$ExecutionContext.SessionState.LanguageMode = "ConstrainedLanguage"\r');
    ptyProcess.write(`Write-Host '${LOCKDOWN_SENTINEL}'\r`);
  });

  trustedHandle('terminal:write', (_event, data: string) => {
    if (ptyProcess && lockdownApplied) {
      ptyProcess.write(data);
      if (/[\r\n]/.test(data)) commandEntered = true;
    }
  });

  trustedHandle('terminal:resize', (_event, cols: number, rows: number) => {
    if (ptyProcess) {
      try {
        ptyProcess.resize(cols, rows);
      } catch { /* telemetry — silent by design;  ignore races during shutdown */ }
    }
  });

  trustedHandle('terminal:kill', () => {
    if (ptyProcess) {
      ptyProcess.kill();
      ptyProcess = null;
    }
  });
}

export function cleanupTerminal(): void {
  if (ptyProcess) {
    ptyProcess.kill();
    ptyProcess = null;
  }
}
