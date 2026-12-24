// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: one run of the command script: the process, its two tagged streams, and stopping it. Everything it prints is
// untrusted: redacted first, then measured and checked (Security, t/3192#4 conditions 4, 5 and 7).

import { spawn, type ChildProcess } from 'child_process';
import path from 'path';
import { redactString } from '../../../../lib/flight-recorder/redact.js';
import { baseEnv } from './psEnv.js';

const PROGRESS = '##topic ';
const RESULT = '##result ';
const MAX_LINE = 1_000_000;
const MAX_OUTPUT = 4_000_000;
const MAX_NOTES = 4_000;

export function redactValue(value: unknown, secrets: string[]): unknown {
  if (typeof value === 'string') {
    let out = value;
    for (const secret of secrets) if (secret) out = out.split(secret).join('[REDACTED]');
    return redactString(out);
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [redactValue(k, secrets) as string, redactValue(v, secrets)]));
  }
  return value;
}

/** Stop the process and everything it started. On Windows, killing the child alone leaves its grandchildren. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawn(taskkill, ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill('SIGKILL'));
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* telemetry — silent by design: the group is already gone */
    child.kill('SIGKILL');
  }
}

/** How long after PowerShell exits its output may still be open before what holds it is ended. */
const GRACE_MS = 3_000;

/**
 * Ends what a PowerShell that has already exited left behind. taskkill cannot walk down from a process that is gone, so
 * Windows is asked for the children by their parent's id. Windows reuses ids and never updates that field, so a child
 * counts only when it was created while our PowerShell ran: an older program with the same number is someone else's.
 * The only variable parts of the command are numbers, and the process is given no key.
 */
export function killLeftBehind(pwsh: string, pid: number, ran: { from: number; to: number }, cwd: string): Promise<void> {
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* telemetry — silent by design: the group is already gone */
    }
    return Promise.resolve();
  }
  const born = '([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()';
  const command = [
    `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${Math.trunc(pid)}'`,
    `Where-Object { ${born} -ge ${Math.trunc(ran.from)} -and ${born} -le ${Math.ceil(ran.to)} }`,
    'ForEach-Object { & "$env:SystemRoot\\System32\\taskkill.exe" /T /F /PID $_.ProcessId }',
  ].join(' | ');
  return new Promise((resolve) => {
    spawn(pwsh, ['-NoProfile', '-NonInteractive', '-Command', command], { cwd, env: baseEnv(), shell: false, windowsHide: true, stdio: 'ignore', timeout: 30_000 })
      .on('error', () => resolve())
      .on('close', () => resolve());
  });
}

export interface ScriptRun {
  pwsh: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  secrets: string[];
  silenceMs: number;
  onProgress: (event: unknown) => void;
  /** Called with the running process, so the caller can stop it when the app quits. */
  onSpawn?: (child: ChildProcess) => void;
}

export type ScriptOutcome =
  | { ok: true; result: unknown; notes: string }
  | { ok: false; problem: string; notes: string };

/** Splits a stream into lines and says so when one line grows past the limit. */
function lineReader(onLine: (line: string) => void, onOverflow: () => void) {
  let rest = '';
  return {
    push(chunk: string): void {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) onLine(line.replace(/\r$/, ''));
      if (rest.length > MAX_LINE) onOverflow();
    },
    end(): void { if (rest) onLine(rest.replace(/\r$/, '')); rest = ''; },
  };
}

function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    /* telemetry — silent by design: the caller reports an unreadable line */
    return undefined;
  }
}

export function runScript(run: ScriptRun): Promise<ScriptOutcome> {
  return new Promise((resolve) => {
    let results: string[] = [];
    let afterResult = false;
    let received = 0;
    let notes = '';
    let stopped: string | undefined;
    const from = Date.now();
    const child = spawn(run.pwsh, run.args, {
      cwd: run.cwd, env: run.env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    run.onSpawn?.(child);

    const stop = (problem: string) => { stopped ??= problem; killTree(child); };
    const timer = setTimeout(() => stop('The command stopped answering and was ended.'), run.silenceMs);
    const note = (line: string) => { if (notes.length < MAX_NOTES) notes += `${redactValue(line, run.secrets) as string}\n`; };

    const stdout = lineReader((line) => {
      if (line.startsWith(RESULT)) results = [...results, line.slice(RESULT.length)];
      else if (line.trim() && results.length) afterResult = true;
    }, () => stop('The command printed more than the app accepts.'));
    const stderr = lineReader((line) => {
      if (!line.startsWith(PROGRESS)) { if (line.trim()) note(line); return; }
      const event = parse(line.slice(PROGRESS.length));
      if (event !== undefined) run.onProgress(redactValue(event, run.secrets));
    }, () => stop('The command printed more than the app accepts.'));

    const listen = (stream: NodeJS.ReadableStream, reader: ReturnType<typeof lineReader>) => {
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        if (child.exitCode === null) timer.refresh();
        received += chunk.length;
        if (received > MAX_OUTPUT) stop('The command printed more than the app accepts.');
        else reader.push(chunk);
      });
    };
    listen(child.stdout, stdout);
    listen(child.stderr, stderr);

    const outcome = (code: number | null): ScriptOutcome => {
      if (stopped) return { ok: false, problem: stopped, notes };
      if (code !== 0 || results.length !== 1 || afterResult) return { ok: false, problem: 'The command stopped without a result.', notes };
      const result = parse(results[0]);
      return result === undefined ? { ok: false, problem: 'The command\'s result could not be read.', notes } : { ok: true, result: redactValue(result, run.secrets), notes };
    };
    const finish = (code: number | null) => {
      clearTimeout(timer);
      stdout.end();
      stderr.end();
      resolve(outcome(code));
    };
    child.on('error', (err) => { note(String(err)); stop('PowerShell could not be started.'); finish(null); });
    // 'close' waits for the output pipes, which anything the command started can hold open after PowerShell is gone.
    let grace: NodeJS.Timeout | undefined;
    child.on('exit', () => {
      clearTimeout(timer);
      const ran = { from, to: Date.now() };
      grace = setTimeout(() => {
        void killLeftBehind(run.pwsh, child.pid as number, ran, run.cwd).then(() => { child.stdout.destroy(); child.stderr.destroy(); });
      }, GRACE_MS);
    });
    child.on('close', (code) => { clearTimeout(grace); finish(code); });
  });
}
